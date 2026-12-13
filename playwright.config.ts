import { defineConfig } from '@playwright/test'
import { shardOf } from './scripts/e2e-shards'

// End-to-end tests of the built Electron app: docs/conventions/testing.md#end-to-end
// `npm run e2e` builds first (electron-vite → out/); no browsers are downloaded, Electron is the target.
// DFYOM_E2E_SHARD=i/n (CI's shards): only shard i's files, split by measured time
// (docs/conventions/testing.md#ci-e2e-job).
const shard = process.env['DFYOM_E2E_SHARD']

export default defineConfig({
  testDir: 'e2e',
  testMatch: shard ? shardOf(shard).map((f) => `**/e2e/${f}`) : '**/*.e2e.ts',
  outputDir: 'node_modules/.cache/playwright',
  workers: 1,
  timeout: 60_000,
  // Web-first assertions wait on UI state that follows main-process work (library and project
  // writes, evaluations). Under a loaded machine (load ≥ 70, e.g. `npm run check` beside the suite)
  // a step that takes ≈ 0.2 s idle was measured to need over 5 s (P3, "Add tool" dialog still busy),
  // so the default 5 s budget became a flake source. Waits stay on state, never on time
  // (docs/conventions/testing.md#load-stable-tests).
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env['CI'],
  // CI also writes the HTML report (playwright-report/), uploaded with the traces when the job fails,
  // and runs the skip guard: a spec skipped for a reason not on CI_ALLOWED fails the run
  // (docs/conventions/testing.md#skips). `list` logs every test with its time (a shard's 30 min).
  reporter: process.env['CI']
    ? [['list'], ['github'], ['html', { open: 'never' }], ['./e2e/skip-guard.reporter.ts']]
    : 'list',
})
