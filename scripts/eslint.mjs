// `npm run lint` / `lint:fix`: ESLint over the repo with an 8 GB heap, cached locally, uncached in CI.
// The whole repo runs as three ESLint processes one after the other (LINT_GROUPS): typed linting
// of every project in one process peaked at 8.6 GB uncached (2026-12-19) and ran out of heap in CI
// (run 50491995845); each group peaks near 4.8 GB on its own (renderer 4.9, core 4.7, rest 4.8).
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

/** The repo's lint, split so no one process holds every TypeScript program (see the header). */
export const LINT_GROUPS = [
  { name: 'renderer', targets: ['src/renderer'] },
  { name: 'core', targets: ['src/core'] },
  {
    name: 'rest',
    targets: ['.', '--ignore-pattern', 'src/renderer/**', '--ignore-pattern', 'src/core/**'],
  },
]

/**
 * The ESLint runs for `args`: one run when targets are given, else one per LINT_GROUPS entry, each
 * with its own cache folder so the groups do not evict each other's entries.
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @returns {string[][]}
 */
export function lintRuns(args, env) {
  if (args.some((a) => !a.startsWith('-'))) return [eslintArgs(args, env)]
  return LINT_GROUPS.map((g) => {
    const run = eslintArgs([...g.targets, ...args], env)
    return isCI(env) ? run : run.map((a) => (a === ESLINT_CACHE ? `${ESLINT_CACHE}${g.name}/` : a))
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pkg = createRequire(import.meta.url).resolve('eslint/package.json')
  const bin = join(dirname(pkg), 'bin/eslint.js')
  let child
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child?.kill(s))
  let failed = false
  for (const run of lintRuns(process.argv.slice(2), process.env)) {
    // Typed linting of one group peaks near 5 GB (2026-12-19), past Node's default heap.
    child = spawn(process.execPath, ['--max-old-space-size=8192', bin, ...run], {
      stdio: 'inherit',
    })
    const code = await new Promise((resolve) =>
      child.on('close', (c, signal) => resolve(c ?? (signal ? 1 : 0))),
    )
    if (code !== 0) failed = true
  }
  process.exitCode = failed ? 1 : 0
}
