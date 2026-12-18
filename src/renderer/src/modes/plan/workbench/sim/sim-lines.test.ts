// SV4: the Simulation view's toolpath (sim-lines.ts) and its Show switches' memory (sim-show.ts).
// Doc: docs/plans/proposal-plan-simulation.md#show-and-hide
import { describe, expect, it } from 'vitest'
import { roleCode } from '../../../../../../core/post/program'
import { SEGMENT } from '../../../../viewport/toolpath-lines'
import { simDone, simLines } from './sim-lines'
import { readSimShow, SIM_SHOW_DEFAULT, writeSimShow } from './sim-show'

const unit = (inScope: boolean, from: number, to: number) => ({
  setupId: 's',
  planOperationId: 'op',
  toolId: 't',
  toolNumber: 1,
  inScope,
  from,
  to,
  start: 0,
  end: 0,
})

describe('the Simulation toolpath (SV4)', () => {
  // the stock frame → WCS: a shift by (−10, −20, −5)
  const pose = [1, 0, 0, -10, 0, 1, 0, -20, 0, 0, 1, -5]
  const job = {
    pose,
    // a rapid over, a plunge, a cut (scope); a cut outside the scope
    segments: Float64Array.from([
      10, 20, 10, 15, 25, 10, 15, 25, 10, 15, 25, 3, 15, 25, 3, 30, 25, 3, 30, 25, 3, 40, 25, 3,
    ]),
    rapid: Uint8Array.from([1, 0, 0, 0]),
    role: Uint8Array.from([roleCode('traverse'), roleCode('plunge'), roleCode('cut'), 0]),
    ends: Float64Array.from([1, 2, 4, 6]),
    units: [unit(true, 0, 3), unit(false, 3, 4)],
  }

  it('draws the scope units’ segments in the WCS, a straight-down feed as a plunge', () => {
    const s = simLines(job)!
    expect(s.lines.segments).toBe(3)
    expect([...s.lines.positions.slice(0, 6)]).toEqual([0, 0, 5, 5, 5, 5])
    expect([...s.lines.kind]).toEqual([SEGMENT.rapid, SEGMENT.plunge, SEGMENT.feed])
    expect([...s.lines.role!]).toEqual([roleCode('traverse'), roleCode('plunge'), roleCode('cut')])
    expect([...s.lines.starts]).toEqual([0])
    expect(simLines({ ...job, units: [unit(false, 0, 4)] })).toBeNull()
  })

  it('splits at the time: the segments ended by then are done', () => {
    const { ends } = simLines(job)!
    expect(simDone(ends, 0)).toBe(0)
    expect(simDone(ends, 1)).toBe(1)
    expect(simDone(ends, 3)).toBe(2)
    expect(simDone(ends, 99)).toBe(3)
  })

  it('remembers the switches that are on; never set: the defaults', () => {
    expect(readSimShow(undefined)).toBe(SIM_SHOW_DEFAULT)
    expect(writeSimShow(SIM_SHOW_DEFAULT)).toBe('tool,projection,ahead,rapids,stock,workholding')
    expect([...readSimShow('part,tool,nonsense')]).toEqual(['part', 'tool'])
    expect(readSimShow('').size).toBe(0)
  })
})
