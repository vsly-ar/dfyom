// Corner reliefs in the design: the checks, the cutter they take, the args and the records
// (docs/modes/corner-reliefs.md). What the programs cut: plan/corner-reliefs*.test.ts.
import { beforeEach, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { Ok } from '../../shared/result'
import { evaluatePart } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import { signedVolume } from '../geometry/testing/mesh-oracles'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning } from '../geometry/model'
import { toGeometryInput } from './geometry-input'
import { loadPart } from './load'
import { ranMachine } from '../run/last-run.fixture'
import { planSetup, type PlanSetup } from '../plan/plan.fixture'

const region2d = nodeRegion2d()
const kernel = expectOk(await loadManifold())
let s: PlanSetup
let last: ReturnType<typeof ranMachine>
beforeEach(async () => {
  last = ranMachine()
  s = await planSetup({
    part: false,
    services: {
      machine: last.machine,
      region2d,
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    },
    stock: {
      name: 'Sheet',
      shape: 'block',
      length: '80 mm',
      width: '60 mm',
      thickness: '10 mm',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
})

const rect = (center: [number, number], length: number, width: number, cornerRadius = 0) => ({
  kind: 'rectangle',
  center: center.map((v) => `${v} mm`),
  length: `${length} mm`,
  width: `${width} mm`,
  cornerRadius: `${cornerRadius} mm`,
})
const add = async (kind: 'pocket' | 'profile', args: object) =>
  (
    (await s.run(`design.${kind}.add`, {
      partId: s.partId,
      ...(kind === 'pocket' ? { depth: '4 mm' } : {}),
      ...args,
    })) as { operationId: string }
  ).operationId
const flat = () => ({ kind: 'specific', toolLibraryItemId: s.tools.flat6 })
const reliefFindings = (): DfmWarning[] =>
  (
    s.query('design.warning.list', { partId: s.partId }) as { warnings: DfmWarning[] }
  ).warnings.filter((w) => w.code.startsWith('dfm.relief'))
const codes = () => reliefFindings().map((w) => w.code)
const geometry = (id: string) => {
  const l = expectOk(loadPart(s.d.doc, s.partId, 'test'))
  const g = expectOk(toGeometryInput(l.part, l.stock, region2d, l.snapshots)).operations.find(
    (o) => o.id === id,
  )
  if (g?.kind !== 'pocket' && g?.kind !== 'profile') throw new Error('no outline')
  return g
}

describe('checks', () => {
  it('clear of everything: nothing to say', async () => {
    await add('pocket', { shape: rect([40, 30], 30, 20), reliefs: {}, tool: flat() })
    expect(codes()).toEqual([])
  })

  it('no corner that takes one: an info, also without a tool', async () => {
    await add('pocket', { shape: rect([40, 30], 30, 20, 4), reliefs: {}, tool: flat() })
    expect(reliefFindings()).toMatchObject([{ code: 'dfm.reliefUnneeded', severity: 'info' }])
  })

  it('without a tool: reported, and the outline stays as it is', async () => {
    const id = await add('pocket', { shape: rect([40, 30], 30, 20), reliefs: {} })
    expect(codes()).toEqual(['dfm.reliefNoTool'])
    expect(geometry(id).relief!.corners).toEqual([])
    await s.run('project.apply', {})
    expect(codes()).toEqual([])
    expect(geometry(id).relief!.corners).toHaveLength(4)
  })

  it('a corner left out warns and keeps its radius; it does not keep a tool away', async () => {
    const sharp = () =>
      (
        s.query('design.warning.list', { partId: s.partId }) as { warnings: DfmWarning[] }
      ).warnings.filter((w) => w.code === 'dfm.cornerSharp' || w.code === 'dfm.toolUnfit')
    const id = await add('pocket', { shape: rect([40, 30], 30, 20), reliefs: {} })
    expect(sharp()).toEqual([])
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: id,
      reliefs: { corners: [0, 1, 3] },
    })
    expect(sharp().map((w) => w.code)).toEqual(['dfm.cornerSharp'])
    await s.run('project.apply', {})
    expect(geometry(id).relief!.corners.map((c) => c.index)).toEqual([0, 1, 3])
    expect(sharp()).toMatchObject([{ code: 'dfm.cornerSharp', params: { at: [55, 40] } }])
  })

  it('the stock edge and another pocket nearer than the tool radius, by hand', async () => {
    // a dogbone reaches (1 − 1/√2) r = 0.893 mm past the walls: the front wall left is 2 − 0.893
    const id = await add('pocket', { shape: rect([40, 12], 30, 20), reliefs: {}, tool: flat() })
    const [front] = reliefFindings()
    expect(front).toMatchObject({ code: 'dfm.reliefBreaks', params: { to: 'stock' } })
    expect(Number(front!.params!['wall'])).toBeCloseTo(2 - 3.05 * (1 - Math.SQRT1_2), 1)
    // away from the edge, 3 mm from another pocket
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: id,
      shape: rect([40, 20], 30, 20),
    })
    expect(codes()).toEqual([])
    await add('pocket', { shape: rect([40, 43], 60, 20, 3), tool: flat() })
    const [other] = reliefFindings()
    expect(other).toMatchObject({ code: 'dfm.reliefBreaks', params: { to: 'pocket2' } })
    expect(Number(other!.params!['wall'])).toBeCloseTo(3 - 3.05 * (1 - Math.SQRT1_2), 1)
  })

  it('a hole beside a T-bone: the wall left, and none where they meet', async () => {
    const id = await add('pocket', {
      shape: rect([40, 30], 30, 20),
      reliefs: { kind: 'tbone' },
      tool: flat(),
    })
    const hole = (v: string) =>
      s.run('design.drilling.add', {
        partId: s.partId,
        center: ['28.05 mm', v],
        diameter: '6 mm',
        bottom: 'through',
      })
    expect(codes()).toEqual([])
    // the notch ends at y = 20 − 3.05, the hole at 12 + 3
    await hole('12 mm')
    expect(Number(reliefFindings()[0]!.params!['wall'])).toBeCloseTo(1.95, 2)
    await hole('14 mm')
    expect(reliefFindings()).toMatchObject([
      { code: 'dfm.reliefBreaks', params: { wall: 0, to: 'drill2' } },
    ])
    // along the other wall the notch is nowhere near
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: id,
      reliefs: { cornerWalls: [{ corner: 0, wall: 'a' }] },
    })
    expect(codes()).toEqual([])
  })
})

describe('tabs', () => {
  const volume = () => {
    const l = expectOk(loadPart(s.d.doc, s.partId, 'test'))
    const input = expectOk(toGeometryInput(l.part, l.stock, region2d, l.snapshots))
    const part = expectOk(kernel.withSolids((k) => evaluatePart(input, k, undefined, region2d)))
    return signedVolume({ positions: Float64Array.from(part.positions), triangles: part.indices })
  }
  /** What tabs at `at` add to the part, with and without reliefs. */
  const tabVolume = async (id: string, at: number, reliefs: object | null) => {
    const set = (tabs: object) =>
      s.run('design.profile.update', { partId: s.partId, operationId: id, reliefs, tabs })
    await set({ positions: [] })
    const none = volume()
    await set({ positions: [`${at} mm`] })
    return volume() - none
  }

  it.each([
    ['dogbone', 'longer'],
    ['tbone', 'longer'],
    ['tbone', 'shorter'],
  ])(
    'slid past a relieved corner, %s %s: never less than without reliefs',
    async (kind, tboneWall) => {
      const { shapeId } = (await s.run('design.shape.add', {
        partId: s.partId,
        name: 'L',
        items: [
          {
            kind: 'path',
            start: ['0 mm', '0 mm'],
            closed: true,
            segments: [
              [20, 0],
              [20, 16],
              [10, 16],
              [10, 36],
              [0, 36],
            ].map((to) => ({ kind: 'line', to: to.map((v) => `${v} mm`) })),
          },
        ],
      })) as { shapeId: string }
      const id = await add('profile', {
        shape: { kind: 'named', shapeId, center: ['46 mm', '30 mm'] },
        side: 'outside',
        slotWidth: '6.5 mm',
        tool: flat(),
        tabs: { positions: [], width: '6 mm', thickness: '2 mm' },
      })
      // the corner is 46 mm along
      for (const at of [40, 41, 42, 43, 44.5, 46, 47.5, 49, 50, 51, 52]) {
        const bare = await tabVolume(id, at, null)
        const relieved = await tabVolume(id, at, {
          kind,
          ...(kind === 'tbone' ? { tboneWall } : {}),
        })
        expect(relieved, `at ${at}`).toBeGreaterThan(bare - 0.05)
      }
    },
  )

  it('a pocket 2 mm inside a wall with a tab: the same findings with a relief elsewhere', async () => {
    const { shapeId } = (await s.run('design.shape.add', {
      partId: s.partId,
      name: 'Big L',
      items: [
        {
          kind: 'path',
          start: ['0 mm', '0 mm'],
          closed: true,
          segments: [
            [50, 0],
            [50, 20],
            [25, 20],
            [25, 40],
            [0, 40],
          ].map((to) => ({ kind: 'line', to: to.map((v) => `${v} mm`) })),
        },
      ],
    })) as { shapeId: string }
    // x 15 … 65, y 10 … 50; the concave corner at (40, 30), the tab at (30, 10) on the front wall
    const id = await add('profile', {
      shape: { kind: 'named', shapeId, center: ['40 mm', '30 mm'] },
      side: 'outside',
      slotWidth: '6.5 mm',
      tool: flat(),
      tabs: { positions: ['15 mm'], width: '6 mm', thickness: '2 mm' },
    })
    // deeper than the tab's top, 2 mm from the front wall
    const pocket = await add('pocket', {
      shape: rect([30, 16], 12, 8),
      depth: '9 mm',
      tool: flat(),
    })
    const found = () => {
      const l = expectOk(loadPart(s.d.doc, s.partId, 'test'))
      const input = expectOk(toGeometryInput(l.part, l.stock, region2d, l.snapshots))
      const part = expectOk(kernel.withSolids((k) => evaluatePart(input, k, undefined, region2d)))
      return part.warnings
    }
    const both = async () => {
      const out = []
      for (const reliefs of [null, {}, { kind: 'tbone' }]) {
        await s.run('design.profile.update', { partId: s.partId, operationId: id, reliefs })
        if (reliefs !== null) expect(geometry(id).relief!.corners).toHaveLength(1)
        out.push(found())
      }
      return out
    }
    expect(await both()).toEqual([[], [], []])
    // the check does see a pocket that reaches 1 mm into the tab, and the same each time
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: pocket,
      shape: rect([30, 13], 12, 8),
    })
    const [bare, dogbone, tbone] = await both()
    expect(bare).toMatchObject([{ code: 'dfm.retainedRemoved' }])
    expect(dogbone).toEqual(bare)
    expect(tbone).toEqual(bare)
  })

  it('an opening: the same at each of its corners', async () => {
    const id = await add('profile', {
      shape: rect([40, 30], 30, 20),
      side: 'inside',
      slotWidth: '6.5 mm',
      tool: flat(),
      tabs: { positions: [], width: '6 mm', thickness: '2 mm' },
    })
    for (const at of [0, 12, 15, 17, 26, 30, 32, 34, 36, 50, 65, 80, 98]) {
      const bare = await tabVolume(id, at, null)
      expect(await tabVolume(id, at, {}), `at ${at}`).toBeGreaterThan(bare - 0.05)
    }
  })
})

describe('where they apply', () => {
  it('refused on a groove, and with a clearance below 0', async () => {
    const refused = async (args: object) =>
      (
        await s.fail(
          'design.profile.add',
          { partId: s.partId, shape: rect([40, 30], 30, 20), ...args },
          'model.invariant',
        )
      ).issues.map((i) => [i.path.join('.'), i.rule])
    expect(await refused({ side: 'on', reliefs: {} })).toEqual([['reliefs', 'notForGroove']])
    expect(await refused({ side: 'inside', reliefs: { clearance: '-0.1 mm' } })).toEqual([
      ['reliefs.clearance', 'nonNegative'],
    ])
    await s.fail(
      'design.profile.add',
      { partId: s.partId, shape: rect([40, 30], 30, 20), reliefs: { radius: '3 mm' } },
      'input.malformed',
    )
  })

  it('an outside rectangle has no concave corner', async () => {
    await add('profile', {
      shape: rect([40, 30], 30, 20),
      side: 'outside',
      reliefs: {},
      tool: flat(),
    })
    expect(codes()).toEqual(['dfm.reliefUnneeded'])
  })
})

describe('the args', () => {
  it('a value not given keeps the old; `all` clears the pick; cornerWalls replaces', async () => {
    const id = await add('pocket', {
      shape: rect([40, 30], 30, 20),
      reliefs: { kind: 'tbone', corners: [2, 0, 2], cornerWalls: [{ corner: 0, wall: 'a' }] },
    })
    const now = () => (s.part().operations.find((o) => o.id === id) as { reliefs?: object }).reliefs
    const update = (reliefs: unknown) =>
      s.run('design.pocket.update', { partId: s.partId, operationId: id, reliefs })
    expect(now()).toMatchObject({
      kind: 'tbone',
      corners: [0, 2],
      cornerWalls: [{ corner: 0, wall: 'a' }],
      clearance: { source: expect.stringMatching(/^0\.05/) as string },
    })
    await update({ clearance: '0.1 mm' })
    expect(now()).toMatchObject({ kind: 'tbone', corners: [0, 2], clearance: { source: '0.1 mm' } })
    await update({ corners: 'all', cornerWalls: [] })
    expect(Object.keys(now()!).sort()).toEqual(['clearance', 'kind'])
    // another field's edit leaves them alone
    await s.run('design.pocket.update', { partId: s.partId, operationId: id, depth: '3 mm' })
    expect(now()).toMatchObject({ kind: 'tbone', clearance: { source: '0.1 mm' } })
  })
})

describe('the cutter', () => {
  it('follows the operation’s tool; once cut, the tool the plan cut it with', async () => {
    const id = await add('pocket', { shape: rect([40, 30], 30, 20), reliefs: {}, tool: flat() })
    const r = () => geometry(id).relief!.radius
    const tool = (t: string) =>
      s.run('design.operation.tool.set', {
        partId: s.partId,
        operationId: id,
        tool: { kind: 'specific', toolLibraryItemId: t },
      })
    expect(r()).toBeCloseTo(3.05, 9)
    await tool(s.tools.flat4)
    expect(r()).toBeCloseTo(2.05, 9)
    await tool(s.tools.flat6)
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: s.plan(planId).setups[0]!.operations[0]!.id,
      toolLibraryItemId: s.tools.flat4,
    })
    // the design shows its own tool's reliefs until the plan's have been cut
    expect(r()).toBeCloseTo(3.05, 9)
    const mark = () =>
      s.run('design.part.update', { partId: s.partId, alreadyCut: [id], cutByRun: planId })
    // DF1319: no run cut this plan as it is, so its tool is not what cut the pocket
    await mark()
    expect(r()).toBeCloseTo(3.05, 9)
    await s.run('design.part.update', { partId: s.partId, alreadyCut: [] })
    last.ran(s.d.doc, planId)
    await mark()
    expect(r()).toBeCloseTo(2.05, 9)
    await s.run('design.part.update', { partId: s.partId, alreadyCut: [] })
    expect(r()).toBeCloseTo(3.05, 9)
  })
})
