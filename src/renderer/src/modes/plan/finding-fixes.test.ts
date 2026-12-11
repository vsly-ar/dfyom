// Hardening DF541 (UX audit 3 H4b): a depth no library tool reaches offers New tool… pre-filled
// with the closest tool's type and Ø and a flute long enough, in catalogue steps.
// Doc: docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field
import { describe, expect, it } from 'vitest'
import type { PlanWarning } from '../../../../core/plan/checks'
import { longerToolPrefill } from './finding-fixes'

const unfit = (params: Record<string, number | string>): PlanWarning => ({
  code: 'plan.toolUnresolved',
  severity: 'error',
  rule: 'noFittingTool',
  message: '',
  planOperationId: 'op1',
  params,
})

const tray = {
  check: 'fluteLength',
  closest: 'Flat 6',
  needed: 20.5,
  has: 20,
  closestType: 'flatEndMill',
  closestDiameter: 6,
  closestOverallLength: 50,
}

describe('longerToolPrefill (DF541)', () => {
  it('a 6 mm end mill with a 25 mm flute for a 20.5 mm cut, 55 mm long', () => {
    const r = longerToolPrefill(unfit(tray), 'mm')!
    expect(r.flute).toBe('25 mm')
    expect(r.prefill).toMatchObject({
      type: 'flatEndMill',
      diameter: { source: '6' },
      fluteLength: { source: '25' },
      overallLength: { source: '55' },
    })
  })

  it('inch: quarter-inch steps', () => {
    const r = longerToolPrefill(unfit({ ...tray, closestDiameter: 6.35 }), 'inch')!
    expect(r.flute).toBe('1 in')
    expect(r.prefill.diameter).toMatchObject({ source: '0.25' })
  })

  it('none for a check a longer tool does not cure, or another finding', () => {
    expect(longerToolPrefill(unfit({ check: 'cornerRadius', closest: 'Flat 3' }), 'mm')).toBe(
      undefined,
    )
    expect(longerToolPrefill({ ...unfit(tray), code: 'plan.check' }, 'mm')).toBe(undefined)
  })
})
