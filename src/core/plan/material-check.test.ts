// Plan's findings of the material check (hardening DF225 T1): codes, rules and params per hit.
// Doc: docs/modes/safe-links.md#material-check-df224
import { describe, expect, it } from 'vitest'
import { fail, Ok } from '../../shared/result'
import type { PlanOperationInput } from './inputs'
import { materialFindings } from './material-check'

const setup = { id: 's1', retractHeight: 2, clearanceHeight: 10 }
const own = [
  { planOperationId: 'a', setup },
  { planOperationId: 'b', setup },
] as PlanOperationInput[]

describe('material findings (DF225 T1)', () => {
  it('travel is plan.travel, a cut under material plan.check, an unplanned cut a warning', () => {
    const findings = materialFindings(
      's1',
      own,
      Ok({
        hits: [
          {
            index: 0,
            kind: 'travel',
            role: 'traverse',
            rapid: true,
            at: [10, 20, 0.5],
            material: 0,
            limit: -0.5,
          },
          {
            index: 1,
            kind: 'travel',
            role: 'approach',
            rapid: false,
            at: [12, 20, 0.2],
            material: 0,
            limit: -0.8,
          },
        ],
        standing: [],
        engagements: [{ index: 1, role: 'link', at: [30, 40, -2], volume: 3.25, moves: 3 }],
      }),
    )
    expect(findings.map((f) => [f.code, f.severity, f.rule, f.planOperationId])).toEqual([
      ['plan.travel', 'error', 'travelIntoMaterial', 'a'],
      ['plan.travel', 'error', 'travelIntoMaterial', 'b'],
      ['plan.travel.engagement', 'warning', 'engagement', 'b'],
    ])
    expect(findings[0]!.message).toBe(
      'a rapid at X 10 Y 20 Z 0.5 passes material up to Z 0; travel stays 1 mm above the material: regenerate, or check the setups before it',
    )
    expect(findings[1]!.message).toMatch(/^a fed approach at X 12 Y 20 Z 0.2 passes material/)
    expect(findings[0]!.params).toEqual({
      setupId: 's1',
      x: 10,
      y: 20,
      z: 0.5,
      material: 0,
      role: 'traverse',
    })
    expect(findings[2]!.message).toMatch(
      /^a fed link ending at X 30 Y 40 Z -2 cuts 3.25 mm³ of material outside the operation \(and 2 more moves\)/,
    )
    expect(findings[2]!.params).toEqual({
      setupId: 's1',
      role: 'link',
      x: 30,
      y: 40,
      z: -2,
      volume: 3.25,
      limit: 0.5,
      moves: 3,
    })
  })

  it('a check that cannot run is one plan.check error on its operation (DF251)', () => {
    const findings = materialFindings(
      's1',
      own,
      fail('plan.check', 'too large', {
        issues: [{ path: [1], rule: 'regionTooLarge', message: 'too large' }],
      }),
    )
    expect(findings).toEqual([
      {
        code: 'plan.check',
        severity: 'error',
        message: 'too large',
        planOperationId: 'b',
        rule: 'regionTooLarge',
        params: { setupId: 's1' },
      },
    ])
  })
})
