// Setup panel helpers (v0.2 task F6, model.ts): the WCS corner named by part faces, the window's
// setup, operation steps across setups of one direction, per-setup export blocking.
// Doc: docs/conventions/ui.md#design-and-plan-controls-v02
import { describe, expect, it } from 'vitest'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { len, libraryInput } from '../../../../core/library/library.fixture'
import { addRoughPass, flat6, opsOf, planSetup } from '../../../../core/plan/plan.fixture'
import {
  currentSetup,
  isError,
  isWarning,
  operationStep,
  roughingBefore,
  setupCorner,
  setupExportBlocked,
} from './model'

const stock = { length: 100, width: 60, thickness: 20 }
const height = { value: '5', unit: 'mm' } as unknown as SetupDTO['clearanceHeight']

const setup = (id: string, ops: string[], extra: Partial<SetupDTO> = {}): SetupDTO => ({
  id,
  name: id,
  passes: [],
  workOffset: 'G54',
  clearanceHeight: height,
  retractHeight: height,
  operations: ops.map((o) => ({ id: o, designOperationIds: [o], overrides: {}, strategy: {} })),
  ...extra,
})

const plan = (setups: SetupDTO[]) => ({ setups }) as unknown as PlanDTO

describe('setupCorner', () => {
  it('names the part corner of the work zero by the faces meeting there', () => {
    expect(setupCorner(setup('a', []), stock)).toBe('front left')
    expect(setupCorner(setup('a', [], { direction: '-z' }), stock)).toBe('back left')
    expect(setupCorner(setup('a', [], { direction: '+x' }), stock)).toBe('bottom front')
    expect(setupCorner(setup('a', [], { direction: '-y' }), stock)).toBe('bottom left')
    // a turned setup: the work zero moves to the lower-left corner of the turned face
    expect(setupCorner(setup('a', [], { rotation: 90 }), stock)).toBe('back left')
    expect(setupCorner(setup('a', [], { rotation: 180 }), stock)).toBe('back right')
    expect(setupCorner(setup('a', [], { rotation: 270 }), stock)).toBe('front right')
  })
})

describe('currentSetup', () => {
  const p = plan([setup('s1', ['a']), setup('s2', ['b', 'c'])])
  it('follows the selection, then the last selection, else the first setup', () => {
    expect(currentSetup(p, null, undefined).id).toBe('s1')
    expect(currentSetup(p, 's2', undefined).id).toBe('s2')
    expect(currentSetup(p, 'c', 's1').id).toBe('s2')
    expect(currentSetup(p, null, 'b').id).toBe('s2')
    expect(currentSetup(p, null, 'gone').id).toBe('s1')
  })
})

describe('operationStep', () => {
  const p = plan([
    setup('bottom', ['a'], { direction: '-z' }),
    setup('top', ['b', 'c']),
    setup('top2', ['d']),
  ])
  it('moves within a setup and across into a neighbouring setup of the same direction only', () => {
    expect(operationStep(p, 'b', 1)).toEqual({ toIndex: 1 })
    expect(operationStep(p, 'c', 1)).toEqual({ toSetupId: 'top2', toIndex: 0 })
    expect(operationStep(p, 'd', -1)).toEqual({ toSetupId: 'top', toIndex: 2 })
    expect(operationStep(p, 'b', -1)).toBeUndefined()
    expect(operationStep(p, 'a', 1)).toBeUndefined()
    expect(operationStep(p, 'd', 1)).toBeUndefined()
  })
})

describe('setupExportBlocked', () => {
  const s1 = setup('s1', ['a'])
  const s2 = setup('s2', ['b'])
  const w = (extra: Partial<PlanWarning>): PlanWarning => ({
    code: 'plan.check',
    severity: 'error',
    message: 'x',
    rule: 'r',
    params: {},
    ...extra,
  })
  it('blocks on its own operations’ errors and plan-wide errors not about another setup', () => {
    expect(setupExportBlocked([w({ planOperationId: 'b' })], s1)).toBe(false)
    expect(setupExportBlocked([w({ planOperationId: 'b' })], s2)).toBe(true)
    expect(setupExportBlocked([w({ planOperationId: 'a', severity: 'warning' })], s1)).toBe(false)
    expect(setupExportBlocked([w({ params: { setupId: 's2' } })], s1)).toBe(false)
    expect(setupExportBlocked([w({})], s1)).toBe(true)
  })
})

describe('finding severity', () => {
  it('counts only `warning` findings as warnings; `info` is a note', () => {
    const f = (severity: PlanWarning['severity']) => ({ severity }) as PlanWarning
    expect([f('error'), f('warning'), f('info')].map(isWarning)).toEqual([false, true, false])
    expect([f('error'), f('warning'), f('info')].map(isError)).toEqual([true, false, false])
  })
})

describe('roughingBefore (DF122 R2, PW8: the "rest" chip from the rough pass)', () => {
  /** A lid with a 60 × 40 pocket, a Ø 3 and a Ø 8 in the library, and its plan. */
  async function lid() {
    const s = await planSetup({
      part: false,
      stock: {
        name: 'Lid',
        shape: 'block' as const,
        length: '80',
        width: '50',
        thickness: '12',
        material: { name: 'Walnut', class: 'hardwood' as const },
      },
    })
    for (const [name, d] of [
      ['Flat 3', '3'],
      ['Flat 8', '8'],
    ] as const)
      await s.run('library.tool.add', {
        values: libraryInput({ ...flat6(), name, diameter: len(d), fluteLength: len('15') }),
      })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['40', '25'], length: '60', width: '40' },
      depth: '8',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    return { s, planId, pocket: opsOf(s.plan(planId))[0]! }
  }

  it('names the roughing of the target’s enabled rough pass; none without one or while off', async () => {
    const { s, planId, pocket } = await lid()
    expect(roughingBefore(s.plan(planId), pocket)).toBeUndefined()
    const passId = await addRoughPass(s, planId, [pocket.id])
    const plan = s.plan(planId)
    // the stored plan holds no roughing operation: the chip reads the machining view
    expect(plan.setups[0]!.operations.map((o) => o.id)).toEqual([pocket.id])
    expect(roughingBefore(plan, opsOf(plan)[0]!)).toEqual({
      id: `${pocket.id}_rough`,
      name: 'Pocket 1 · roughing',
    })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ id: passId, enabled: false }],
    })
    const off = s.plan(planId)
    expect(roughingBefore(off, opsOf(off)[0]!)).toBeUndefined()
  })
})
