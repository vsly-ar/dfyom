// Vitest reporter of the CI skip guard (vitest.config.mts adds it when CI is set): fails the run when
// a test is skipped for a reason not on CI_ALLOWED. Doc: docs/conventions/testing.md#skips
import { relative } from 'node:path'
import type { Reporter, TestModule, Vitest } from 'vitest/node'
import {
  skipGuardMessage,
  unexpectedSkips,
  type Skipped,
} from '../src/shared/testing/capabilities.ts'

export default class SkipGuard implements Reporter {
  private vitest: Vitest | undefined

  onInit(vitest: Vitest): void {
    this.vitest = vitest
  }

  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    const config = this.vitest?.config
    // `-t` or `--tagsFilter` skips the tests it leaves out without a reason: then only reasoned
    // skips (ctx.skip) are judged.
    const filtered = config?.testNamePattern !== undefined || config?.tagsFilter !== undefined
    const root = config?.root ?? process.cwd()
    const skipped: Skipped[] = []
    for (const m of testModules)
      for (const t of m.children.allTests()) {
        const r = t.result()
        if (r.state !== 'skipped') continue
        const todo = t.options.mode === 'todo'
        if (filtered && !todo && r.note === undefined) continue
        skipped.push({
          name: `${relative(root, m.moduleId)} > ${t.fullName}`,
          reason: r.note,
          todo,
        })
      }
    const bad = unexpectedSkips(skipped)
    if (bad.length === 0) return
    process.stderr.write(`\n${skipGuardMessage(bad)}\n\n`)
    process.exitCode = 1
  }
}
