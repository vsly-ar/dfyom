// Electron main process entry (boot): applies `--data-dir` and, in hidden test runs, the no-dialog
// crash guard before anything else loads, then loads the app (src/main/app.ts, built as
// out/main/app.js). Only `electron` and `node:path` are imported here, so no shared chunk (and no
// third-party package that might be missing) loads first. Doc: docs/conventions/testing.md#end-to-end
import { app } from 'electron'
import { join, resolve } from 'node:path'
import { earlyDataDir, installHiddenCrashGuard, LOAD_FAILURE_EXIT } from './boot'

const dataDir = earlyDataDir(process.argv)
if (dataDir !== undefined) {
  app.setPath('userData', resolve(dataDir))
  app.setAppLogsPath(join(resolve(dataDir), 'logs'))
}
const exit = (code: number) => app.exit(code)
const write = (text: string) => void process.stderr.write(text)
const hidden = installHiddenCrashGuard(process.env, process, exit, write)

try {
  // a test hook: the hidden e2e checks that a load failure exits without a dialog
  if (hidden && process.env['DFYOM_TEST_FAIL_LOAD'] === '1')
    throw new Error('forced load failure (DFYOM_TEST_FAIL_LOAD)')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require(join(__dirname, 'app.js'))
} catch (err) {
  if (!hidden) throw err
  write(`DFYOM: the app failed to load in a hidden run (no dialog): ${String(err)}\n`)
  exit(LOAD_FAILURE_EXIT)
}
