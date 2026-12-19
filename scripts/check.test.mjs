import { describe, expect, it } from 'vitest'
import {
  SERIAL_ORDER,
  STEPS,
  exitCode,
  formatDuration,
  parseArgs,
  report,
  selectSteps,
  statusLine,
} from './check.mjs'
import { ESLINT_CACHE, eslintArgs, isCI, LINT_GROUPS, lintRuns } from './eslint.mjs'

const ok = (name, ms = 1000) => ({ name, code: 0, signal: null, ms, output: `${name} said ok\n` })
const bad = (name, ms = 1000) => ({ name, code: 2, signal: null, ms, output: `${name} broke\n` })

describe('check steps', () => {
  it('runs the four steps, the tests first in parallel and last in serial', () => {
    expect([...STEPS].sort()).toEqual(['format:check', 'lint', 'test', 'typecheck'])
    expect([...SERIAL_ORDER].sort()).toEqual([...STEPS].sort())
    expect(STEPS[0]).toBe('test')
    expect(SERIAL_ORDER.at(-1)).toBe('test')
  })

  it('parses --serial and rejects unknown options', () => {
    expect(parseArgs([])).toEqual({ serial: false, help: false, skip: [] })
    expect(parseArgs(['--serial'])).toEqual({ serial: true, help: false, skip: [] })
    expect(() => parseArgs(['--fast'])).toThrow(/unknown option --fast/)
  })

  it('leaves out the steps --skip names (CI shards the tests itself)', () => {
    expect(parseArgs(['--skip', 'test']).skip).toEqual(['test'])
    expect(parseArgs(['--skip=test,lint']).skip).toEqual(['test', 'lint'])
    expect(() => parseArgs(['--skip'])).toThrow(/needs a step name/)
    expect(() => parseArgs(['--skip', 'tests'])).toThrow(/unknown step tests/)
    expect(selectSteps(STEPS, ['test'])).toEqual(['typecheck', 'lint', 'format:check'])
    expect(selectSteps(SERIAL_ORDER, [])).toEqual(SERIAL_ORDER)
  })
})

describe('check output', () => {
  it('formats durations in seconds, then minutes', () => {
    expect(formatDuration(6_512)).toBe('6.5 s')
    expect(formatDuration(114_000)).toBe('1 min 54 s')
  })

  it('prints a status line per step', () => {
    expect(statusLine(ok('lint', 114_000))).toMatch(/^check: lint\s+ok\s+1 min 54 s$/)
    expect(statusLine(bad('test'))).toMatch(/^check: test\s+FAILED \(exit 2\)\s+1\.0 s$/)
    expect(statusLine({ name: 'test', code: null, signal: 'SIGTERM', ms: 0 })).toContain(
      'killed (SIGTERM)',
    )
    expect(statusLine({ ...bad('lint'), stopped: true })).toMatch(/^check: lint\s+stopped\s/)
  })

  it('prints only the failed steps’ output, then the summary', () => {
    const text = report([ok('test'), bad('lint'), ok('typecheck'), bad('format:check')], 61_000)
    expect(text).toContain('lint broke')
    expect(text).toContain('format:check broke')
    expect(text).not.toContain('said ok')
    expect(text.trimEnd().split('\n').at(-1)).toBe('check: FAILED: lint, format:check (1 min 1 s)')
    expect(report([ok('test'), ok('lint')], 2_000)).toBe('check: all 2 steps passed in 2.0 s')
  })

  it('exits non-zero when any step failed or was killed', () => {
    expect(exitCode([ok('test'), ok('lint')])).toBe(0)
    expect(exitCode([ok('test'), bad('lint')])).toBe(1)
    expect(exitCode([{ ...ok('test'), code: null, signal: 'SIGINT' }])).toBe(1)
  })
})

describe('lint cache', () => {
  it('caches locally and runs uncached in CI', () => {
    expect(eslintArgs([], {})).toEqual([
      '.',
      '--cache',
      '--cache-strategy',
      'content',
      '--cache-location',
      ESLINT_CACHE,
    ])
    expect(eslintArgs(['--fix'], { CI: 'true' })).toEqual(['.', '--fix'])
    expect(eslintArgs(['src/core', '--fix'], { CI: '1' })).toEqual(['src/core', '--fix'])
  })

  it('lints the repo in three groups, a given target in one run', () => {
    const ci = lintRuns(['--fix'], { CI: 'true' })
    expect(ci).toHaveLength(LINT_GROUPS.length)
    expect(ci[0]).toEqual(['src/renderer', '--fix'])
    expect(ci[2]).toEqual([
      '.',
      '--ignore-pattern',
      'src/renderer/**',
      '--ignore-pattern',
      'src/core/**',
      '--fix',
    ])
    const local = lintRuns([], {})
    expect(local.map((r) => r[r.length - 1])).toEqual([
      `${ESLINT_CACHE}renderer/`,
      `${ESLINT_CACHE}core/`,
      `${ESLINT_CACHE}rest/`,
    ])
    expect(lintRuns(['src/core'], { CI: '1' })).toEqual([['src/core']])
  })

  it('reads CI like GitHub Actions sets it', () => {
    expect(isCI({ CI: 'true' })).toBe(true)
    expect(isCI({ CI: '1' })).toBe(true)
    expect(isCI({})).toBe(false)
    expect(isCI({ CI: '' })).toBe(false)
    expect(isCI({ CI: 'false' })).toBe(false)
    expect(isCI({ CI: '0' })).toBe(false)
  })
})
