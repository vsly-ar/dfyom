// Hardening DF1587: every tool's Z travel, estimated from the stickouts.
// Doc: docs/architecture/grbl.md#every-tools-z-travel-df1587
import { describe, expect, it } from 'vitest'
import { laterToolFindings, laterToolsFrom, zeroWindow, type ToolReach } from './later-tools'

const tool = (n: number, stickout: number | undefined, min: number, op = n - 1): ToolReach => ({
  op,
  n,
  name: `tool ${n}`,
  ...(stickout === undefined ? {} : { stickout }),
  waits: n > 1,
  min,
  max: 10,
})
const RANGE = [-45, 0] as const
/** The trial's program: 6 mm at 24 mm, 3 mm at 19 mm down to −13, V-bit at 13 mm. */
const TRIAL = [tool(1, 24, -5), tool(2, 19, -13), tool(3, 13, -1)]

describe('laterToolFindings', () => {
  it('warns of a later tool that ends past the bottom, by the difference of the stickouts', () => {
    // tool 1 fits (−38 − 5 = −43), tool 2 touches off 5 mm lower: −43 − 13 = −56; tool 3: −50
    const w = laterToolFindings(TRIAL, RANGE, -38)
    expect(w.map((f) => [f.params['toolNumber'], f.params['end'], f.params['by']])).toEqual([
      [2, 'low', 11],
      [3, 'low', 5],
    ])
    expect(w.every((f) => f.rule === 'laterToolTravel' && f.severity === 'warning')).toBe(true)
    expect(w[0]!.message).toContain('11 mm past the bottom')
  })

  it('the virtual machine: every tool has the first one’s zero', () => {
    const alike = TRIAL.map((t) => ({ ...t, sameZero: true as const }))
    const w = laterToolFindings(alike, RANGE, -38)
    expect(w.map((f) => [f.params['toolNumber'], f.params['by']])).toEqual([[2, 6]])
    expect(w[0]!.message).toContain('on the virtual machine')
    expect(w[0]!.params).not.toHaveProperty('stickout')
  })

  it('says nothing where every tool fits', () => {
    expect(laterToolFindings(TRIAL, RANGE, -25)).toEqual([])
  })

  it('a longer later tool runs past the top', () => {
    const w = laterToolFindings([tool(1, 20, -2), tool(2, 40, -2)], RANGE, -15)
    expect(w.map((f) => [f.params['end'], f.params['by']])).toEqual([['high', 15]])
  })

  it('the same tool again, deeper than its first run', () => {
    const again = { ...tool(1, 24, -20, 2), waits: true }
    const w = laterToolFindings([tool(1, 24, -5), tool(2, 24, -1), again], RANGE, -30)
    expect(w.map((f) => f.params['by'])).toEqual([5])
  })

  it('without a zero: only when no height of the stock suits every tool', () => {
    expect(laterToolFindings(TRIAL, RANGE, undefined)).toEqual([])
    // 40 mm stickout difference and 20 mm of range each: 15 mm more than the travel
    const w = laterToolFindings([tool(1, 55, -10), tool(2, 15, -10)], RANGE, undefined)
    expect(w).toHaveLength(1)
    expect(w[0]!.params).toMatchObject({ toolNumber: 2, end: 'both', by: 15 })
    // a first tool that waits has no zero yet
    const waits = [{ ...TRIAL[0]!, waits: true }, ...TRIAL.slice(1)]
    expect(laterToolFindings(waits, RANGE, -38)).toEqual([])
  })

  it('guesses nothing about a tool whose stickout is not known, nor beside a travel error', () => {
    expect(laterToolFindings([tool(1, 24, -5), tool(2, undefined, -30)], RANGE, -38)).toEqual([])
    expect(laterToolFindings([tool(1, 24, -5), tool(2, 24, -60)], RANGE, -38)).toEqual([])
  })
})

it('zeroWindow: the first tool’s zero at which every tool fits', () => {
  const w = zeroWindow(TRIAL, RANGE)
  expect(w).toEqual({ from: -27, to: -10 })
  expect(laterToolFindings(TRIAL, RANGE, w.from)).toEqual([])
  expect(laterToolFindings(TRIAL, RANGE, w.from - 0.1)).toHaveLength(1)
})

it('laterToolsFrom: a start at a line counts from the tool that cuts there', () => {
  // tool 2 in the spindle, zeroed at −31: it fits itself, tool 3 lies 6 mm lower
  expect(laterToolsFrom(TRIAL, 1, false, RANGE, -31)).toEqual([])
  expect(laterToolsFrom(TRIAL, 1, false, RANGE, -39).map((f) => f.params['by'])).toEqual([1])
  expect(laterToolsFrom(TRIAL, 1, true, RANGE, -39)).toEqual([])
  expect(laterToolsFrom(TRIAL, 2, false, RANGE, -39)).toEqual([])
})
