// @module-tag heavy
// DF1314: a chamfer cut again after an edit goes through the material check: in full like a new
// one, for the difference over the bevel its run cut. A correct widening is never refused.
// Spec: docs/modes/safe-links.md#material-check-df224 (Recut units)
import { describe, expect, it } from 'vitest'
import { pocket, rect } from '../design/edge-break.fixture'
import { side, widened, type Plan } from './chamfer-recut.fixture'
import { rim, step, type Features } from './left-out.fixture'

const RULES = ['cutIntoMaterial', 'travelIntoMaterial', 'recutUnsure']
/** The export's refusal rule, and the rules of what it warns of. */
const exported = async (p: Plan) => {
  const r = await p.exported()
  return r.isErr()
    ? { refused: r.unwrapErr().issues[0]?.rule, message: r.unwrapErr().message }
    : {
        warned: r
          .unwrap()
          .warnings.filter((w) => RULES.includes(w.rule))
          .map((w) => w.rule),
      }
}
/** The same check as Plan's findings. */
const found = async (p: Plan) => {
  await p.generate()
  return p
    .findings()
    .filter((w) => RULES.includes(w.rule))
    .map((w) => [w.rule, w.severity, w.planOperationId === p.op().id])
}
const STEP = ['profile1', {}] as const
const RIM = ['pocket1', {}] as const
const ledge: Features = [
  pocket(3, rect(50, 30, 43, 40, 3)),
  pocket(5, rect(50, 30, 40, 20, 3), { on: 'pocket1.floor' }),
]
/** A pocket's edge on a floor, the wall round it 4 mm off. */
const walled: Features = [
  pocket(3, rect(50, 30, 58, 38, 3)),
  pocket(8, rect(50, 30, 50, 30, 3), { on: 'pocket1.floor' }),
]
const round: Features = [pocket(5, { kind: 'circle', center: ['50', '30'], diameter: '20' })]

describe('the material check of a chamfer cut again (DF1314)', () => {
  it.each([
    ['for the difference', true],
    ['in full', false],
  ])(
    '%s: a V-bit too small for the metal above it is refused, as in a new plan',
    async (_, known) => {
      const { p, full } = await widened(walled, ['pocket2', {}], ['2', '4'], '4', { known })
      expect(await exported(full)).toMatchObject({ refused: 'cutIntoMaterial' })
      expect(await exported(p)).toMatchObject({ refused: 'cutIntoMaterial' })
      expect(await found(p)).toEqual([['cutIntoMaterial', 'error', true]])
    },
    120_000,
  )

  // DF1396: a new bevel's levels end where the ones above made room. For the difference they do not
  // know what the run cut, so that one is still refused
  it.each([
    ['for the difference: refused', true, { refused: 'cutIntoMaterial' }],
    ['in full: exported', false, { warned: [] }],
  ])(
    'levels without room over a step, %s',
    async (_, known, result) => {
      const { p, full } = await widened(step, STEP, ['2', '3.2'], '6', { known })
      expect(await exported(full)).toEqual({ warned: [] })
      expect(await exported(p)).toMatchObject(result)
    },
    120_000,
  )

  it.each([
    ['over a step', step, STEP, ['1', '2.4'], '4', {}],
    ['over a step, in full', step, STEP, ['1', '2.4'], '4', { known: false }],
    ['over a step, after an end mill', step, STEP, ['3', '7'], '12', { rough: true }],
    ['on a rim', [rim], RIM, ['2', '3.6'], '6', {}],
    ['on a rim, by a V-bit no taller than it', [rim], RIM, ['1.5', '2.6'], '4', {}],
    ['on a rim, less than a level', [rim], RIM, ['1', '1.4'], '4', {}],
    ['on a lowered side', [rim, side], RIM, ['1', '2.4'], '12', {}],
    ['where a stretch was sharp', ledge, ['pocket2', {}], ['0.7', '1.4'], '12', { next: '2' }],
    // the wall beside the ledge is nearer than the bevel's width (DF1342)
    ['beside a near wall', ledge, ['pocket2', {}], ['1.5', '2.4'], '4', {}],
    ['on a round rim', round, RIM, ['1', '1.8'], '12', {}],
    ['on a round rim, by a V-bit no taller than it', round, RIM, ['1.5', '2.6'], '4', {}],
  ] as [string, Features, [string, object], [string, string], string, object][])(
    'a correct widening %s is exported without a word',
    async (_, base, edge, w, tool, more) => {
      const { p, full } = await widened(base, edge, w, tool, more)
      expect(await exported(full)).toEqual({ warned: [] })
      expect(await exported(p)).toEqual({ warned: [] })
      expect(await found(p)).toEqual([])
    },
    120_000,
  )

  it.each([
    ['the part is not evaluated: no edges known', [rim], RIM, ['1.5', '2.6'], { evaluated: false }],
  ] as [string, Features, [string, object], [string, string], object][])(
    'warns and goes on when %s',
    async (_, base, edge, w, more) => {
      const { p } = await widened(base, edge, w, '4', more)
      expect(await exported(p)).toEqual({ warned: ['recutUnsure'] })
      expect(await found(p)).toEqual([['recutUnsure', 'warning', true]])
    },
    120_000,
  )
})
