// The processes that run from an installed app's folder. By each process's own binary, not by its
// command line: that also matches an editor, a shell or an agent whose arguments name the path.
// Doc: docs/conventions/packaging.md#install
import { execFileSync } from 'node:child_process'
import { readdirSync, readlinkSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'

/** `[pid, binary]` of every process this user can look into. */
function processes(platform) {
  if (platform === 'linux')
    return readdirSync('/proc')
      .filter((name) => /^\d+$/.test(name))
      .flatMap((pid) => {
        try {
          return [[Number(pid), readlinkSync(join('/proc', pid, 'exe'))]]
        } catch {
          return [] // ended meanwhile, a kernel thread, or another user's
        }
      })
  // macOS: `comm` is the full path of the binary
  return execFileSync('ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' })
    .split('\n')
    .flatMap((line) => {
      const m = /^\s*(\d+)\s+(.+)$/.exec(line)
      return m === null ? [] : [[Number(m[1]), m[2]]]
    })
}

/** Pids of the processes whose binary lies in `folder`: the app, its helpers, its launcher's CLI. */
export function runningFrom(folder, platform = process.platform) {
  let real
  try {
    real = realpathSync(folder)
  } catch {
    return [] // not installed
  }
  return processes(platform)
    .filter(([, binary]) => binary.startsWith(real + sep))
    .map(([pid]) => pid)
}
