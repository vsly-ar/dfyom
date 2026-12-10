import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'

// Testing strategy and tiers: docs/conventions/testing.md#tiers. Three projects: `core` for the
// headless low level (tier T1 without `heavy`), `app` for main and renderer logic in Node, `ui`
// (jsdom, Testing Library, axe-core) for renderer component tests (docs/conventions/ui.md#testing).

/** The project timeout of `core` and `app`. */
// Not Vitest's 5 s: on a loaded, swapping machine (load 100–300, 13 GB swap in use) every worker
// froze for ≈ 5 s at once, and a 40 ms test failed at 5.5 s. 15 s rides out such a stall and still
// ends a hang quickly; heavy tests get the `heavy` tag's 60 s
// (docs/conventions/testing.md#load-stable-tests).
const NODE_TIMEOUT = 15_000

// code-level flags for a whole run (the region stack, SM-7: DFYOM_REGION_STACK=1; adaptive seeding, SM-8, off: DFYOM_TRUTH_SEED=0)
const FLAGS_SETUP = 'src/core/testing/flags.setup.ts'

/**
 * The test files tagged `// @module-tag <tag>` (Vitest's own pattern), as paths from the root.
 * `DFYOM_TEST_SKIP_HEAVY=1` (`npm run test:t1`, `test:t2`) leaves the `heavy` files out of the run:
 * Vitest imports a file before `--tagsFilter` skips its tests, and those imports took ≈ 20 % of
 * T1's CPU time (docs/conventions/testing.md#tiers). `--tagsFilter '!heavy'` still drops the tagged
 * tests and `describe`s of the other files.
 */
function moduleTagged(tag: string): string[] {
  const tagged = new RegExp(`(\\/\\/|\\*)\\s*@module-tag\\s+${tag}\\b`)
  const root = import.meta.dirname
  return ['src', 'scripts', 'spikes']
    .flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' }).map((f) => join(dir, f)),
    )
    .filter(
      (f) => /\.test\.(ts|tsx|mjs)$/.test(f) && tagged.test(readFileSync(join(root, f), 'utf8')),
    )
}
const SKIP_HEAVY = process.env['DFYOM_TEST_SKIP_HEAVY'] === '1'

const exclude = [...configDefaults.exclude, ...(SKIP_HEAVY ? moduleTagged('heavy') : [])]

export default defineConfig({
  test: {
    // Each full run records the modules every test file loaded (dynamic imports included) in
    // node_modules/.vite/vitest/<hash>/dependencies.json; `npm run test:changed` (`--changed main`)
    // reads them. A file without a record always runs (docs/conventions/testing.md#when-each-tier-runs).
    experimental: { recordDependencies: true },
    // CI skip guard: a test skipped for a reason not on CI_ALLOWED fails the run
    // (docs/conventions/testing.md#skips).
    reporters: process.env['CI'] ? ['default', './scripts/skip-guard.vitest.ts'] : ['default'],
    // Tags (docs/conventions/testing.md#tiers): a file opts in with a `// @module-tag heavy`
    // comment, a test or `describe` with `{ tags: ['heavy'] }`. Unknown tags fail (`strictTags`).
    tags: [
      {
        name: 'heavy',
        description:
          'Tier T3: over 3 s idle, a spawned process or worker thread, the global-setup bundles, or a seeded corpus',
        // One budget for heavy tests in every project (also over `ui`'s 30 s: its heavy files hold
        // the longest flows, up to 6 s idle). It wins over a `describe`'s own timeout, so a longer
        // budget (the spawned CLI flows) goes on each test.
        timeout: 60_000,
      },
    ],
    projects: [
      {
        test: {
          name: 'core',
          // spikes/biarc: spike S5's fitting checks (docs/research/s5-biarc-fitting.md)
          include: [
            'src/core/**/*.test.ts',
            'src/shared/**/*.test.ts',
            'scripts/**/*.test.mjs',
            'spikes/biarc/*.test.ts',
          ],
          exclude,
          environment: 'node',
          // No global setup: no core test reads its bundles (`inject`), so T1 does not build them.
          setupFiles: [FLAGS_SETUP],
          // T1/T2 (no heavy files): one module graph per worker, not per file, 44 s → 19 s for T1.
          // Passed 10 shuffled runs (proposal-test-tiers TT8); a full run keeps isolation.
          isolate: !SKIP_HEAVY,
          testTimeout: NODE_TIMEOUT,
        },
      },
      {
        test: {
          name: 'app',
          include: ['src/main/**/*.test.ts', 'src/renderer/**/*.test.ts'],
          exclude,
          environment: 'node',
          // bundles the test worker entry for the real worker_threads tests (docs/architecture/workers.md#testing)
          globalSetup: ['src/main/workers/global-setup.ts'],
          setupFiles: [FLAGS_SETUP],
          testTimeout: NODE_TIMEOUT,
        },
      },
      {
        test: {
          name: 'ui',
          include: ['src/renderer/**/*.test.tsx'],
          exclude,
          environment: 'jsdom',
          setupFiles: ['src/renderer/src/test/setup.ts'],
          // UI tests are multi-step flows through the whole app in jsdom: 1–2 s each when idle, 5–12 s
          // under heavy load. One budget for the project instead of per-test numbers
          // (docs/conventions/testing.md#commands, Timeouts).
          testTimeout: 30_000,
          css: { modules: { classNameStrategy: 'non-scoped' } },
        },
      },
    ],
  },
})
