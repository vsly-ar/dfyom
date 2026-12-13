// Capability skips: a test that cannot run here skips with a fixed reason, and CI fails on a reason
// not on its allowlist. Environment-neutral (no Node types: `process` is read through globalThis),
// so Vitest tests, the Playwright specs and both skip-guard reporters share it.
// Doc: docs/conventions/testing.md#skips
//
// Relevance ("not worth running for this change") is decided by tier selection, never here.

/** The fixed reason of each capability's skip, as the test report shows it. */
export const SKIP = {
  macOrWindows: 'macOS/Windows only',
  posixModes: 'POSIX file modes only',
  workerBundle: 'worker bundle missing or stale: run npm run build',
  allLinkSeeds: 'LINK_SEED selects one seed',
  devBuild: 'development builds only',
  reviewDir: 'review captures only: set DFYOM_REVIEW_DIR',
  perfRun: 'timing runs only: set DFYOM_PERF=1',
} as const

export type CapabilityName = keyof typeof SKIP
export type SkipReason = (typeof SKIP)[CapabilityName]

/** Whether a test's precondition holds here, and the reason its skip gives when it does not. */
export interface Capability {
  readonly available: boolean
  readonly reason: SkipReason
}

/** A capability found where the test is (a built file, a running app's UI). */
export function capability(name: CapabilityName, available: boolean): Capability {
  return { available, reason: SKIP[name] }
}

const host = (
  globalThis as {
    process?: { platform: string; env: Record<string, string | undefined> }
  }
).process
const platform = host?.platform
const env = host?.env ?? {}

/** The capabilities known from the environment when a test file loads. */
export const can = {
  macOrWindows: capability('macOrWindows', platform === 'darwin' || platform === 'win32'),
  posixModes: capability('posixModes', platform !== undefined && platform !== 'win32'),
  allLinkSeeds: capability('allLinkSeeds', env['LINK_SEED'] === undefined),
  reviewDir: capability('reviewDir', !!env['DFYOM_REVIEW_DIR']),
  perfRun: capability('perfRun', env['DFYOM_PERF'] === '1'),
} as const satisfies Partial<Record<CapabilityName, Capability>>

/** Vitest's `ctx.skip(condition, note)`: the note becomes the skipped test's reason in the report. */
export interface SkipContext {
  skip(condition: boolean, note?: string): void
}

/**
 * Skips the running test with the capability's reason unless it is available. Call it first in the
 * test, or in `beforeEach` for a block: `describe.skipIf`/`it.skipIf` record no reason, so the CI
 * guard rejects them.
 */
export function need(ctx: SkipContext, c: Capability): void {
  ctx.skip(!c.available, c.reason)
}

/**
 * Skip reasons CI accepts (Linux runners, a production build for e2e). Every other reason, and a
 * skip without one, fails CI: coverage cannot drop silently ("worker bundle missing" is not here).
 */
export const CI_ALLOWED: readonly SkipReason[] = [
  SKIP.macOrWindows,
  SKIP.devBuild,
  SKIP.reviewDir,
  SKIP.perfRun,
]

/** A skipped test as a reporter saw it. */
export interface Skipped {
  /** File and full test name, for the message. */
  readonly name: string
  /** The skip's note; undefined for `it.skip`, `skipIf` and a filtered-out test. */
  readonly reason: string | undefined
  /** `it.todo`/`test.fixme`: allowed only with a plan row id (e.g. DF123, TT4, SM-7) in its name. */
  readonly todo?: boolean
}

const PLAN_ROW = /\b[A-Z]{1,4}-?\d+\b/

/** The skips CI must not accept: an unlisted or missing reason, or a todo without a plan row id. */
export function unexpectedSkips(
  skipped: readonly Skipped[],
  allowed: readonly string[] = CI_ALLOWED,
): Skipped[] {
  return skipped.filter((s) =>
    s.todo ? !PLAN_ROW.test(s.name) : s.reason === undefined || !allowed.includes(s.reason),
  )
}

/** The guard's report: one line per unexpected skip. */
export function skipGuardMessage(unexpected: readonly Skipped[]): string {
  return [
    `Skip guard: ${unexpected.length} test(s) skipped for a reason CI does not allow (docs/conventions/testing.md#skips):`,
    ...unexpected.map(
      (s) =>
        `  - ${s.name}: ${s.todo ? 'todo without a plan row id' : (s.reason ?? 'no reason given')}`,
    ),
  ].join('\n')
}
