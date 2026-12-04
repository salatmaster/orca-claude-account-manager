// Which workspace each child was created from, as Orca has it now. The plugin API does not give
// worktree parents, so this asks Orca's own CLI; its profile database lags behind on newer Orcas.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Parents } from './launch'

/** Leaves the launch hook (2 s in all) time to fall back to the database. */
const CLI_TIMEOUT_MS = 1000

/** The `orca` CLI of the Orca running this worker. */
function orcaCli(): string {
  const dirs = [process.env.ORCA_CLI_BIN_DIR]
  const app = process.execPath.indexOf('.app/Contents/')
  if (app >= 0) dirs.push(join(process.execPath.slice(0, app + '.app/Contents/'.length), 'Resources', 'bin'))
  for (const dir of dirs) if (dir && existsSync(join(dir, 'orca'))) return join(dir, 'orca')
  return 'orca'
}

export function readLiveParents(): Promise<Parents> {
  return new Promise((resolve, reject) => {
    execFile(orcaCli(), ['worktree', 'list', '--json'], { timeout: CLI_TIMEOUT_MS, maxBuffer: 32 << 20 }, (err, out) => {
      if (err) return reject(new Error(`orca worktree list failed: ${err.message.split('\n')[0]}`))
      try {
        const rows = (JSON.parse(out) as { result?: { worktrees?: unknown } }).result?.worktrees
        if (!Array.isArray(rows)) throw new Error('no worktrees in its answer')
        const parents: Parents = {}
        for (const w of rows as { id?: unknown; parentWorktreeId?: unknown }[]) {
          if (typeof w.id === 'string' && typeof w.parentWorktreeId === 'string') parents[w.id] = w.parentWorktreeId
        }
        resolve(parents)
      } catch (e) {
        reject(new Error(`orca worktree list gave no parents: ${(e as Error).message}`))
      }
    })
  })
}
