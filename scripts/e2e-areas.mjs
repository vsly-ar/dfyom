// The e2e area tags (e2e/areas.json) and the check that every e2e test carries one.
// Doc: docs/conventions/testing.md#area-tags; plan: docs/plans/proposal-test-tiers.md (TT6).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** The known area tags, `@` included, in the order of e2e/areas.json. */
export const AREAS = Object.freeze(
  Object.keys(
    JSON.parse(readFileSync(new URL('../e2e/areas.json', import.meta.url), 'utf8')).areas,
  ),
)

/**
 * What is wrong with the tags of a Playwright `--list --reporter=json` report: a test without a
 * known area tag, or with an unknown `@tag` (a typo would leave it out of its area's runs).
 * The JSON reporter gives tags without their `@`.
 * @param {{ suites?: unknown[] }} report
 * @param {readonly string[]} [areas]
 * @returns {{ tests: number, problems: string[] }}
 */
export function areaProblems(report, areas = AREAS) {
  const known = new Set(areas.map((a) => a.replace(/^@/, '')))
  const problems = []
  let tests = 0
  /** @param {any} suite */
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      tests += spec.tests?.length ?? 1
      const where = `e2e/${spec.file}:${spec.line} ${spec.title}`
      const tags = spec.tags ?? []
      const unknown = tags.filter((t) => !known.has(t))
      if (unknown.length > 0)
        problems.push(`${where}: unknown tag ${unknown.map((t) => `@${t}`).join(', ')}`)
      if (!tags.some((t) => known.has(t))) problems.push(`${where}: no area tag`)
    }
    for (const s of suite.suites ?? []) walk(s)
  }
  for (const s of report.suites ?? []) walk(s)
  return { tests, problems }
}

/** The repo's e2e tests as Playwright lists them (no build, no app launch). */
export function listE2e() {
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli')
  const out = execFileSync(process.execPath, [cli, 'test', '--list', '--reporter=json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return JSON.parse(out)
}
