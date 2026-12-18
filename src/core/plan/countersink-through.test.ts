// @module-tag heavy
// A countersink in a through hole keeps its tip in the board (hardening DF678): a plunge deeper than
// the material left below the chamfer's face plus the default breakthrough is contoured instead,
// refused when it was chosen, and the tool is unfit when neither entry stays within the limit.
// Checked on the generated toolpath and the exported program.
// Spec: docs/modes/plan-v0.4.md#depth-limit-in-a-through-hole-df678
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { planSetup } from './plan.fixture'
import { tiltedPlan } from './tilted.fixture'

const ui = uiSource()
const FEEDS = { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } }
const CS = 'hole1_countersink'

const vbit = (diameter: string, tipDiameter = '0') => ({
  values: {
    name: `V-bit ${diameter} tip ${tipDiameter}`,
    type: 'chamferMill',
    diameter,
    tipDiameter,
    angle: '90',
    fluteLength: '10',
    overallLength: '100',
    fluteCount: '2',
  },
})

/** The lowest programmed Z of a toolpath (its own frame, the stock top at 0). */
const lowest = (tp: Toolpath) =>
  Math.min(...tp.passes.flatMap((p) => p.moves.flatMap((m) => ('to' in m ? [m.to[2]] : []))))

/** A board of `thickness` with one M5 through hole (Ø5.5, 90° countersink Ø11.6) and a V-bit. */
async function board(
  thickness: string,
  opts: {
    readonly hole?: object
    readonly tip?: string
    readonly diameter?: string
    readonly bottomFacing?: string
  } = {},
) {
  const written: string[] = []
  const s = await planSetup({
    part: false,
    stock: testStock(thickness),
    services: {
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(nodeRegion2d()) }),
      exportFiles: {
        write: (target, text) => {
          written.push(text)
          return Promise.resolve(Ok({ filePath: target }))
        },
      },
    },
  })
  const add = async (v: object) => ((await s.run('library.tool.add', v)) as { id: string }).id
  const mill = await add(vbit(opts.diameter ?? '12', opts.tip))
  await s.run('design.hole.add', {
    partId: s.partId,
    type: 'countersink',
    fastener: 'M5',
    center: ['50', '30'],
    ...opts.hole,
  })
  if (opts.bottomFacing !== undefined)
    await s.run('design.facing.add', {
      partId: s.partId,
      on: 'stock.bottom',
      depth: opts.bottomFacing,
    })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const setup = s
    .plan(planId)
    .setups.find((x) => x.operations.some((o) => o.designOperationIds.includes(CS)))!
  const op = setup.operations.find((o) => o.designOperationIds.includes(CS))!.id
  const assign = (id: string) =>
    s.run('plan.tool.assign', { planId, planOperationId: op, toolLibraryItemId: id })
  const update = (entry?: string) =>
    s.d.dispatch(
      'plan.operation.update',
      {
        planId,
        planOperationId: op,
        passes: [{ ...(entry === undefined ? {} : { params: { entry } }), feeds: FEEDS }],
      },
      ui,
    )
  await assign(mill)
  expectOk(await update())
  const rules = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
      .filter((w) => w.planOperationId === op && w.severity === 'error')
      .map((w) => w.rule)
  const strategy = () =>
    (
      s.query('plan.operation.list', { planId }) as {
        operations: { id: string; strategy: { entry: string } }[]
      }
    ).operations.find((o) => o.id === op)!.strategy
  /** The chamfer's lowest Z in its toolpath and the exported program of its setup. */
  const cut = async () => {
    const { jobId } = (await s.run('plan.toolpath.generate', {
      planId,
      planOperationIds: [op],
    })) as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
    const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId: op }) as {
      toolpath: Toolpath
    }
    return { entry: strategy().entry, z: Math.round(lowest(toolpath) * 1e6) / 1e6 }
  }
  const program = async () => {
    const r = await s.d.dispatch(
      'plan.export',
      { planId, setupId: setup.id, target: '/out/x.nc' },
      ui,
    )
    return { ok: r.isOk(), text: written.join('\n') }
  }
  return { s, add, assign, update, rules, strategy, cut, program }
}

describe('a countersink in a through hole stays in the board (DF678)', () => {
  it('plain: plunged while within the limit, contoured in a thinner board', async () => {
    // plunged 5.8 deep, contoured 3.05 with its point 0.5 lower (DF886); the limit is the thickness
    // + 0.5
    const thick = await board('6')
    expect(thick.rules()).toEqual([])
    expect(await thick.cut()).toEqual({ entry: 'plunge', z: -5.8 })
    const thin = await board('5')
    expect(thin.rules()).toEqual([])
    expect(await thin.cut()).toEqual({ entry: 'contour', z: -3.55 })
  }, 120_000)

  it('recessed: plunged, contoured off the wall, or refused', async () => {
    // recess 2 deep; plunged 2 + 5.8, the moved ring 2 + 5.5
    const hole = { type: 'recessedCountersink' }
    const thick = await board('7.5', { hole })
    expect(await thick.cut()).toEqual({ entry: 'plunge', z: -7.8 })
    const middle = await board('7', { hole })
    expect(middle.rules()).toEqual([])
    expect(await middle.cut()).toEqual({ entry: 'contour', z: -7.5 })
    const thin = await board('6', { hole })
    expect(thin.rules()).toContain('recess')
    expect(await thin.program()).toEqual({ ok: false, text: '' })
  }, 120_000)

  it('the program of a thin board never goes to the plunge depth', async () => {
    const t = await board('5')
    const { ok, text } = await t.program()
    expect(ok).toBe(true)
    expect(text).toContain('Z-3.55')
    expect(text).not.toContain('Z-5.8')
  }, 120_000)

  it('from the opposite face, and with that face faced', async () => {
    const bottom = await board('5', { hole: { on: 'stock.bottom' } })
    expect(await bottom.cut()).toEqual({ entry: 'contour', z: -3.55 })
    const faced = await board('5.5', { bottomFacing: '0.5' })
    expect(await faced.cut()).toEqual({ entry: 'contour', z: -3.55 })
  }, 120_000)

  it('an explicit plunge beyond the limit is refused, never changed', async () => {
    const t = await board('5')
    const r = await t.update('plunge')
    expect(r.unwrapErr().issues.map((i) => i.rule)).toEqual(['plungeThrough'])
    expect(r.unwrapErr().issues[0]!.message).toMatch(/contour.*smaller V-bit/)
    // stored while a tip of Ø2 kept it within (4.8), then a pointed V-bit is assigned
    const tipped = await board('5', { tip: '2' })
    expectOk(await tipped.update('plunge'))
    expect(await tipped.cut()).toEqual({ entry: 'plunge', z: -4.8 })
    await tipped.assign(await tipped.add(vbit('12')))
    expect(tipped.strategy().entry).toBe('plunge')
    expect(tipped.rules()).toEqual(['plungeThrough'])
    expect((await tipped.program()).ok).toBe(false)
  }, 120_000)

  it('a countersink deeper than the board: no entry fits (the unmoved ring too)', async () => {
    // the cone itself is 3.05 deep: the limit is 3 in a 2.5 mm board, 3.1 in a 2.6 mm one
    const t = await board('2.5')
    expect(t.rules()).toContain('through')
    expect((await t.program()).ok).toBe(false)
    expect((await board('2.6')).rules()).not.toContain('through')
  }, 120_000)

  it('a blind hole is unchanged', async () => {
    const t = await board('8', { hole: { bottom: 'flat', depth: '6' } })
    expect(await t.cut()).toEqual({ entry: 'plunge', z: -5.8 })
    const shallow = await board('8', { hole: { bottom: 'flat', depth: '5' } })
    expect(await shallow.cut()).toEqual({ entry: 'contour', z: -3.55 })
  }, 120_000)

  it('on a tilted plane: the least material under the hole decides', async () => {
    // about 18.3 mm under the hole along the tool axis: the limit passes 5.8 as the recess deepens
    const entryAt = async (recessDepth: string) => {
      let mill = ''
      const t = await tiltedPlan({
        extra: async (run, partId) => {
          mill = ((await run('library.tool.add', vbit('12'))) as { id: string }).id
          await run('design.hole.add', {
            partId,
            type: 'recessedCountersink',
            fastener: 'M5',
            on: 'plane1',
            center: ['78', '45'],
            cbDepth: recessDepth,
          })
        },
      })
      const op = t.d.doc.plans[t.planId]!.setups.flatMap((x) => x.operations).find((o) =>
        o.designOperationIds.includes(CS),
      )!
      await t.run('plan.tool.assign', {
        planId: t.planId,
        planOperationId: op.id,
        toolLibraryItemId: mill,
      })
      const view = expectOk(t.d.query('plan.operation.list', { planId: t.planId }, ui)).value as {
        operations: { id: string; strategy: { entry: string; cutDepth: number } }[]
      }
      const { entry, cutDepth } = view.operations.find((o) => o.id === op.id)!.strategy
      return { entry, cutDepth: Math.round(cutDepth * 1e6) / 1e6 }
    }
    expect(await entryAt('12.5')).toEqual({ entry: 'plunge', cutDepth: 5.8 })
    expect(await entryAt('13.2')).toEqual({ entry: 'contour', cutDepth: 5.5 })
  }, 120_000)
})
