// @module-tag heavy
// DF1562: Z0 of a tool is asked for only on a surface that lies level in the setup. The exported
// programs are replayed on the stock with Z0 set on the surface they name: before, a floor of
// another plane or the oblique stock top gave a program up to centimetres too deep or too high.
// Doc: docs/modes/z-reference.md#a-tilted-setup-df1562
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeIds, uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import { region2d } from '../design/edge-break.fixture'
import { qty } from '../library/library.fixture'
import { overcutApp } from '../plan/overcut.fixture'
import { loadPlan } from '../plan/plan'
import type { SetupDTO } from '../plan/plan.dto'
import { planSetup } from '../plan/plan.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { replayZeros, type ZeroedTool } from './zero-replay.fixture'

type Run = (name: string, args: object) => Promise<unknown>
type PlannedSetup = Pick<SetupDTO, 'id' | 'plane' | 'operations'>
interface Plane {
  readonly hinge: 'uMin' | 'uMax' | 'vMin' | 'vMax'
  readonly angle: number
}

const ui = uiSource()

/** A 100 × 60 × 30 block with the planes `plane1`, `plane2` on its top face, planned. */
async function planned(
  planes: readonly Plane[],
  design: (run: Run, partId: string) => Promise<void>,
  before?: (run: Run, planId: string, setups: readonly PlannedSetup[]) => Promise<void>,
) {
  const s = await planSetup({ part: false, stock: testStock('30') })
  const doc = s.d.doc
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: {
      ...doc,
      parts: {
        ...doc.parts,
        [s.partId]: {
          ...doc.parts[s.partId]!,
          planes: planes.map((p, i) => ({
            id: `plane${i + 1}`,
            name: `Plane ${i + 1}`,
            face: '+z' as const,
            hinge: p.hinge,
            angle: qty('angle', `${p.angle}°`),
          })),
        },
      },
    },
    ids: fakeIds(),
    services: {
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
      region2d,
      library: s.library,
      toolpaths: createToolpathCache(),
    },
  })
  const run: Run = async (n, a) => expectOk(await d.dispatch(n, a, ui)).value
  await design(run, s.partId)
  await run('project.apply', {})
  const { planId } = (await run('plan.create', {
    partId: s.partId,
    machineLibraryItemId: s.machineId,
  })) as { planId: string }
  const setups = () => expectOk(loadPlan(d.doc, planId, 'test')).setups
  await before?.(run, planId, setups())
  const app = overcutApp(d.doc, s.library!, planId)
  await app.evaluate()
  expect((await app.generate()).failed).toEqual([])
  const file = async (setupId: string) => {
    const r = await app.d.dispatch('plan.export', { planId, setupId, target: '/out/a.nc' }, ui)
    return r.map(() => app.written.at(-1)!)
  }
  /** Every setup exported and replayed. */
  const replay = async () => {
    const texts = new Map<string, string>()
    for (const x of setups()) texts.set(x.id, expectOk(await file(x.id)))
    const r = replayZeros(app.d, planId, texts)
    const of = (plane: string | undefined) => {
      const id = setups().find((x) => x.plane === plane)!.id
      return { text: texts.get(id)!, tools: r.tools.get(id) ?? ([] as readonly ZeroedTool[]) }
    }
    return { texts, of, deeper: r.deeper, all: [...r.tools.values()].flat() }
  }
  return {
    app,
    planId,
    setups,
    file,
    replay,
    run: async (n: string, a: object) => app.d.dispatch(n, a, ui),
  }
}

const rect = (x: string, y: string, a: string) => ({
  kind: 'rectangle',
  center: [x, y],
  length: a,
  width: a,
  cornerRadius: '4',
})

const level = (r: { all: readonly ZeroedTool[]; deeper: number }) => {
  for (const t of r.all) {
    expect(Math.abs(t.off), JSON.stringify(t)).toBeLessThan(1e-3)
    expect(t.onStock, JSON.stringify(t)).toBe(true)
  }
  expect(Math.abs(r.deeper)).toBeLessThan(5)
}

const tiltedFirst = async (run: Run, planId: string, setups: readonly PlannedSetup[]) => {
  const tilted = setups.find((x) => x.plane !== undefined)!
  await run('plan.setup.move', { planId, setupId: tilted.id, toIndex: 0 })
}

const facedTop = (run: Run, partId: string) => run('design.facing.add', { partId, depth: '1' })
const onPlane = (run: Run, partId: string, on = 'plane1', x = '20') =>
  run('design.pocket.add', { partId, on, shape: rect(x, '30', '15'), depth: '4' })
const drill = (run: Run, partId: string, on?: string, x = '40') =>
  run('design.drilling.add', {
    partId,
    ...(on === undefined ? {} : { on }),
    center: [x, '50'],
    diameter: '6',
    bottom: 'flat',
    depth: '5',
  })

describe('Z0 in and beside a tilted setup, exported and replayed (DF1562)', () => {
  it('a faced top is no Z0 of a setup on a plane', async () => {
    const t = await planned([{ hinge: 'uMin', angle: 30 }], async (run, partId) => {
      await facedTop(run, partId)
      await onPlane(run, partId)
    })
    const r = await t.replay()
    level(r)
  }, 120_000)

  it('case 1: the floor on one plane is no Z0 of the setup on another', async () => {
    const t = await planned(
      [
        { hinge: 'uMin', angle: 15 },
        { hinge: 'vMin', angle: 10 },
      ],
      async (run, partId) => {
        await run('design.facing.add', { partId, on: 'plane1', depth: '2' })
        await onPlane(run, partId, 'plane2', '12')
      },
    )
    const r = await t.replay()
    level(r)
  }, 120_000)

  it('case 2: a floor on a plane is no Z0 of the top cut after it', async () => {
    const t = await planned(
      [{ hinge: 'uMin', angle: 15 }],
      async (run, partId) => {
        await run('design.facing.add', { partId, on: 'plane1', depth: '2' })
        await run('design.pocket.add', { partId, shape: rect('80', '30', '20'), depth: '3' })
        await drill(run, partId, undefined, '80')
      },
      (run, planId, setups) => tiltedFirst(run, planId, setups),
    )
    // the facing on the plane leaves nothing of the top
    const top = t.setups().find((x) => x.plane === undefined)!
    const e = expectErrCode(await t.file(top.id), 'plan.check')
    expect(e.issues.map((i) => i.rule)).toEqual(['none', 'none'])
    expect(e.message).toBe(
      'no level surface is left for tool 1 to touch off Z on after Facing 1 on a tilted plane: machine Top before it',
    )
  }, 120_000)

  it('case 3: a floor of another plane chosen in Z from stops the export', async () => {
    const t = await planned(
      [{ hinge: 'uMin', angle: 15 }],
      async (run, partId) => {
        await onPlane(run, partId)
        await run('design.pocket.add', { partId, shape: rect('80', '30', '20'), depth: '3' })
      },
      async (run, planId, setups) => {
        await tiltedFirst(run, planId, setups)
        const top = setups.find((x) => x.plane === undefined)!
        await run('plan.operation.update', {
          planId,
          planOperationId: top.operations[0]!.id,
          zRef: { surface: 'pocket1.floor' },
        })
      },
    )
    const top = t.setups().find((x) => x.plane === undefined)!
    const e = expectErrCode(await t.file(top.id), 'plan.check')
    expect(e.issues).toMatchObject([
      { rule: 'notLevel', params: { surface: 'pocket1.floor', fixSurface: 'stock.top' } },
    ])
    expect(e.issues[0]!.params!['candidates']).toMatch(/^stock\.top [\d.]+,[\d.]+$/)
    // back on the default, the top beside the cut on the plane
    expectOk(
      await t.run('plan.operation.update', {
        planId: t.planId,
        planOperationId: top.operations[0]!.id,
        zRef: null,
      }),
    )
    level(await t.replay())
  }, 120_000)

  it('names the plane where nothing is level', async () => {
    const t = await planned([{ hinge: 'uMax', angle: 20 }], async (run, partId) => {
      await run('design.pocket.add', {
        partId,
        on: 'plane1',
        shape: rect('70', '30', '20'),
        depth: '4',
      })
      await drill(run, partId, 'plane1', '80')
    })
    const r = await t.replay()
    level(r)
    const { text, tools } = r.of('plane1')
    // the hole first, then the pocket with another tool
    expect(tools.map((x) => x.surface)).toEqual([undefined, undefined])
    expect(text).toContain("(Z0 on the plane: 34.202 mm below the stock's highest point)")
    expect(text).toContain("(Set Z0 on the plane: 34.20 below the stock's highest point)")
    expect(text).toMatch(/M0 ;.*install T2 .* zero Z on the plane/)
    expect(text).not.toContain('Z0 for tool')
  }, 120_000)

  it('counts the plane from the highest point earlier cuts left', async () => {
    const t = await planned([{ hinge: 'uMax', angle: 20 }], async (run, partId) => {
      await facedTop(run, partId)
      await drill(run, partId, 'plane1', '80')
    })
    const r = await t.replay()
    level(r)
    // the far edge of the faced top: 1 mm lower, seen along the plane's normal
    const left = 100 * Math.sin(Math.PI / 9) - Math.cos(Math.PI / 9)
    expect(r.of('plane1').text).toContain(
      `(Z0 on the plane: ${left.toFixed(3)} mm below the stock's highest point)`,
    )
  }, 120_000)

  it('takes a floor on the plane itself for the tools after it', async () => {
    const t = await planned([{ hinge: 'uMax', angle: 20 }], async (run, partId) => {
      await run('design.pocket.add', {
        partId,
        on: 'plane1',
        shape: rect('70', '30', '24'),
        depth: '4',
      })
      // a smaller corner: a smaller tool, after the first
      await run('design.pocket.add', {
        partId,
        on: 'plane1',
        shape: { ...rect('90', '10', '8'), cornerRadius: '2.2' },
        depth: '3',
      })
    })
    const r = await t.replay()
    level(r)
    expect(r.of('plane1').tools.map((x) => x.surface)).toEqual([undefined, 'Pocket 1 floor'])
    expect(r.of('plane1').text).toContain('(Z0 of later tools: see each tool change)')
  }, 120_000)
})
