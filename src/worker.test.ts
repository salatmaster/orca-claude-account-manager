// Runs the worker over a mock Orca host and a fake HOME: Orca's account folders, its profile
// database with the account labels, and System default's ~/.claude.json.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const A = 'aaaa1111-0000-0000-0000-000000000001' // labelled «основной»
const B = 'bbbb2222-0000-0000-0000-000000000002' // no label: falls back to the email's local part
const C = 'cccc3333-0000-0000-0000-000000000003' // signed out

let home = ''
let realHome: string | undefined
let realCliDir: string | undefined
const orcaDir = () => join(home, 'Library', 'Application Support', 'orca')
const homeOf = (id: string) => join(orcaDir(), 'claude-profiles', id, 'home')

function account(id: string, email: string | null) {
  mkdirSync(homeOf(id), { recursive: true })
  writeFileSync(join(homeOf(id), '.claude.json'), JSON.stringify(email ? { oauthAccount: { emailAddress: email } } : {}))
}

beforeEach(() => {
  realHome = process.env.HOME
  home = mkdtempSync(join(tmpdir(), 'claude-accounts-'))
  process.env.HOME = home
  // Stands in for Orca's CLI; it fails until a test gives it parents, as when Orca is unreachable.
  realCliDir = process.env.ORCA_CLI_BIN_DIR
  process.env.ORCA_CLI_BIN_DIR = join(home, 'bin')
  mkdirSync(join(home, 'bin'))
  fakeCli('exit 1')
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@example.com' } }))
  account(A, 'first@example.com')
  account(B, 'bob@example.com')
  account(C, null)
  mkdirSync(join(orcaDir(), 'profiles', 'local-default'), { recursive: true })
  writeFileSync(join(orcaDir(), 'orca-profile-index.json'), JSON.stringify({ activeProfileId: 'local-default' }))
  const db = new DatabaseSync(join(orcaDir(), 'profiles', 'local-default', 'profile-state.db'))
  db.exec('CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT NOT NULL)')
  db.prepare('INSERT INTO profile_state_documents VALUES (?, ?)').run(
    'settings',
    JSON.stringify({
      claudeManagedAccounts: [{ id: B, email: 'bob@example.com' }, { id: A, email: 'first@example.com' }, { id: C }],
      managedAccountDisplayNames: { claude: { [A]: 'основной', [C]: 'old' } },
      uiLanguage: 'ru'
    })
  )
  db.close()
  writeFileSync(join(orcaDir(), 'claude-profiles', 'selected-host'), homeOf(A))
})

function fakeCli(body: string) {
  writeFileSync(join(home, 'bin', 'orca'), `#!/bin/sh\n${body}\n`)
  chmodSync(join(home, 'bin', 'orca'), 0o755)
}

/** What `orca worktree list --json` answers: each child with its parent. */
function liveParents(parents: Record<string, string>) {
  const worktrees = Object.entries(parents).map(([id, parentWorktreeId]) => ({ id, parentWorktreeId }))
  writeFileSync(join(home, 'bin', 'list.json'), JSON.stringify({ ok: true, result: { worktrees } }))
  fakeCli(`cat '${join(home, 'bin', 'list.json')}'`)
}

function setParent(child: string, parent: string) {
  const db = new DatabaseSync(join(orcaDir(), 'profiles', 'local-default', 'profile-state.db'))
  db.prepare('INSERT OR REPLACE INTO profile_state_documents VALUES (?, ?)').run(
    'worktreeLineageById',
    JSON.stringify({ [child]: { worktreeId: child, parentWorktreeId: parent } })
  )
  db.close()
}

function setLanguage(lang: string) {
  const db = new DatabaseSync(join(orcaDir(), 'profiles', 'local-default', 'profile-state.db'))
  db.prepare("UPDATE profile_state_documents SET payload = json_set(payload, '$.uiLanguage', ?) WHERE domain = 'settings'").run(lang)
  db.close()
}

afterEach(() => {
  process.env.HOME = realHome
  if (realCliDir === undefined) delete process.env.ORCA_CLI_BIN_DIR
  else process.env.ORCA_CLI_BIN_DIR = realCliDir
  rmSync(home, { recursive: true, force: true })
})

const ws = (id: string, name: string, path: string) => ({
  id, kind: 'worktree' as const, name, project: 'one', projectId: 'P1', path, branch: name, hostId: 'local'
})
const launchEvent = (path: string, terminalId = 'T1', agent = 'claude') => ({
  agent, workspaceId: `P1::${path}`, workspaceKind: 'worktree' as const, terminalId,
  command: "claude '--dangerously-skip-permissions'", env: {}
})

async function setup() {
  const fired: unknown[] = []
  let worker: Awaited<ReturnType<typeof mountWorker>> | undefined
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [ws('W1', 'main', '/p/one'), ws('W2', 'feat', '/w/one/feat')], truncated: false },
      'project.list': { projects: [{ id: 'P1', name: 'one', kind: 'git', hostId: 'local', path: '/p/one' }], truncated: false },
      'workspace.readContext': { workspaceId: 'W2', branch: 'feat', displayName: 'feat', terminals: [] },
      'agents.list': {
        agents: [{ terminalId: 'T9', title: 'review', agent: 'claude', state: 'working', stateStartedAt: 1 }]
      },
      'statusBar.update': { ok: true },
      'terminal.focus': { focused: true },
      'notifications.show': { delivered: true },
      'agent.launch': async (params: { workspaceId: string }) => {
        const path = params.workspaceId === 'W2' ? '/w/one/feat' : '/p/one'
        // Why not awaited: fire() waits for the host to go idle, and this launch is still pending.
        fired.push(worker!.hooks.fire('agent.launch.before', launchEvent(path, 'T9')))
        await new Promise((resolve) => setTimeout(resolve, 0))
        return { terminalId: 'T9' }
      }
    }
  })
  worker = await mountWorker(main, { host })
  return { worker, host, fired }
}

const commandOf = (d: unknown) => (d as { kind: string; event: { command: string } }).event.command
const firedCommand = async (fired: unknown[], i: number) => commandOf(await fired[i])

test('lists System default and every Orca account, named and ordered as Orca has them', async () => {
  const { worker } = await setup()
  const s = (await worker.request('state.get', { refresh: true })) as any
  assert.deepEqual(
    s.accounts.map((a: any) => [a.id, a.name, a.letter, a.color, a.signedIn]),
    [
      ['system', 'me', 'M', 0, true],
      [B, 'bob', 'B', 1, true],
      [A, 'основной', 'О', 2, true],
      [C, 'old', 'O', 3, false]
    ]
  )
  assert.equal(s.orcaChoice, A)
  assert.equal(s.lang, 'ru')
  assert.deepEqual(s.effective, { account: A, source: 'orca' })
  assert.deepEqual(s.tabs, [{ terminalId: 'T9', title: 'review', account: null }])
  assert.ok(!JSON.stringify(s).includes('@'), 'no email reaches the panel')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('with nothing bound the launch is left to Orca, and other agents are never touched', async () => {
  const { worker } = await setup()
  const ev = launchEvent('/p/one')
  assert.deepEqual(await worker.hooks.fire('agent.launch.before', ev), { kind: 'continue', event: ev })
  await worker.request('bind.project', { projectId: 'P1', account: B })
  const codex = launchEvent('/p/one', 'T2', 'codex')
  assert.deepEqual(await worker.hooks.fire('agent.launch.before', codex), { kind: 'continue', event: codex })
  await worker.deactivate()
})

test('a project binding covers every worktree of the project, a new one included', async () => {
  const { worker, host } = await setup()
  await worker.request('state.get', { refresh: true })
  await worker.request('bind.project', { projectId: 'P1', account: B })
  const d = (await worker.hooks.fire('agent.launch.before', launchEvent('/w/one/brand-new', 'T5'))) as any
  assert.equal(d.kind, 'continue')
  const q = `'${homeOf(B)}'`
  assert.equal(d.event.command, `env CLAUDE_CONFIG_DIR=${q} ORCA_CLAUDE_INJECTED_CONFIG_DIR=${q} claude '--dangerously-skip-permissions'`)
  assert.deepEqual(d.event.env, { CLAUDE_CONFIG_DIR: homeOf(B) })
  assert.deepEqual(host.data().storage.bindings, { projects: { P1: B }, workspaces: {} })
  assert.deepEqual(host.data().storage.terminals, { T5: B })
  await worker.deactivate()
})

test('a workspace override beats the project, and System default drops the variable', async () => {
  const { worker } = await setup()
  await worker.request('state.get', { refresh: true })
  await worker.request('bind.project', { projectId: 'P1', account: B })
  await worker.request('bind.workspace', { workspaceId: 'W2', account: 'system' })
  const own = await worker.hooks.fire('agent.launch.before', launchEvent('/w/one/feat'))
  assert.equal(commandOf(own), "env -u CLAUDE_CONFIG_DIR -u ORCA_CLAUDE_INJECTED_CONFIG_DIR claude '--dangerously-skip-permissions'")
  const sibling = await worker.hooks.fire('agent.launch.before', launchEvent('/p/one'))
  assert.ok(commandOf(sibling).includes(homeOf(B)))
  const s = (await worker.request('state.get')) as any
  assert.deepEqual(s.effective, { account: 'system', source: 'workspace' })
  assert.deepEqual(s.overrides, [{ workspaceId: 'W2', where: 'one › feat', account: 'system' }])
  await worker.request('bind.workspace', { workspaceId: 'W2', account: null })
  assert.ok(commandOf(await worker.hooks.fire('agent.launch.before', launchEvent('/w/one/feat'))).includes(homeOf(B)))
  await worker.deactivate()
})

test('a worker in a new child workspace gets its parent workspace\'s account', async () => {
  const { worker } = await setup()
  await worker.request('state.get', { refresh: true })
  await worker.request('bind.project', { projectId: 'P1', account: B })
  await worker.request('bind.workspace', { workspaceId: 'W2', account: A })
  // Written after the last refresh, as when orchestration creates the child and launches at once.
  setParent('P1::/w/one/child', 'P1::/w/one/feat')
  const child = await worker.hooks.fire('agent.launch.before', launchEvent('/w/one/child'))
  assert.ok(commandOf(child).includes(homeOf(A)))
  // In another, unbound project the parent's project decides.
  setParent('P2::/w/two/child', 'P1::/p/one')
  const other = { ...launchEvent('/w/two/child'), workspaceId: 'P2::/w/two/child' }
  assert.ok(commandOf(await worker.hooks.fire('agent.launch.before', other)).includes(homeOf(B)))
  // A cycle in the records must not hang the launch.
  setParent('P1::/w/one/child', 'P1::/w/one/child')
  assert.ok(commandOf(await worker.hooks.fire('agent.launch.before', launchEvent('/w/one/child'))).includes(homeOf(B)))
  // The panel shows what an inheriting workspace opens, and its own account still wins.
  await worker.request('bind.workspace', { workspaceId: 'W2', account: null })
  await worker.request('bind.workspace', { workspaceId: 'W1', account: A })
  setParent('P1::/w/one/feat', 'P1::/p/one')
  const s = (await worker.request('state.get', { refresh: true })) as any
  assert.deepEqual(s.effective, { account: A, source: 'parent' })
  await worker.request('bind.workspace', { workspaceId: 'W2', account: 'system' })
  assert.ok(commandOf(await worker.hooks.fire('agent.launch.before', launchEvent('/w/one/feat'))).startsWith('env -u'))
  await worker.deactivate()
})

test('a child gets its parent workspace\'s account from Orca\'s live data, with no record in the database', async () => {
  const { worker } = await setup()
  await worker.request('state.get', { refresh: true })
  await worker.request('bind.project', { projectId: 'P1', account: B })
  await worker.request('bind.workspace', { workspaceId: 'W1', account: A })
  liveParents({ 'P1::/w/one/child': 'P1::/p/one', 'P1::/w/one/feat': 'P1::/p/one' })
  const d = (await worker.hooks.fire('agent.launch.before', launchEvent('/w/one/child'))) as any
  assert.ok(d.event.command.includes(homeOf(A)))
  const s = (await worker.request('state.get', { refresh: true })) as any
  assert.deepEqual(s.effective, { account: A, source: 'parent' })
  await worker.deactivate()
})

test('a one-off tab runs on the picked account once and leaves the bindings alone', async () => {
  const { worker, host, fired } = await setup()
  await worker.request('state.get', { refresh: true })
  await worker.request('bind.project', { projectId: 'P1', account: B })
  const r = (await worker.request('open', { account: A })) as any
  assert.deepEqual(r, { account: A, name: 'основной', where: 'one › feat' })
  assert.ok((await firedCommand(fired, 0)).includes(homeOf(A)))
  assert.deepEqual(host.data().storage.bindings, { projects: { P1: B }, workspaces: {} })
  assert.deepEqual(host.data().storage.terminals, { T9: A })
  assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'T9' }])
  // The next launch there is back on the binding.
  assert.ok(commandOf(await worker.hooks.fire('agent.launch.before', launchEvent('/w/one/feat', 'T10'))).includes(homeOf(B)))
  const s = (await worker.request('state.get')) as any
  assert.deepEqual(s.tabs, [{ terminalId: 'T9', title: 'review', account: A }])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('a status bar command opens on its account and says so', async () => {
  const { worker, host, fired } = await setup()
  const message = await worker.command('open.2')
  assert.equal(message, 'Открыта вкладка Claude на аккаунте bob в one › feat')
  assert.ok((await firedCommand(fired, 0)).includes(homeOf(B)))
  assert.deepEqual(host.callsOf('notifications.show').at(-1), { title: 'Claude на аккаунте bob', body: 'one › feat' })
  const items = host.callsOf('statusBar.update') as any[]
  const last = (id: string) => items.filter((i) => i.id === id).at(-1)
  assert.deepEqual(last('acc-3'), {
    id: 'acc-3', visible: true, text: 'основной', tone: 'accent',
    tooltip: 'Открыть Claude на аккаунте основной в one › feat (здесь по умолчанию)'
  })
  assert.equal(last('acc-2').tone, 'neutral')
  assert.equal(last('acc-4').text, 'old (вышел)')
  assert.deepEqual(last('acc-5'), { id: 'acc-5', visible: false })
  await worker.deactivate()
})

test('a signed-out or removed account cannot be picked, and a launch bound to it is refused', async () => {
  const { worker, fired } = await setup()
  await worker.request('state.get', { refresh: true })
  await assert.rejects(worker.request('bind.project', { projectId: 'P1', account: C }), /вышел/)
  await assert.rejects(worker.request('open', { account: C }), /вышел/)
  assert.equal(fired.length, 0)
  await worker.request('bind.project', { projectId: 'P1', account: A })
  rmSync(homeOf(A), { recursive: true })
  const d = (await worker.hooks.fire('agent.launch.before', launchEvent('/p/one'))) as any
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /папки аккаунта «основной» больше нет/)
  await worker.deactivate()
})

test('a removed workspace loses its override', async () => {
  const { worker, host } = await setup()
  await worker.request('state.get', { refresh: true })
  await worker.request('bind.workspace', { workspaceId: 'W2', account: B })
  await worker.emit('workspace.removed', { workspaceId: 'x', workspaceListId: 'W2', kind: 'worktree', path: '/w/one/feat' })
  assert.deepEqual(host.data().storage.bindings, { projects: {}, workspaces: {} })
  await worker.deactivate()
})

test('speaks the language Orca is set to, English for anything but Russian', async () => {
  setLanguage('en')
  const { worker, host } = await setup()
  assert.equal(await worker.command('open.3'), 'Opened a Claude tab on основной in one › feat')
  const items = host.callsOf('statusBar.update') as any[]
  const last = (id: string) => items.filter((i) => i.id === id).at(-1)
  assert.equal(last('new-claude').text, 'New Claude')
  assert.equal(last('acc-4').text, 'old (signed out)')
  await assert.rejects(worker.request('open', { account: C }), /signed out/)
  await worker.deactivate()
})
