// `npm run format` / `format:check`: Prettier over the repo with a cache file per checkout.
// Worktrees link one `node_modules`; with one file for all, each run left the others cold (DP9).
// ESLint names its cache the same way (scripts/eslint.mjs). Docs: docs/conventions/testing.md#commands
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const CACHE = 'node_modules/.cache/prettier'

/** The cache file of the checkout at `dir`. */
export function cacheFile(dir) {
  return `${CACHE}/${createHash('sha256').update(dir).digest('hex').slice(0, 12)}`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pkg = createRequire(import.meta.url).resolve('prettier/package.json')
  const bin = join(dirname(pkg), 'bin/prettier.cjs')
  const args = ['.', '--cache', '--cache-location', cacheFile(process.cwd())]
  const child = spawn(process.execPath, [bin, ...process.argv.slice(2), ...args], {
    stdio: 'inherit',
  })
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s))
  child.on('close', (code) => (process.exitCode = code ?? 1))
}
