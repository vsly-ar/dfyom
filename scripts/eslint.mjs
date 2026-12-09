// `npm run lint` / `lint:fix`: ESLint over the repo with an 8 GB heap, cached locally, uncached in CI.
// Docs: docs/conventions/testing.md#commands; plan: docs/plans/proposal-test-tiers.md (TT2, S2).
//
// The cache is keyed on each file's own content, so a typed rule can go stale when another file's
// types change (e.g. a `no-unsafe-*` finding fixed by editing an imported type). CI (`CI` set) runs
// uncached as the backstop; locally, clear it with `rm -rf node_modules/.cache/eslint`.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Directory, not a file: ESLint names the file after a hash of the cwd, so worktrees sharing one
 * `node_modules` keep separate caches. */
export const ESLINT_CACHE = 'node_modules/.cache/eslint/'

/** Whether `env` says we run in CI (GitHub Actions sets `CI=true`). */
export function isCI(env) {
  const v = env.CI
  return v !== undefined && v !== '' && v !== '0' && v.toLowerCase() !== 'false'
}

/**
 * ESLint's arguments: the given ones (default `.`), plus the cache flags unless in CI.
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 */
export function eslintArgs(args, env) {
  const targets = args.some((a) => !a.startsWith('-')) ? args : ['.', ...args]
  if (isCI(env)) return targets
  return [...targets, '--cache', '--cache-strategy', 'content', '--cache-location', ESLINT_CACHE]
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pkg = createRequire(import.meta.url).resolve('eslint/package.json')
  const bin = join(dirname(pkg), 'bin/eslint.js')
  // Typed linting of every project peaked at ≈ 4.5 GB (2026-11-25), past Node's default heap.
  const child = spawn(
    process.execPath,
    ['--max-old-space-size=8192', bin, ...eslintArgs(process.argv.slice(2), process.env)],
    { stdio: 'inherit' },
  )
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s))
  child.on('close', (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0)
  })
}
