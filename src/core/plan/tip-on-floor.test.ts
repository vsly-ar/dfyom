// @module-tag heavy
// DF1683: the plan says where a V-bit's or ball's point in the final program comes nearer than
// 0.05 mm to a finished floor that is not the cut's own, what to change, and nothing where the
// drawing asks for it. Spec: docs/modes/edge-chamfers.md#the-warning-point-on-a-finished-floor
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { Ok } from '../../shared/result'
import { createInProcessWorkers } from '../commands/jobs'
import { fakeClock, uiSource } from '../commands/testing'
import { createEvaluationScheduler } from '../design/evaluation'
import { loadManifold } from '../geometry/manifold'
import { createToolpathCache } from '../toolpath/cache'
import { ball, cut, m4, pocket, rect, round, vbit, type Run } from './chamfer-walls.fixture'
import type { PlanWarning } from './checks'
import { ball as ballOf, port, sloped } from './passes/slope.fixture'

const ui = uiSource()
type Build = (run: Run, p: string) => Promise<unknown>

/** What the plan of `build` says of points on floors once all its toolpaths are made. */
async function said(op: string, tool: object, build: Build, params: object = {}, evaluated = true) {
  const r = await cut(op, tool, build, params, undefined, evaluated)
  expect(r.errors).toEqual([])
  const { d, query } = r.setup!
  const { jobId } = expectOk(await d.dispatch('plan.toolpath.generate', { planId: r.planId! }, ui))
    .value as { jobId: string }
  expectOk(await d.job(jobId).unwrap().result)
  const { warnings } = query('plan.warning.list', { planId: r.planId! }) as {
    warnings: PlanWarning[]
  }
  // the program is complete: else nothing would be asked
  expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
  return warnings.filter((w) => w.code === 'plan.tipOnFloor')
}

const bevel = (edgeOf: string, width = '1', extra: object = {}) =>
  ['design.chamfer.add', { edgeOf, width, ...extra }] as const
/** A Ø5 pocket `depth` deep with a 1 mm bevel. */
const mouth =
  (depth: string): Build =>
  async (run, p) => {
    await pocket(run, p, round([50, 30], '5'), depth)
    const [name, args] = bevel('pocket1')
    await run(name, { partId: p, ...args })
  }
/** A Line along x at `y`. */
const line = (y: string, depth: string, on?: string) => ({
  ...(on === undefined ? {} : { on }),
  paths: [{ segment: { start: ['20', y], end: ['80', y] } }],
  depth,
})

describe('a pointed tip on a finished floor (DF1683)', () => {
  it('a plunge the user chose: named with its place, its gap and Contour', async () => {
    const [w, ...more] = await said('chamfer1', vbit('12'), mouth('3.5'), { entry: 'plunge' })
    expect(more).toEqual([])
    expect(w).toMatchObject({
      severity: 'warning',
      rule: 'contour',
      field: 'strategy.entry',
      params: { gap: 0, floor: 'pocket1', x: 50, y: 30, z: -3.5 },
    })
  })
  it('0.04 mm above it is said, 0.06 mm is not', async () => {
    const near = await said('chamfer1', vbit('12'), mouth('3.54'), { entry: 'plunge' })
    expect(near.map((w) => w.params['gap'])).toEqual([0.04])
    expect(await said('chamfer1', vbit('12'), mouth('3.56'), { entry: 'plunge' })).toEqual([])
  })
  it('contoured, as by itself: nothing', async () => {
    expect(await said('chamfer1', vbit('12'), mouth('3.5'))).toEqual([])
  })
  it('without the evaluated part nothing is known', async () => {
    expect(await said('chamfer1', vbit('12'), mouth('3.5'), { entry: 'plunge' }, false)).toEqual([])
  })

  it('a bevel up to a wall: the V-bit goes that deep, a smaller one does not', async () => {
    const build =
      (deep: string): Build =>
      async (run, p) => {
        await pocket(run, p, rect([50, 30], '70', '33', { cornerRadius: '4.5' }), '3')
        await pocket(run, p, rect([50, 30], '50', '30', { cornerRadius: '3' }), deep, {
          on: 'pocket1.floor',
        })
        await run('design.edgeBreak.add', {
          partId: p,
          width: '2.4',
          targets: [{ edgeOf: 'pocket2' }],
        })
      }
    const [w, ...more] = await said('edgeBreak1_edge1', vbit('6'), build('3.92'))
    expect(more).toEqual([])
    expect(w).toMatchObject({ rule: 'wall', params: { gap: 0, floor: 'pocket2' } })
    expect(await said('edgeBreak1_edge1', vbit('6'), build('4.2'))).toEqual([])
  })

  it('a ring moved off a recess wall (DF429)', async () => {
    const build =
      (depth: string): Build =>
      async (run, p) => {
        await run('design.hole.add', {
          partId: p,
          type: 'recessedCountersink',
          fastener: 'M4',
          center: ['50', '30'],
          bottom: 'flat',
          depth,
        })
      }
    const [w, ...more] = await said('hole1_countersink', vbit('8'), build('5.5'))
    expect(more).toEqual([])
    expect(w).toMatchObject({ rule: 'wall', field: 'tool' })
  })

  it('a slope finish with a ball that needs the floor’s height', async () => {
    const plan = async (floor: string) => {
      const workers = createInProcessWorkers({ region2d: () => Ok(port), solids: loadManifold })
      const evaluations = createEvaluationScheduler({
        workers,
        clock: fakeClock(0),
        region2d: port,
      })
      const x = await sloped(
        [
          { center: ['40', '34'], length: '64', width: '20', depth: floor },
          { center: ['40', '20'], length: '40', width: '8', depth: '0', angle: '45°' },
        ],
        [ballOf('3')],
        undefined,
        { region2d: port, toolpaths: createToolpathCache(), workers, evaluations },
      )
      evaluations.attach(x.s.d)
      await x.update(x.ops()[1]!.id, { passes: [{ type: 'slope', feeds: x.feeds }] })
      expectOk(await evaluations.evaluatePlan!(x.planId, new AbortController().signal))
      const started = await x.s.d.dispatch('plan.toolpath.generate', { planId: x.planId }, ui)
      expectOk(
        await x.s.d.job((expectOk(started).value as { jobId: string }).jobId).unwrap().result,
      )
      return x.warnings().filter((w) => w.code === 'plan.tipOnFloor')
    }
    const [w, ...more] = await plan('8.45')
    expect(more).toEqual([])
    expect(w).toMatchObject({ rule: 'slope', params: { floor: 'pocket1' } })
    expect(await plan('9')).toEqual([])
  })

  it('a V-bit Line across a pocket as deep as itself', async () => {
    const build =
      (depth: string): Build =>
      async (run, p) => {
        await pocket(run, p, rect([50, 30], '20', '20'), '1')
        await run('design.line.add', { partId: p, ...line('30', depth) })
      }
    const [w] = await said('line1', vbit('6'), build('1'))
    expect(w).toMatchObject({ rule: 'depth', params: { gap: 0, floor: 'pocket1' } })
    expect(await said('line1', vbit('6'), build('0.9'))).toEqual([])
  })

  describe('what the drawing asks for is no finding', () => {
    it.each<[string, string, object, Build]>([
      [
        'a bevel down to the floor (DF183)',
        'chamfer1',
        vbit('6'),
        async (run, p) => {
          await pocket(run, p, rect([50, 30], '40', '24', { cornerRadius: '3' }), '1')
          const [name, args] = bevel('pocket1')
          await run(name, { partId: p, ...args })
        },
      ],
      [
        'a wide bevel in levels, each point on the bevel below (DF950)',
        'chamfer1',
        vbit('4'),
        async (run, p) => {
          await pocket(run, p, rect([50, 30], '40', '24', { cornerRadius: '3' }), '6')
          const [name, args] = bevel('pocket1', '3')
          await run(name, { partId: p, ...args })
        },
      ],
      [
        'a through cut',
        'chamfer1',
        vbit('6'),
        async (run, p) => {
          await pocket(run, p, rect([50, 30], '40', '24', { cornerRadius: '3' }), '5', {
            through: true,
          })
          const [name, args] = bevel('pocket1')
          await run(name, { partId: p, ...args })
        },
      ],
      [
        'an engraving in the raw top',
        'line1',
        vbit('6'),
        (run, p) => run('design.line.add', { partId: p, ...line('30', '0.04') }),
      ],
      [
        'an engraving in a faced top, a shallow one too',
        'line1',
        vbit('6'),
        async (run, p) => {
          await run('design.facing.add', { partId: p, depth: '1' })
          await run('design.line.add', { partId: p, ...line('30', '0.04', 'facing1.floor') })
        },
      ],
      [
        'a Line that starts at the face and falls',
        'line1',
        ball('3'),
        async (run, p) => {
          await run('design.facing.add', { partId: p, depth: '1' })
          await run('design.line.add', {
            partId: p,
            ...line('30', '1', 'facing1.floor'),
            depth: { start: '0.01', end: '1' },
          })
        },
      ],
      [
        'an M4 countersink with room below it',
        'hole1_countersink',
        vbit('12'),
        (run, p) => m4(run, p, 'stock.top'),
      ],
    ])('%s', async (_name, op, tool, build) => {
      expect(await said(op, tool, build)).toEqual([])
    })
  })
})
