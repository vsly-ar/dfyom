/**
 * Chamfers that a run cut, marked, and widened since (DF1167, DF1314): the plan before and after,
 * and a plan of the widened design from the raw stock.
 */
import { expectOk } from '../../shared/testing/result'
import { chamfer, pocket, rect } from '../design/edge-break.fixture'
import type { CutMarkDTO } from '../design/part.dto'
import { deg, len, num } from '../library/library.fixture'
import type { Toolpath } from '../toolpath/model'
import { chamferMill as cone } from '../toolpath/testing/fixtures'
import { planOf, ui, type Features } from './left-out.fixture'

export type Plan = Awaited<ReturnType<typeof planOf>>
export const mill = (d: string, flutes = '8') => ({
  name: `V-bit ${d}`,
  type: 'chamferMill',
  diameter: len(d),
  angle: deg('90'),
  fluteLength: len(flutes),
  overallLength: len('40'),
  fluteCount: num('2'),
  toolMaterial: 'carbide',
  presets: [],
})
/** The rim's front side is 3 mm lower. */
export const side = pocket(20, rect(50, 22, 60, 10, 3), { on: 'stock.side[0]' })
/** A pocket in a face that slopes. */
export const tilted: Features = [
  ['plane.set', { hinge: 'vMin', angle: '10°' }],
  ['facing', { depth: '0.5', slope: 'plane1' }],
  pocket(12, rect(50, 25, 40, 20, 3), { on: 'stock.top' }),
]
export const CONES = Object.fromEntries([2, 4, 12].map((d) => [`V-bit ${d}`, cone(d, 90, 0)]))

export const run = async (p: Plan, name: string, args: object) =>
  expectOk(await p.d.dispatch(name, args, ui)).value
export const vbitOnly = async (p: Plan) => {
  const rough = p.d.doc.plans[p.planId]!.setups.flatMap((s) => s.passes).some(
    (x) => x.type === 'rough' && JSON.stringify(x).includes(p.op().id),
  )
  if (rough)
    await p.run('plan.operation.update', {
      planOperationId: p.op().id,
      passes: [{ type: 'rough', remove: true }],
    })
}
export const plan = async (
  features: Features,
  tool: string,
  rough = false,
  evaluated = true,
  flutes?: string,
) => {
  const p = await planOf(features, { mill: false, tools: [mill(tool, flutes)], evaluated })
  if (!rough) await vbitOnly(p)
  return p
}
/** `V-bit <d>` for the chamfer. */
const change = async (p: Plan, d: string) => {
  const { id } = (await run(p, 'library.tool.add', {
    values: {
      name: `V-bit ${d}`,
      type: 'chamferMill',
      diameter: d,
      angle: '90',
      fluteLength: '8',
      overallLength: '40',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })) as { id: string }
  await p.run('plan.tool.assign', { planOperationId: p.op().id, toolLibraryItemId: id })
  await vbitOnly(p)
}
export const markOf = (p: Plan): CutMarkDTO =>
  p.d.doc.parts[p.partId]!.alreadyCutMarks!['edgeBreak1']!
export const toolpathOf = async (p: Plan): Promise<Toolpath> => {
  await p.generate()
  return (p.query('plan.toolpath.get', { planOperationId: p.op().id }) as { toolpath: Toolpath })
    .toolpath
}
export const moves = (tp: Toolpath) => tp.passes.flatMap((x) => x.moves)

/** `base` with a chamfer `from` wide run by a V-bit `tool`, marked, and widened to `to`. */
export async function widened(
  base: Features,
  [of, more]: readonly [string, object],
  [from, to]: readonly [string, string],
  tool: string,
  {
    next = tool,
    known = true,
    rough = false,
    evaluated = true,
    flutes,
  }: {
    next?: string
    known?: boolean
    rough?: boolean
    evaluated?: boolean
    flutes?: string
  } = {},
) {
  const p = await plan([...base, chamfer(of, more, from)], tool, rough, evaluated, flutes)
  const before = known ? (await p.program(true)).text : ''
  await run(p, 'design.part.update', {
    partId: p.partId,
    alreadyCut: ['edgeBreak1'],
    cutByRun: p.planId,
  })
  await run(p, 'design.edgeBreak.update', {
    partId: p.partId,
    featureId: 'edgeBreak1',
    width: to,
  })
  await run(p, 'project.apply', {})
  if (next !== tool) await change(p, next)
  if (!rough) await vbitOnly(p)
  const full = await plan([...base, chamfer(of, more, to)], tool, rough, evaluated, flutes)
  if (next !== tool) await change(full, next)
  return { p, before, full }
}
