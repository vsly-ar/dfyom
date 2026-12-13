// CI's e2e shards (docs/conventions/testing.md#ci-e2e-job): every spec in exactly one shard, even in
// length, and the CI log parser behind `--update`.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { measuredSeconds, secondsFromLog, shardOf, specFiles, splitByTime } from './e2e-shards.ts'

describe('e2e shards', () => {
  it('puts the longest files in different shards and fills the shortest one', () => {
    const shards = splitByTime(['a', 'b', 'c', 'd', 'e'], { a: 10, b: 9, c: 5, d: 4, e: 2 }, 2)
    expect(shards).toEqual([
      { files: ['a', 'd', 'e'], seconds: 16 },
      { files: ['b', 'c'], seconds: 14 },
    ])
  })

  it('counts a file without a time as the mean one', () => {
    const shards = splitByTime(['a', 'b', 'new'], { a: 10, b: 20 }, 3)
    expect(shards.map((s) => s.seconds)).toEqual([20, 15, 10])
  })

  it('refuses a shard that is not one', () => {
    for (const bad of ['', '0/6', '7/6', '2', '2/6/1', 'a/6'])
      expect(() => shardOf(bad)).toThrow('DFYOM_E2E_SHARD')
    expect(() => shardOf('2/2', ['a'], {})).toThrow('no e2e spec left')
  })

  it("CI's shards hold every spec once, the longest under 17 min", () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
    const e2e = ci.slice(ci.indexOf('\n  e2e:\n'))
    const matrix = /shard: \[([\d, ]+)\]/.exec(e2e)?.[1]?.split(',').map(Number) ?? []
    const n = matrix.length
    expect(matrix).toEqual(Array.from({ length: n }, (_, i) => i + 1))
    const all = matrix.flatMap((i) => shardOf(`${i}/${n}`))
    expect(all.toSorted()).toEqual(specFiles())
    // a runner can be 1.6× slower: 17 min become 27 of the job's 30
    for (const s of splitByTime(specFiles(), measuredSeconds(), n))
      expect(s.seconds / 60).toBeLessThan(17)
  })

  it('reads the times of passed tests from a CI log, colours included', () => {
    const log = [
      'e2e (1)\tRun\t2026-12-13T13:35:15Z   \x1b[32m✓\x1b[39m   1 e2e/a.e2e.ts:113:1 › run: x (DF238) @run\x1b[2m (23.2s)\x1b[22m',
      '2026-12-13T13:36:15Z   ✓  12 e2e/a.e2e.ts:200:3 › plan: y @plan (1.5m)',
      '2026-12-13T13:36:15Z   ✓  13 e2e/b.e2e.ts:20:1 › z @plan (500ms)',
      '2026-12-13T13:36:15Z   ✘  14 e2e/c.e2e.ts:20:1 › failed @plan (1.9m)',
      '2026-12-13T13:36:15Z   -  15 e2e/d.e2e.ts:20:1 › skipped @plan',
      '2026-12-13T13:36:15Z ✓ built in 1.17s',
    ].join('\n')
    expect(secondsFromLog(log)).toEqual({ 'a.e2e.ts': 113.2, 'b.e2e.ts': 0.5 })
  })
})
