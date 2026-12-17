#!/usr/bin/env node
// npm run smoke:packaged: the smoke tests (e2e/smoke.e2e.ts) on the packaged app in `release/`,
// windows hidden; run after `npm run package`. Doc: docs/conventions/packaging.md#smoke-test
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { packagedApp } from './packaged-app.mjs'

const app = packagedApp()
if (app === undefined) {
  console.error(`smoke:packaged: ${process.platform} is not packaged yet`)
  process.exit(1)
}
const executable = join(app.source, app.executable)
if (!existsSync(executable)) {
  console.error(`smoke:packaged: ${executable} is missing; run \`npm run package\` first`)
  process.exit(1)
}
const run = spawnSync('npx', ['playwright', 'test', 'e2e/smoke.e2e.ts', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, DFYOM_E2E_APP: executable },
})
process.exit(run.status ?? 1)
