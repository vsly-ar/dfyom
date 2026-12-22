// @module-tag heavy
// RE8: a bevel on a sloped face. The surface the V-bit leaves is measured against the evaluated part,
// point by point beside the edge: at most 0.02 mm below it from 5° to 40°, with a tip offset, in
// levels and after a roughing. What is left on the bevel lies in corners the tool is too wide for.
// Spec: docs/modes/edge-chamfers.md#a-bevel-on-a-slope
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { loadPlan } from './plan'
import { addRoughPass } from './plan.fixture'
import { cut, overPart, pocket, rect, vbit, type Run } from './chamfer-walls.fixture'

const EDGE = 'edgeBreak1_edge1'

/** A face that falls away from the front edge. */
const face = async (run: Run, partId: string, deg: number) => {
  await run('design.plane.set', { partId, hinge: 'vMin', angle: `${deg}°` })
  await run('design.facing.add', { partId, depth: '0.5', slope: 'plane1' })
}
const bevel = (run: Run, partId: string, width: number, target: object) =>
  run('design.edgeBreak.add', { partId, width: String(width), targets: [target] })

/** A 30 × 20 pocket in it, its rim bevelled. */
const rim =
  (deg: number, width: number, target: object = {}) =>
  async (run: Run, partId: string) => {
    await face(run, partId, deg)
    const shape = rect([50, 25], '30', '20', { cornerRadius: '3' })
    await pocket(run, partId, shape, '45', { on: 'stock.top' })
    await bevel(run, partId, width, { edgeOf: 'pocket1', ...target })
  }
/** A 40 × 24 part cut out of it, its outline bevelled. */
const outline = (deg: number, width: number, r: number) => async (run: Run, partId: string) => {
  await face(run, partId, deg)
  const shape = rect([50, 25], '40', '24', { cornerRadius: String(r) })
  await run('design.profile.add', { partId, side: 'outside', slotWidth: '6.3', shape })
  await bevel(run, partId, width, { edgeOf: 'profile1' })
}

const TOO_DEEP = 0.02

async function measured(
  build: (run: Run, partId: string) => Promise<unknown>,
  width: number,
  params: object = {},
  tool = vbit('6'),
) {
  const r = await cut(EDGE, tool, build, params, undefined, true, '50')
  expect(r.toolpath).toBeDefined()
  return { ...r, ...overPart(r, EDGE, width, 0.5) }
}

describe('a bevel on a slope (RE8)', () => {
  it.each([5, 10, 20, 30, 40])(
    'a rim at %i°: 0.5 and 2 mm, nothing too deep',
    async (deg) => {
      for (const width of [0.5, 2]) {
        const m = await measured(rim(deg, width), width)
        expect(m.below, `${width} mm`).toBeLessThan(TOO_DEEP)
        expect(m.sharp, `${width} mm`).toBeLessThan(1)
        // up to 25° the whole bevel; steeper, the cone does not fit the rounded low corners
        if (deg <= 25) expect(m.left, `${width} mm`).toBeLessThan(0.03)
      }
    },
    120_000,
  )

  it.each([
    { deg: 20, width: 2, params: { tipOffset: '0' }, tool: vbit('6') },
    { deg: 20, width: 2, params: { tipOffset: '1' }, tool: vbit('12') },
    { deg: 30, width: 0.5, params: { tipOffset: '1' }, tool: vbit('6') },
    { deg: 30, width: 1, params: {}, tool: vbit('6', { tipDiameter: '0.4' }) },
    { deg: 25, width: 2, params: { tipOffset: '1' }, tool: vbit('6', { tipDiameter: '0.4' }) },
  ])('$deg°, $width mm, $params', async ({ deg, width, params, tool }) => {
    const m = await measured(rim(deg, width), width, params, tool)
    expect(m.below).toBeLessThan(TOO_DEEP)
  })

  it.each([
    { deg: 10, width: 2, r: 3 },
    { deg: 25, width: 1, r: 3 },
    { deg: 30, width: 2, r: 3 },
    { deg: 40, width: 0.5, r: 3 },
    { deg: 20, width: 1, r: 0 },
    { deg: 30, width: 0.5, r: 0 },
  ])('an outline at $deg°, $width mm, corners R$r', async ({ deg, width, r }) => {
    const m = await measured(outline(deg, width, r), width)
    expect(m.below).toBeLessThan(TOO_DEEP)
  })

  it.each([0, 2, 4])('side %i alone, at 20°', async (side) => {
    const m = await measured(rim(20, 1, { sides: [side], sideCount: 8 }), 1)
    expect(m.below).toBeLessThan(TOO_DEEP)
  })

  it.each([10, 30])('its roughing with a flat end mill stays off the bevel at %i°', async (deg) => {
    let op = ''
    const build = async (run: Run, p: string) => {
      const values = {
        name: 'Flat 12',
        type: 'flatEndMill',
        diameter: '12',
        fluteLength: '20',
        overallLength: '100',
        fluteCount: '2',
        toolMaterial: 'carbide',
      }
      await run('library.tool.add', { values })
      await rim(deg, 6)(run, p)
    }
    const made = await cut(
      EDGE,
      vbit('16'),
      build,
      {},
      async (s, planId) => {
        const ops = s.plan(planId).setups.flatMap((x) => x.operations)
        op = ops.find((o) => o.designOperationIds.includes(EDGE))!.id
        await addRoughPass(s, planId, [op])
      },
      true,
      '50',
    )
    const { setup: s, planId } = made
    const planOperationId = `${op}_rough`
    const job = expectOk(
      await s!.d.dispatch(
        'plan.toolpath.generate',
        { planId, planOperationIds: [planOperationId] },
        uiSource(),
      ),
    ).value as { jobId: string }
    expectOk(await s!.d.job(job.jobId).unwrap().result)
    const { toolpath } = s!.query('plan.toolpath.get', { planId, planOperationId }) as {
      toolpath: Toolpath
    }
    const pass = s!
      .plan(planId!)
      .setups.flatMap((x) => x.passes)
      .find((x) => x.type === 'rough')!
    const tools = expectOk(loadPlan(s!.d.doc, planId!, 'test')).tools
    const mill = toolpathTool(tools.get(pass.tool!)!, pass.tool!)
    const rough = { ...made, toolpath, mill } as typeof made
    expect(overPart(rough, EDGE, 6).below).toBeLessThan(TOO_DEEP)
    // the V-bit after it takes the rest
    expect(overPart(made, EDGE, 6).below).toBeLessThan(TOO_DEEP)
  })

  it('levels that would meet a wall beside the edge give way to one ring', async () => {
    const build = async (run: Run, p: string) => {
      await run('design.plane.set', { partId: p, hinge: 'uMin', angle: '20°' })
      const wedge = rect([8, 30], '16.2', '70', { cornerRadius: '3' })
      await run('design.pocket.add', { partId: p, depth: '0', slope: 'plane1', shape: wedge })
      await run('design.pocket.add', {
        partId: p,
        depth: '17',
        shape: rect([8, 30], '10', '20', { cornerRadius: '3' }),
      })
      const targets = [{ edgeOf: 'pocket2' }]
      await run('design.edgeBreak.add', { partId: p, width: '2', targets })
    }
    const r = await cut(EDGE, vbit('6'), build)
    expect(r.toolpath?.sharp).toBeUndefined()
    expect(r.toolpath?.passes.length).toBeGreaterThan(0)
  })

  it('is not cut before the part is evaluated: only that shows how far to keep off', async () => {
    const r = await cut(EDGE, vbit('6'), rim(20, 0.5), {}, undefined, false, '50')
    expect(r.toolpath).toBeUndefined()
  })

  it.each([
    { deg: 15, width: 2 },
    { deg: 25, width: 2 },
    { deg: 40, width: 1 },
  ])('the export’s material check is clean at $deg°, $width mm', async ({ deg, width }) => {
    const build = async (run: Run, p: string) => {
      const mill = { overallLength: '100', fluteLength: '60', fluteCount: '2' }
      for (const type of ['flatEndMill', 'ballEndMill'])
        await run('library.tool.add', {
          values: { ...mill, name: type, type, diameter: '6', toolMaterial: 'carbide' },
        })
      await rim(deg, width)(run, p)
    }
    const r = await cut(EDGE, vbit('6'), build, {}, undefined, true, '50')
    const { d, query } = r.setup!
    const generated = await d.dispatch('plan.toolpath.generate', { planId: r.planId }, uiSource())
    const { jobId } = expectOk(generated).value as { jobId: string }
    expectOk(await d.job(jobId).unwrap().result)
    const { warnings } = query('plan.warning.list', { planId: r.planId }) as {
      warnings: { rule?: string; planOperationId?: string }[]
    }
    const own = warnings.filter((w) => w.planOperationId === r.planOperationId)
    expect(own.filter((w) => /IntoMaterial/.test(w.rule ?? ''))).toEqual([])
  })
})
