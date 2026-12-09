import { describe, expect, it } from 'vitest'
import { audit, format } from './test-tiers.mjs'

/** One report file: `tests` as [name, ms, tags]; wall from 1000 to 1000 + wall. */
const file = (name, wall, tests, status = 'passed') => ({
  name: `/repo/${name}`,
  startTime: 1000,
  endTime: 1000 + wall,
  assertionResults: tests.map(([fullName, duration, tags = []]) => ({
    fullName,
    duration,
    status,
    tags,
  })),
})

describe('test tiers audit', () => {
  it('lists untagged files over 3 s by their wall time and heavy files under 0.5 s', () => {
    const a = audit(
      {
        testResults: [
          file('slow.test.ts', 4000, [
            ['a', 1500],
            ['b', 1500],
          ]),
          file('fine.test.ts', 2900, [['a', 2900]]),
          file('quick-heavy.test.ts', 200, [['a', 200, ['heavy']]]),
          file('heavy.test.ts', 9000, [['a', 9000, ['heavy']]]),
        ],
      },
      '/repo',
    )
    expect(a.slowUntagged).toEqual([{ file: 'slow.test.ts', ms: 4000 }])
    expect(a.fastHeavy).toEqual([{ file: 'quick-heavy.test.ts', ms: 200 }])
    expect(a.slowUntaggedTests).toEqual([])
  })

  it('counts only the untagged tests of a partly tagged file, and lists a slow untagged test', () => {
    const a = audit(
      {
        testResults: [
          file('part.test.ts', 30_000, [
            ['loop', 26_000, ['heavy']],
            ['x', 1000],
            ['y', 1000],
          ]),
          file('one-slow.test.ts', 30_000, [
            ['loop', 22_000, ['heavy']],
            ['slow', 4000],
          ]),
        ],
      },
      '/repo',
    )
    expect(a.slowUntagged).toEqual([{ file: 'one-slow.test.ts', ms: 4000 }])
    expect(a.slowUntaggedTests).toEqual([{ file: 'one-slow.test.ts', test: 'slow', ms: 4000 }])
    // a partly tagged file is never "heavy and fast"
    expect(a.fastHeavy).toEqual([])
  })

  it('leaves out tests that did not run', () => {
    const a = audit(
      { testResults: [file('skipped.test.ts', 0, [['a', null, ['heavy']]], 'skipped')] },
      '/repo',
    )
    expect(a).toEqual({ slowUntagged: [], slowUntaggedTests: [], fastHeavy: [] })
  })

  it('formats one finding per line with counts', () => {
    const text = format({
      slowUntagged: [{ file: 'slow.test.ts', ms: 4000 }],
      slowUntaggedTests: [],
      fastHeavy: [{ file: 'quick.test.ts', ms: 120 }],
    })
    expect(text).toContain('Untagged files over 3.0 s (tag `heavy` or make them faster): 1')
    expect(text).toContain('    4.0 s  slow.test.ts')
    expect(text).toContain('Untagged tests over 3.0 s: 0')
    expect(text).toContain('    0.1 s  quick.test.ts')
  })
})
