// The first steps of the Electron main process, before any other app module loads (src/main/index.ts):
// `--data-dir` moves Electron's `userData` (the Chromium profile) and the logs, so a run that
// fails while loading the app still never touches the user's real profile; and in hidden test
// runs (`DFYOM_HIDE_WINDOWS=1`) an exception while loading prints to stderr and exits instead of
// Electron's native error box, so no test run ever shows a dialog. Dependency-free on purpose: it
// must not pull a shared chunk in front of itself.
// Doc: docs/conventions/testing.md#end-to-end, docs/architecture/persistence.md#files-and-folders

/** The value of `--data-dir` (`--data-dir=<dir>` or `--data-dir <dir>`), if given. */
export function earlyDataDir(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (a.startsWith('--data-dir=')) return a.slice('--data-dir='.length) || undefined
    if (a === '--data-dir' && argv[i + 1] !== undefined) return argv[i + 1]
  }
  return undefined
}

/** Exit code of a hidden run that failed while loading (EX_SOFTWARE). */
export const LOAD_FAILURE_EXIT = 70

interface ProcessLike {
  on(event: 'uncaughtException', listener: (err: unknown) => void): unknown
  listenerCount(event: 'uncaughtException'): number
}

/**
 * Hidden runs only: an uncaught exception writes to stderr and exits with `LOAD_FAILURE_EXIT`
 * instead of Electron's dialog. It stands back once the app's own crash handlers are installed
 * (src/main/logging/logger.ts `installCrashHandlers`), which log and exit themselves.
 */
export function installHiddenCrashGuard(
  env: Readonly<Record<string, string | undefined>>,
  proc: ProcessLike,
  exit: (code: number) => void,
  write: (text: string) => void,
): boolean {
  if (env['DFYOM_HIDE_WINDOWS'] !== '1') return false
  proc.on('uncaughtException', (err) => {
    if (proc.listenerCount('uncaughtException') > 1) return
    const text = err instanceof Error ? (err.stack ?? err.message) : String(err)
    write(`DFYOM: uncaught exception in a hidden run (no dialog): ${text}\n`)
    exit(LOAD_FAILURE_EXIT)
  })
  return true
}
