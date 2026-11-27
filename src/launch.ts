// Pure launch logic: where a hooked launch is, which account it gets, and the command that runs it.
import type { Account } from './accounts'
import type { Words } from './i18n'

/** Single-quoted for sh, zsh, bash and fish. */
export const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

/**
 * The hook names a workspace `<projectId>::<path>` (not the id `workspace.list` uses). The project
 * id is the main checkout's, so it is the same for every worktree of the project, new ones too.
 */
export function parseHookWorkspace(id: string | null): { projectId: string; path: string } | null {
  if (!id) return null
  const cut = id.indexOf('::')
  if (cut <= 0) return null
  const path = id.slice(cut + 2)
  return path.startsWith('/') ? { projectId: id.slice(0, cut), path } : null
}

export type Bindings = {
  /** projectId -> account id. */
  projects: Record<string, string>
  /** workspace id (as `workspace.list` gives it) -> its own account, with where it is. */
  workspaces: Record<string, { account: string; projectId: string | null; path: string }>
}

export type Effective = { account: string; source: 'workspace' | 'project' } | null

/** The bound account of a workspace: its own, else its project's; null leaves it to Orca. */
export function effectiveAccount(b: Bindings, where: { projectId: string | null; path: string }): Effective {
  for (const o of Object.values(b.workspaces)) {
    if (o.path === where.path) return { account: o.account, source: 'workspace' }
  }
  const p = where.projectId ? b.projects[where.projectId] : undefined
  return p ? { account: p, source: 'project' } : null
}

/** Why an account cannot run a launch now, in words for the person, or null when it can. */
export function unusable(account: Account | undefined, exists: (path: string) => boolean, t: Words): string | null {
  if (!account) return t.gone
  if (account.home && !exists(account.home)) return t.folderGone(account.name)
  if (!account.signedIn) return t.signedOut(account.name)
  return null
}

/**
 * Runs the launch on `account`. Prefixing with `env` runs the CLI with exactly this config dir,
 * whatever Orca's own switcher put in the terminal; System default drops the variable, as Orca does.
 */
export function applyAccount(
  command: string,
  env: Record<string, string>,
  account: Pick<Account, 'home'>
): { command: string; env: Record<string, string> } {
  if (!account.home) {
    return { command: `env -u CLAUDE_CONFIG_DIR -u ORCA_CLAUDE_INJECTED_CONFIG_DIR ${command}`, env }
  }
  const dir = shellQuote(account.home)
  return {
    command: `env CLAUDE_CONFIG_DIR=${dir} ORCA_CLAUDE_INJECTED_CONFIG_DIR=${dir} ${command}`,
    env: { ...env, CLAUDE_CONFIG_DIR: account.home }
  }
}
