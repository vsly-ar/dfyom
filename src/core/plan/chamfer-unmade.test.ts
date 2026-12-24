// @module-tag heavy
// DF1336: where the bevel of one stretch of a chamfer or fillet cannot be made, only that stretch
// stays sharp. The part, the toolpath and the finding agree on which it is and how long: the moves
// are measured against the evaluated part beside both the bevelled and the sharp runs, and the
// program is replayed on a stock.
// Spec: docs/architecture/geometry.md#a-bevel-that-cannot-be-made
import { describe, expect, it } from 'vitest'
import { noBevelAt } from '../design/edge-break.fixture'
import { loadManifold } from '../geometry/manifold'
import type { Vec3 } from '../geometry/model'
import { chamferMill } from '../toolpath/testing/fixtures'
import { programCuts, stockOracle } from '../toolpath/testing/stock-oracle'
import { mill, vbitOnly } from './chamfer-recut.fixture'
import {
  ball,
  cut,
  overPart,
  rect,
  roundingMill,
  unmadeRuns,
  vbit,
  type Run,
} from './chamfer-walls.fixture'
import type { PlanWarning } from './checks'
import { CHAMFER, planOf, type Features } from './left-out.fixture'

const build =
  (features: Features) =>
  async (run: Run, partId: string): Promise<void> => {
    for (const [kind, args] of features) await run(`design.${kind}.add`, { partId, ...args })
  }
const lengthOf = (runs: readonly { length: number }[]) => runs.reduce((n, r) => n + r.length, 0)
type Cut = Awaited<ReturnType<typeof cut>>
const breakOf = (r: Cut) =>
  r.evaluations!.planState!(r.setup!.d.doc, r.planId!).evaluation!.breaks[0]!

/** The runs that stay sharp: the same in the part, the finding and the toolpath; their length. */
function agreed(
  r: Cut,
  width: number,
  ends: number,
  own: (x: number, y: number) => boolean,
  scallop = 0.03,
) {
  expect(r.errors).toEqual([])
  const made = breakOf(r)
  expect(made).toMatchObject({ bevel: 'runs' })
  const sharp = unmadeRuns(r, CHAMFER).filter((x) => own(x.points[0]![0], x.points[0]![1]))
  expect(made.failed).toBeCloseTo(lengthOf(sharp), 6)
  const { warnings } = r.setup!.query('plan.warning.list', { planId: r.planId! }) as {
    warnings: PlanWarning[]
  }
  const finding = warnings.find((w) => w.rule === 'unmade')
  expect(finding?.params).toMatchObject({
    sharp: Math.round(lengthOf(sharp) * 10) / 10,
    of: Math.round((lengthOf(sharp) + lengthOf(made.runs!)) * 10) / 10,
  })
  // the bevel is cut to the ends of its runs, and nothing beside the sharp ones
  const bevelled = overPart(r, CHAMFER, width, ends)
  expect(bevelled.below).toBeLessThan(0.03)
  expect(bevelled.left).toBeLessThan(scallop)
  expect(overPart(r, CHAMFER, width, Infinity, true).below).toBeLessThan(0.03)
  return sharp
}

const line = (depth: string): [string, object] => [
  'line',
  { paths: [{ segment: { start: ['0', '30'], end: ['100', '30'] } }], depth, on: 'stock.top' },
]
/** A pocket 1 mm deep over the middle 30 mm of the Line: `width` leaves a strip beside the groove, narrower than the bevel. */
const over = (width: string): [string, object] => [
  'pocket',
  { depth: '1', shape: rect([50, 30], '30', width, { cornerRadius: '3' }), on: 'stock.top' },
]
const side = (edgeSide: string): [string, object] => [
  'edgeBreak',
  { width: '0.8', targets: [{ edgeOf: 'line1', edgeSide }] },
]

// in the strip the part's bevel ends at the pocket's wall; the V-bit's cone does not fit before it
describe('a groove whose edge a pocket lowers to a narrow strip (DF1336, DF1342)', () => {
  it.each([
    ['through', '7', 'left'],
    ['through', '7', 'right'],
    ['5', '7', 'left'],
    ['5', '7.4', 'right'],
  ])('depth %s, pocket %s wide, %s side: bevelled up to its wall', async (depth, width, s) => {
    const r = await cut(CHAMFER, vbit('4'), build([line(depth), over(width), side(s)]))
    expect(r.errors).toEqual([])
    const made = breakOf(r)
    expect(made).toMatchObject({ bevel: 'runs' })
    expect(made).not.toHaveProperty('failed')
    // between the pocket's corners the strip is narrower than the bevel
    const strip = made.runs!.filter((x) => x.face === 'pocket1.floor')
    expect(strip).toHaveLength(1)
    expect(made.beside).toBeGreaterThan(24)
    expect(made.beside).toBeLessThan(lengthOf(strip) + 1e-6)
    const { warnings } = r.setup!.query('plan.warning.list', { planId: r.planId! }) as {
      warnings: PlanWarning[]
    }
    const room = Number(width) / 2 - 3
    expect(warnings.find((w) => w.rule === 'beside')?.params).toMatchObject({
      length: Math.round(made.beside! * 10) / 10,
      width: Math.floor((room - 0.015) * 20) / 20,
    })
    // the V-bit leaves the strip, but for its ends, and says so; it cuts nothing of the part
    expect(r.sharp).toBeGreaterThan(made.beside! - 1)
    expect(r.sharp).toBeLessThan(lengthOf(strip) + 3)
    expect(overPart(r, CHAMFER, 0.8).below).toBeLessThan(0.03)
  })

  it('the program: both ends bevelled, nothing in the pocket, no rapid in material', async () => {
    const features = [line('through'), over('7')]
    const text = async (more: Features) => {
      const p = await planOf([...features, ...more], { mill: false, tools: [mill('4')] })
      if (more.length > 0) await vbitOnly(p)
      return (await p.program()).text
    }
    const tools = { 'V-bit 4': chamferMill(4, 90, 0) }
    const [with_, without] = [await text([side('left')]), await text([])]
    const cuts = (t: string) => programCuts(t, tools)
    const size = { length: 100, width: 60 }
    const o = stockOracle([], cuts(with_), cuts(without), { size, cell: 0.1, tolerance: 0.03 })
    expect(o.rapidsInMaterial).toBe(0)
    // 0.8 mm wide over the 72.7 mm that are bevelled; in the pocket it would be 14 mm² more
    expect(o.gouge).toBeGreaterThan(71 * 0.65)
    expect(o.gouge).toBeLessThan(72.8 * 0.85)
    expect(o.left).toBeLessThan(0.5)
  }, 60_000)
})

const outline = (cornerRadius: string): [string, object] => [
  'profile',
  {
    side: 'outside',
    slotWidth: '6.3',
    shape: rect([50, 30], '80', '40', { cornerRadius }),
    on: 'stock.top',
  },
]
const rim = (cornerRadius: string): [string, object] => [
  'pocket',
  { depth: '12', shape: rect([50, 30], '50', '30', { cornerRadius }), on: 'stock.top' },
]
const chamfer = (edgeOf: string, more: object = {}): [string, object] => [
  'edgeBreak',
  { width: '0.8', targets: [{ edgeOf }], ...more },
]
const fillet = (edgeOf: string): [string, object] => [
  'edgeBreak',
  { form: 'fillet', radius: '1', targets: [{ edgeOf }] },
]

/** The front side of the outline and of the rim, and an arc of each: where no bevel can be made. */
const FRONT: Vec3 = [50, 10.3, -0.1]
const RIM: Vec3 = [50, 14.7, -0.1]
const noBevel =
  (at: Vec3): typeof loadManifold =>
  async () =>
    (await loadManifold()).map((k) => noBevelAt(k, at))
describe('the runs beside one whose bevel cannot be made', () => {
  it.each<[string, Features, number, object, Vec3]>([
    ['a sharp outline', [outline('0'), chamfer('profile1')], 0.8, vbit('4'), FRONT],
    ['a rounded outline', [outline('4'), chamfer('profile1')], 0.8, vbit('8'), FRONT],
    ['an arc of it', [outline('8'), chamfer('profile1')], 0.8, vbit('8'), [12.9, 12.9, -0.1]],
    ['a rounded rim', [rim('3'), chamfer('pocket1')], 0.8, vbit('4'), RIM],
    ['a sharp rim', [rim('0'), chamfer('pocket1')], 0.8, vbit('8'), RIM],
    ['its corner lift', [rim('0'), chamfer('pocket1', { cornerLift: true })], 0.8, vbit('8'), RIM],
    ['an arc of a rim', [rim('8'), chamfer('pocket1')], 0.8, vbit('8'), [27, 17, -0.1]],
    ['a fillet, outline', [outline('4'), fillet('profile1')], 1, roundingMill(6, 1, 2), FRONT],
    ['a fillet, rim', [rim('8'), fillet('pocket1')], 1, ball('6'), RIM],
  ])('%s: cut up to it, and not over it', async (_name, features, width, tool, at) => {
    const r = await cut(CHAMFER, tool, build(features), {}, undefined, true, '20', noBevel(at))
    // a fillet's scallop is measured straight up
    expect(agreed(r, width, 3, () => true, width === 1 ? 0.06 : 0.03)).toHaveLength(1)
    // a cone fades out before an edge that stays sharp beside it, as before a wall
    expect(r.sharp).toBeLessThan(4)
  })

  it('a wide bevel with its roughing: the program leaves the sharp side alone', async () => {
    const text = async (more: Features) => {
      const p = await planOf([outline('0'), ...more], {
        tools: [mill('12')],
        solids: noBevel([50, 14, -0.1]),
      })
      const { setups } = p.d.doc.plans[p.planId]!
      const program = await p.program()
      return {
        rough: setups.flatMap((x) => x.passes).filter((x) => x.type === 'rough').length,
        text: program.text,
        sharp: p.findings().find((w) => w.rule === 'unmade')?.params?.['sharp'],
      }
    }
    const [with_, without] = [await text([chamfer('profile1', { width: '7' })]), await text([])]
    expect(with_.sharp).toBe(80)
    expect(with_.rough).toBeGreaterThan(without.rough)
    const tools = { 'V-bit 12': chamferMill(12, 90, 0), 'Chamfer 12': chamferMill(12, 90, 0) }
    const cuts = (t: string) => programCuts(t, tools)
    const size = { length: 100, width: 60 }
    const o = stockOracle([], cuts(with_.text), cuts(without.text), {
      size,
      cell: 0.1,
      tolerance: 0.03,
    })
    expect(o.rapidsInMaterial).toBe(0)
    // 7 mm wide along the other three sides, mitred where two of them meet
    const bevelled = 7 * (80 + 40 + 40) - 2 * 7 * 7
    expect(o.gouge).toBeGreaterThan(bevelled * 0.95)
    expect(o.gouge).toBeLessThan(bevelled * 1.01)
  }, 60_000)
})
