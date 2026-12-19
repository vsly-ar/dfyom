// @module-tag heavy
// DF913: the v0.2 golden path's enclosure (src/main/cli/exit-criteria.v02.fixture.ts; the e2e
// golden-path-v0.2.e2e.ts) on a framed part, the Stock dialog's default 5 mm margin: the top
// setup's frame facing, with a stepover over the tool's radius, ends its rows inside the frame
// (DF176), and the link along the rows' ends swept the waste by its edge as a `link`: the export's
// material check called it an unplanned cut. The oracles: no unplanned cut on any setup, every
// facing link stays inside the frame, and nothing of the facing goes below its floor (no gouge).
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf3
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { designSetup } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath, Vec3 } from '../toolpath/model'
import { loadPlan } from './plan'

const region2d = nodeRegion2d()
const ui = uiSource()

const hardwood = (name: string, values: Record<string, string>) => ({
  name,
  materialClass: 'hardwood',
  ...values,
})

/** The 255 × 185 board's frame with the 5 mm default margin, centred (stock coordinates). */
const FRAME = { x0: 5, y0: 5, x1: 250, y1: 180 }

describe('DF913: the v0.2 golden path on a framed part', () => {
  it('the frame facing links never sweep the waste as links; no unplanned cut, no gouge', async () => {
    const svc = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const s = await designSetup({
      services: svc,
      stock: {
        name: 'Walnut board',
        shape: 'block',
        length: '255',
        width: '185',
        thickness: '40',
        material: { name: 'Walnut', class: 'hardwood' },
      },
    })
    const partId = s.partId
    await s.run('design.part.update', { partId, frame: { size: ['245', '175'] } })
    const tool = async (values: object) =>
      ((await s.run('library.tool.add', { values })) as { id: string }).id
    // the e2e's Flat 12 takes the calculator's stepover, 9 mm (the rows 8.684 apart): over the
    // radius, so the rows' ends stop inside the frame
    const flat12 = await tool({
      name: 'Flat 12',
      type: 'flatEndMill',
      diameter: '12',
      fluteLength: '50',
      overallLength: '100',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        hardwood('Hardwood rough', {
          spindleSpeed: '12000',
          feedRate: '3600',
          plungeRate: '800',
          stepdown: '6',
          stepover: '9',
        }),
      ],
    })
    await tool({
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        hardwood('Hardwood', {
          spindleSpeed: '16000',
          feedRate: '3000',
          plungeRate: '600',
          stepdown: '3',
          stepover: '3',
        }),
      ],
    })
    await tool({
      name: 'Drill 6',
      type: 'drill',
      diameter: '6',
      fluteLength: '30',
      overallLength: '66',
      fluteCount: '2',
      pointAngle: '118',
      presets: [
        hardwood('Hardwood drill', { spindleSpeed: '3000', feedRate: '300', plungeRate: '300' }),
      ],
    })
    const machineId = (
      (await s.run('library.machine.add', {
        values: {
          name: 'Router, tall Z',
          controller: 'grbl',
          travel: { x: '800', y: '800', z: '300' },
          maxFeedRate: { x: '5000', y: '5000', z: '1000' },
          spindle: { control: 'manual', maxSpeed: '30000' },
          programUnits: 'mm',
          toolChanger: 'none',
        },
      })) as { id: string }
    ).id
    // the enclosure as the golden path builds it (part-frame positions)
    const facing = (await s.run('design.facing.add', { partId, depth: '1' })) as {
      operationId: string
    }
    await s.run('design.pocket.add', {
      partId,
      on: `${facing.operationId}.floor`,
      anchor: { u: 'min', v: 'min' },
      shape: {
        kind: 'rectangle',
        center: ['10', '13'],
        length: '235',
        width: '159',
        cornerRadius: '8',
      },
      depth: '34.8',
    })
    await s.run('design.profile.add', {
      partId,
      shape: {
        kind: 'rectangle',
        center: ['127.5', '92.5'],
        length: '249.5',
        width: '177',
        cornerRadius: '6',
      },
      slotWidth: '12',
      tabs: { count: '4', width: '12', thickness: '4' },
      tool: { kind: 'specific', toolLibraryItemId: flat12 },
    })
    for (const u of ['72.5', '112.5'])
      await s.run('design.drilling.add', {
        partId,
        on: 'stock.side[1]',
        center: [u, '20'],
        diameter: '6',
        bottom: 'drillPoint',
        depth: '14',
      })
    await s.run('design.pocket.add', {
      partId,
      on: 'stock.bottom',
      shape: {
        kind: 'rectangle',
        center: ['127.5', '92.5'],
        length: '80',
        width: '40',
        cornerRadius: '4',
      },
      depth: '1.5',
    })
    await s.run('project.apply', {})
    const { planId } = (await s.run('plan.create', {
      partId,
      machineLibraryItemId: machineId,
    })) as {
      planId: string
    }
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    const gen = expectOk(await s.d.job(jobId).unwrap().result) as {
      operations: { status: string }[]
    }
    expect(gen.operations.every((o) => o.status === 'generated')).toBe(true)
    const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
    expect(loaded.setups.map((x) => x.name)).toEqual(['Bottom', 'Right', 'Top'])

    // the export's material check (each setup after the earlier ones): no unplanned cut
    for (const setup of loaded.setups) {
      const warnings = expectOk(
        await exportPlan(s.d.doc, planId, svc as never, { setupId: setup.id }),
      ).warnings.map((w) => w.message)
      expect(
        warnings.filter((w) => !w.startsWith('Z headroom not checked')),
        setup.name,
      ).toEqual([])
    }

    const top = loaded.setups.find((x) => x.name === 'Top')!
    const facingOp = top.operations.find((o) => o.designOperationIds[0] === facing.operationId)!
    const tp = (
      expectOk(s.d.query('plan.toolpath.get', { planId, planOperationId: facingOp.id }, ui))
        .value as { toolpath: Toolpath }
    ).toolpath
    const R = loaded.tools.get(tp.tool)!.diameter.canonical / 2
    const fed = tp.passes
      .flatMap((p) => p.moves)
      .filter((m): m is Extract<typeof m, { to: Vec3 }> => 'to' in m && m.kind !== 'rapid')
    // the rows' ends stop inside the frame here (the case of DF913)…
    const cutXs = fed.filter((m) => m.role === 'cut').map((m) => m.to[0])
    expect(Math.min(...cutXs)).toBeGreaterThan(FRAME.x0)
    // …so a fed link whose disc reaches past the frame would sweep the waste: none is a link
    const reachesWaste = ([x, y]: Vec3) =>
      x - R < FRAME.x0 - 1e-6 ||
      x + R > FRAME.x1 + 1e-6 ||
      y - R < FRAME.y0 - 1e-6 ||
      y + R > FRAME.y1 + 1e-6
    const links = fed.filter((m) => m.role === 'link')
    expect(links.filter((m) => reachesWaste(m.to)).map((m) => m.to)).toEqual([])
    // not a gouge: the facing never goes below its floor (1 mm), in the part or the waste
    expect(Math.min(...fed.map((m) => m.to[2]))).toBeGreaterThanOrEqual(-1 - 1e-6)
  }, 300_000)
})
