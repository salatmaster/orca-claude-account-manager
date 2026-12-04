// Claude accounts: binds projects and workspaces to Claude Code accounts, and opens one-off Claude
// tabs on any account. The launch hook does the switching; everything it needs is kept in memory.
import { existsSync } from 'node:fs'
import type { OrcaWorkerApi } from 'orca/worker'
import { readAccounts, readParents, type AccountsSnapshot } from './accounts'
import { readLiveParents } from './parents'
import { words } from './i18n'
import {
  applyAccount,
  effectiveAccount,
  parseHookWorkspace,
  unusable,
  type Bindings,
  type Effective,
  type Parents
} from './launch'

const SLOTS = 6
/** How long a one-off pick waits for its launch to reach the hook. */
const PICK_TTL_MS = 15_000
const MAX_TERMINALS = 300
const BINDINGS = 'bindings'
const TERMINALS = 'terminals'

type Ws = { id: string; name: string; projectId: string | null; path: string }
type Pick = { account: string; at: number; used: boolean; terminalId?: string }

class Refusal extends Error {
  code = 'invalid_params'
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  let snap: AccountsSnapshot = { accounts: [], orcaChoice: 'system', lang: 'en' }
  const t = () => words(snap.lang)
  let workspaces = new Map<string, Ws>()
  let projects: { id: string; name: string }[] = []
  let parents: Parents = {}
  let focusId: string | null = null
  /** One-off picks by workspace path; the hook takes the first launch there. */
  const picks = new Map<string, Pick>()

  const stored = (await orca.storage.get(BINDINGS)) as Partial<Bindings> | null
  const bindings: Bindings = { projects: { ...stored?.projects }, workspaces: { ...stored?.workspaces } }
  const terminals: Record<string, string> = { ...((await orca.storage.get(TERMINALS)) as Record<string, string> | null) }

  const account = (id: string | null | undefined) => snap.accounts.find((a) => a.id === id)

  async function refreshAccounts(): Promise<void> {
    snap = await readAccounts()
  }

  /** From Orca's live state; its database only when that cannot be had. */
  async function refreshParents(): Promise<void> {
    try {
      parents = await readLiveParents()
      return
    } catch (e) {
      orca.log(`${String(e)}; reading parents from Orca's database`)
    }
    try {
      parents = await readParents()
    } catch (e) {
      orca.log(`reading workspace parents failed: ${String(e)}`)
    }
  }

  async function refreshWorkspaces(): Promise<void> {
    await refreshParents()
    const [w, p] = await Promise.all([orca.host.call('workspace.list'), orca.host.call('project.list')])
    workspaces = new Map(
      w.workspaces
        .filter((x) => x.hostId === 'local' || x.hostId === null)
        .map((x) => [x.id, { id: x.id, name: x.name, projectId: x.projectId ?? null, path: x.path }])
    )
    projects = p.projects
      .filter((x) => !x.hidden && (x.hostId === 'local' || x.hostId === null))
      .map((x) => ({ id: x.id, name: x.name }))
  }

  async function refreshAll(): Promise<void> {
    await Promise.all([
      refreshAccounts(),
      refreshWorkspaces().catch((e) => orca.log(`workspace list failed: ${String(e)}`))
    ])
  }

  const projectName = (id: string | null) => projects.find((p) => p.id === id)?.name ?? null
  const focusedWs = () => (focusId ? workspaces.get(focusId) : undefined)
  const effectiveHere = (ws: Ws | undefined): Effective =>
    ws ? effectiveAccount(bindings, { projectId: ws.projectId, path: ws.path }, parents) : null
  const defaultHere = (ws: Ws | undefined): string => effectiveHere(ws)?.account ?? snap.orcaChoice

  async function saveBindings(): Promise<void> {
    await orca.storage.set(BINDINGS, bindings)
  }

  function rememberTerminal(terminalId: string, accountId: string): void {
    delete terminals[terminalId]
    terminals[terminalId] = accountId
    const ids = Object.keys(terminals)
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_TERMINALS))) delete terminals[id]
    orca.storage.set(TERMINALS, terminals).catch((e) => orca.log(`saving terminals failed: ${String(e)}`))
  }

  // ---- status bar -------------------------------------------------------------------------
  const painted = new Map<string, string>()
  async function paint(id: string, item: Record<string, unknown>): Promise<void> {
    const key = JSON.stringify(item)
    if (painted.get(id) === key) return
    painted.set(id, key)
    try {
      await orca.host.call('statusBar.update', { id, ...item } as never)
    } catch (e) {
      painted.delete(id)
      orca.log(`status bar ${id}: ${String(e)}`)
    }
  }

  async function paintStatus(): Promise<void> {
    const ws = focusedWs()
    const here = defaultHere(ws)
    const where = ws ? `${projectName(ws.projectId) ?? t().project} › ${ws.name}` : ''
    const jobs = [
      paint('new-claude', { visible: Boolean(ws) && snap.accounts.length > 0, text: t().newClaude, tooltip: t().newClaudeTip }),
      paint('panel', { tooltip: t().panelTip })
    ]
    for (let i = 0; i < SLOTS; i++) {
      const a = snap.accounts[i]
      if (!a || !ws) {
        jobs.push(paint(`acc-${i + 1}`, { visible: false }))
        continue
      }
      const isDefault = a.id === here
      jobs.push(
        paint(`acc-${i + 1}`, {
          visible: true,
          text: a.signedIn ? a.name : a.name + t().signedOutSuffix,
          tone: !a.signedIn ? 'neutral' : isDefault ? 'accent' : 'neutral',
          tooltip: a.signedIn ? t().openTip(a.name, where, isDefault) : t().signedOutTip(a.name)
        })
      )
    }
    await Promise.all(jobs)
  }

  // ---- panel ------------------------------------------------------------------------------
  async function view() {
    const ws = focusedWs()
    let tabs: { terminalId: string; title: string; account: string | null }[] = []
    if (ws) {
      try {
        const { agents } = await orca.host.call('agents.list', { workspaceId: ws.id })
        tabs = agents
          .filter((a) => a.agent === 'claude' && a.terminalId)
          .map((a) => ({
            terminalId: a.terminalId!,
            title: a.title || 'Claude',
            account: terminals[a.terminalId!] ?? null
          }))
      } catch (e) {
        orca.log(`agents.list failed: ${String(e)}`)
      }
    }
    const eff = effectiveHere(ws)
    return {
      lang: snap.lang,
      focus: ws
        ? { id: ws.id, name: ws.name, projectId: ws.projectId, projectName: projectName(ws.projectId) ?? t().project }
        : null,
      accounts: snap.accounts.map(({ id, name, letter, color, signedIn }) => ({ id, name, letter, color, signedIn })),
      orcaChoice: snap.orcaChoice,
      effective: ws ? { account: eff?.account ?? snap.orcaChoice, source: eff?.source ?? 'orca' } : null,
      projectBinding: ws?.projectId ? bindings.projects[ws.projectId] ?? null : null,
      workspaceBinding: ws ? bindings.workspaces[ws.id]?.account ?? null : null,
      projects: projects.map((p) => ({ ...p, account: bindings.projects[p.id] ?? null })),
      overrides: Object.entries(bindings.workspaces).map(([id, o]) => {
        const w = workspaces.get(id)
        return {
          workspaceId: id,
          where: `${projectName(o.projectId) ?? t().project} › ${w?.name ?? o.path.split('/').pop()}`,
          account: o.account
        }
      }),
      tabs
    }
  }

  const changed = () => {
    orca.panels.post('state.changed', null)
    void paintStatus()
  }

  // ---- one-off tabs -----------------------------------------------------------------------
  let queue: Promise<unknown> = Promise.resolve()

  async function openOneOff(accountId: string | undefined): Promise<{ account: string; name: string; where: string; warning?: string }> {
    const ctx = await orca.host.call('workspace.readContext')
    if (!ctx?.workspaceId) throw new Refusal(t().noWorkspace)
    let ws = workspaces.get(ctx.workspaceId)
    if (!ws) {
      await refreshWorkspaces()
      ws = workspaces.get(ctx.workspaceId)
    }
    if (!ws) throw new Refusal(t().notLocal)
    await refreshAccounts()
    const acc = account(accountId)
    const problem = unusable(acc, existsSync, t())
    if (problem || !acc) throw new Refusal(t().notOpened(problem ?? t().gone))
    const where = `${projectName(ws.projectId) ?? t().project} › ${ws.name}`

    const pick: Pick = { account: acc.id, at: Date.now(), used: false }
    picks.set(ws.path, pick)
    try {
      const { terminalId } = await orca.host.call('agent.launch', { workspaceId: ws.id, agent: 'claude' })
      // agent.launch opens the tab in the background; show it now, as a new tab from "+" would be.
      await orca.host
        .call('terminal.focus', { terminalId })
        .catch((e) => orca.log(`terminal.focus failed: ${String(e)}`))
      let warning: string | undefined
      if (!pick.used) warning = t().bypassed
      else if (pick.terminalId && pick.terminalId !== terminalId)
        warning = t().raced
      else rememberTerminal(terminalId, acc.id)
      return warning ? { account: acc.id, name: acc.name, where, warning } : { account: acc.id, name: acc.name, where }
    } finally {
      if (picks.get(ws.path) === pick) picks.delete(ws.path)
    }
  }

  /** One at a time, so two quick clicks never share a pick. */
  function openSerial(accountId: string | undefined) {
    const run = queue.then(() => openOneOff(accountId))
    queue = run.catch(() => {})
    return run.finally(changed)
  }

  // ---- launch hook ------------------------------------------------------------------------
  orca.hooks.on('agent.launch.before', async (event, next) => {
    if (event.agent !== 'claude') return
    const where =
      parseHookWorkspace(event.workspaceId) ??
      (event.workspaceId && workspaces.get(event.workspaceId)
        ? { projectId: workspaces.get(event.workspaceId)!.projectId, path: workspaces.get(event.workspaceId)!.path }
        : null)
    if (!where) return

    let accountId: string | undefined
    let why = ''
    const pick = picks.get(where.path)
    if (pick && !pick.used && Date.now() - pick.at < PICK_TTL_MS) {
      pick.used = true
      pick.terminalId = event.terminalId
      accountId = pick.account
      why = t().whyPick
    } else {
      // A worker's child workspace is seconds old here, so its parent is read now.
      await refreshParents()
      const eff = effectiveAccount(bindings, where, parents)
      if (!eff) return // nothing bound: Orca's own choice stands
      accountId = eff.account
      why = { workspace: t().whyWorkspace, parent: t().whyParent, project: t().whyProject }[eff.source]
    }
    const acc = account(accountId)
    const problem = unusable(acc, existsSync, t())
    if (problem || !acc) return { deny: t().deny(why, problem ?? t().gone) }
    if (event.terminalId) rememberTerminal(event.terminalId, acc.id)
    orca.log(`launch on ${acc.id} (${why})`)
    return next({ ...event, ...applyAccount(event.command, event.env, acc) })
  })

  // ---- events -----------------------------------------------------------------------------
  orca.events.on('workspace.changed', async ({ context }) => {
    focusId = context?.workspaceId ?? null
    if (focusId && !workspaces.has(focusId)) await refreshWorkspaces().catch(() => {})
    await refreshAccounts()
    changed()
  })
  orca.events.on('workspace.created', async () => {
    await refreshWorkspaces().catch(() => {})
    changed()
  })
  orca.events.on('workspace.removed', async ({ workspaceId, workspaceListId, path }) => {
    const id = [workspaceListId, workspaceId].find((x) => x && bindings.workspaces[x])
    const byPath = Object.keys(bindings.workspaces).find((k) => bindings.workspaces[k].path === path)
    const drop = id ?? byPath
    if (drop) {
      delete bindings.workspaces[drop]
      await saveBindings()
    }
    await refreshWorkspaces().catch(() => {})
    changed()
  })

  // ---- panel requests and commands --------------------------------------------------------
  const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length < 512 ? v : null)
  const pickable = (id: string | null) => {
    const a = account(id)
    if (!a) throw new Refusal(t().noSuchAccount)
    if (!a.signedIn) throw new Refusal(t().accountSignedOut(a.name))
    return a.id
  }

  orca.panels.handle('state.get', async (input) => {
    if ((input as { refresh?: unknown } | undefined)?.refresh) await refreshAll()
    if (!focusId) focusId = (await orca.host.call('workspace.readContext').catch(() => null))?.workspaceId ?? null
    void paintStatus()
    return (await view()) as never
  })

  orca.panels.handle('open', async (input) => {
    const r = await openSerial(str((input as { account?: unknown } | undefined)?.account) ?? undefined)
    return r as never
  })

  orca.panels.handle('bind.project', async (input) => {
    const { projectId, account: acc } = (input ?? {}) as { projectId?: unknown; account?: unknown }
    const pid = str(projectId)
    if (!pid || !projects.some((p) => p.id === pid)) throw new Refusal(t().noSuchProject)
    if (acc === null) delete bindings.projects[pid]
    else bindings.projects[pid] = pickable(str(acc))
    await saveBindings()
    changed()
    return null
  })

  orca.panels.handle('bind.workspace', async (input) => {
    const { workspaceId, account: acc } = (input ?? {}) as { workspaceId?: unknown; account?: unknown }
    const id = str(workspaceId)
    if (!id) throw new Refusal(t().noSuchWorkspace)
    if (acc === null) delete bindings.workspaces[id]
    else {
      const ws = workspaces.get(id)
      if (!ws) throw new Refusal(t().noSuchWorkspace)
      bindings.workspaces[id] = { account: pickable(str(acc)), projectId: ws.projectId, path: ws.path }
    }
    await saveBindings()
    changed()
    return null
  })

  orca.panels.handle('panel.close', async () => {
    await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
    return null
  })

  for (let i = 1; i <= SLOTS; i++) {
    orca.commands.register(`open.${i}`, async () => {
      try {
        const r = await openSerial(snap.accounts[i - 1]?.id)
        const body = r.warning ? `${r.where}. ${r.warning}` : r.where
        await orca.host.call('notifications.show', { title: t().notifyTitle(r.name), body }).catch(() => {})
        return t().opened(r.name, r.where)
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        await orca.host.call('notifications.show', { title: 'Claude accounts', body: message }).catch(() => {})
        return message
      }
    })
  }

  await refreshAll()
  focusId ??= (await orca.host.call('workspace.readContext').catch(() => null))?.workspaceId ?? null
  await paintStatus()
}
