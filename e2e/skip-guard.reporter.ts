// Playwright reporter of the CI skip guard (playwright.config.ts adds it when CI is set): fails the
// run when a spec is skipped for a reason not on CI_ALLOWED. Doc: docs/conventions/testing.md#skips
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter'
import { skipGuardMessage, unexpectedSkips, type Skipped } from '../src/shared/testing/capabilities'

export default class SkipGuard implements Reporter {
  /** The last attempt of each skipped test (a retry may run it). */
  private readonly skipped = new Map<string, Skipped>()

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status !== 'skipped') {
      this.skipped.delete(test.id)
      return
    }
    // `test.skip(condition, reason)` and `test.fixme(…)` record an annotation with the reason.
    const a = [...result.annotations, ...test.annotations].find(
      (x) => x.type === 'skip' || x.type === 'fixme',
    )
    this.skipped.set(test.id, {
      name: `${test.location.file.replace(/^.*\/e2e\//, 'e2e/')} > ${test.titlePath().filter(Boolean).slice(1).join(' > ')}`,
      reason: a?.description,
      todo: a?.type === 'fixme',
    })
  }

  async onEnd(result: FullResult): Promise<{ status: FullResult['status'] } | undefined> {
    const bad = unexpectedSkips([...this.skipped.values()])
    if (bad.length === 0) return undefined
    process.stderr.write(`\n${skipGuardMessage(bad)}\n\n`)
    return { status: result.status === 'passed' ? 'failed' : result.status }
  }

  printsToStdio(): boolean {
    return false
  }
}
