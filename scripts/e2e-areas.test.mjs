// Every e2e test carries a known area tag (docs/conventions/testing.md#area-tags, TT6).
import { describe, expect, it } from 'vitest'
import { AREAS, areaProblems, listE2e } from './e2e-areas.mjs'

const spec = (title, tags, file = 'a.e2e.ts', line = 1) => ({
  title,
  tags,
  file,
  line,
  tests: [{}],
})

describe('e2e area tags', () => {
  it('the set is small, fixed and spelled as tags', () => {
    expect(AREAS).toEqual(['@design', '@plan', '@run', '@library', '@import', '@agent', '@shell'])
  })

  it('finds a test without an area tag and an unknown tag', () => {
    const report = {
      suites: [
        {
          specs: [spec('ok @plan', ['plan']), spec('none', [], 'b.e2e.ts', 7)],
          suites: [{ specs: [spec('typo @desing', ['desing'], 'c.e2e.ts', 3)] }],
        },
      ],
    }
    expect(areaProblems(report)).toEqual({
      tests: 3,
      problems: [
        'e2e/b.e2e.ts:7 none: no area tag',
        'e2e/c.e2e.ts:3 typo @desing: unknown tag @desing',
        'e2e/c.e2e.ts:3 typo @desing: no area tag',
      ],
    })
  })

  // Spawns Playwright's `--list` (≈ 2–3 s idle; no build, no app launch).
  it('every e2e test has a known area tag', { tags: ['heavy'] }, () => {
    const { tests, problems } = areaProblems(listE2e())
    expect(tests).toBeGreaterThan(200)
    expect(problems).toEqual([])
  })
})
