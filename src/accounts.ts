// Reads the Claude accounts Orca manages, plus System default (~/.claude). Read-only: the account
// folders' `.claude.json`, Orca's `selected-host` pointer, and the account labels Orca keeps in its
// profile database, with which workspace each one was created from. Nothing here logs or returns an email; only its local part as a fallback name.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pickLang, words, type Lang } from './i18n'
import type { Parents } from './launch'

export const SYSTEM = 'system'

export type Account = {
  /** `system`, or the folder name under `claude-profiles/` (Orca's account id). */
  id: string
  name: string
  letter: string
  /** Index into the panel palette: the account's place in the list, the same in every view. */
  color: number
  /** CLAUDE_CONFIG_DIR for a managed account; null for System default (no variable). */
  home: string | null
  signedIn: boolean
}

export type AccountsSnapshot = {
  accounts: Account[]
  /** The account Orca's own switcher picks for launches nobody bound. */
  orcaChoice: string
  /** Orca's interface language. */
  lang: Lang
}

export const orcaDir = (): string => join(homedir(), 'Library', 'Application Support', 'orca')
export const profilesDir = (): string => join(orcaDir(), 'claude-profiles')

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** The local part of the signed-in email, or null when nobody is signed in there. */
function signedInLocalPart(claudeJson: string): string | null {
  const data = readJson(claudeJson) as { oauthAccount?: { emailAddress?: unknown } } | null
  const email = data?.oauthAccount?.emailAddress
  if (typeof email !== 'string' || !email.includes('@')) return null
  return email.slice(0, email.indexOf('@')) || null
}

type OrcaLabels = { names: Record<string, string>; order: string[]; lang: Lang }

type StateDb = { prepare(sql: string): { get(): unknown; all(): unknown[] }; close(): void }

/** The active profile's state, read-only; null when there is none. */
async function openState(): Promise<StateDb | null> {
  const index = readJson(join(orcaDir(), 'orca-profile-index.json')) as { activeProfileId?: unknown } | null
  const profile = typeof index?.activeProfileId === 'string' ? index.activeProfileId : 'local-default'
  if (!/^[A-Za-z0-9_-]+$/.test(profile)) return null
  const dbPath = join(orcaDir(), 'profiles', profile, 'profile-state.db')
  if (!existsSync(dbPath)) return null
  const { DatabaseSync } = (await import('node:sqlite')) as unknown as {
    DatabaseSync: new (path: string, options: { readOnly: boolean }) => StateDb
  }
  return new DatabaseSync(dbPath, { readOnly: true })
}

/** Which workspace each child was created from, as Orca last saved it: the fallback when its CLI fails. */
export async function readParents(): Promise<Parents> {
  const db = await openState()
  if (!db) return {}
  try {
    const rows = db
      .prepare(
        "SELECT key AS child, json_extract(value, '$.parentWorktreeId') AS parent " +
          "FROM profile_state_documents, json_each(payload) WHERE domain = 'worktreeLineageById'"
      )
      .all() as { child: string; parent: unknown }[]
    const parents: Parents = {}
    for (const { child, parent } of rows) if (typeof parent === 'string') parents[child] = parent
    return parents
  } finally {
    db.close()
  }
}

/** The labels given to Claude accounts in Orca and their order, from the active profile's state. */
async function readOrcaLabels(): Promise<OrcaLabels> {
  const empty: OrcaLabels = { names: {}, order: [], lang: 'en' }
  let db: StateDb | null = null
  try {
    db = await openState()
    if (!db) return empty
    // Only the fields needed: the label map, the account ids in order (no emails), the UI language.
    const row = db
      .prepare(
        "SELECT json_extract(payload, '$.managedAccountDisplayNames.claude') AS names, " +
          "json_extract(payload, '$.uiLanguage') AS lang " +
          "FROM profile_state_documents WHERE domain = 'settings'"
      )
      .get() as { names?: unknown; lang?: unknown } | undefined
    const ids = db
      .prepare(
        "SELECT json_extract(value, '$.id') AS id FROM profile_state_documents, " +
          "json_each(payload, '$.claudeManagedAccounts') WHERE domain = 'settings'"
      )
      .all() as { id?: unknown }[]
    const parsed = typeof row?.names === 'string' ? (JSON.parse(row.names) as unknown) : null
    const names: Record<string, string> = {}
    if (parsed && typeof parsed === 'object') {
      for (const [id, label] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof label === 'string' && label.trim()) names[id] = label.trim()
      }
    }
    return {
      names,
      order: ids.map((r) => r.id).filter((id): id is string => typeof id === 'string'),
      lang: pickLang(row?.lang)
    }
  } catch {
    return empty
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

const firstLetter = (name: string): string => (Array.from(name.trim())[0] ?? '?').toLocaleUpperCase('ru')

export async function readAccounts(): Promise<AccountsSnapshot> {
  const labels = await readOrcaLabels()
  let folders: string[] = []
  try {
    folders = readdirSync(profilesDir(), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(profilesDir(), d.name, 'home')))
      .map((d) => d.name)
  } catch {}
  // Orca's own order first (the order accounts were added), then any folder it does not list.
  const rank = (id: string): number => {
    const i = labels.order.indexOf(id)
    return i < 0 ? Number.MAX_SAFE_INTEGER : i
  }
  folders.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))

  const systemLocal = signedInLocalPart(join(homedir(), '.claude.json'))
  const raw: Omit<Account, 'letter' | 'color'>[] = [
    { id: SYSTEM, name: systemLocal ?? 'System default', home: null, signedIn: systemLocal !== null }
  ]
  for (const id of folders) {
    const home = join(profilesDir(), id, 'home')
    const local = signedInLocalPart(join(home, '.claude.json'))
    raw.push({
      id,
      name: labels.names[id] ?? local ?? words(labels.lang).accountFallback(id.slice(0, 6)),
      home,
      signedIn: local !== null
    })
  }
  const accounts = raw.map((a, color) => ({ ...a, letter: firstLetter(a.name), color }))

  let orcaChoice = SYSTEM
  try {
    const pointed = readFileSync(join(profilesDir(), 'selected-host'), 'utf8').trim()
    const match = pointed && accounts.find((a) => a.home && resolve(a.home) === resolve(pointed))
    if (match) orcaChoice = match.id
  } catch {}
  return { accounts, orcaChoice, lang: labels.lang }
}
