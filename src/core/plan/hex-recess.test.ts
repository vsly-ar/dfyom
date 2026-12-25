// @module-tag heavy
// Exit test of the hex nut recess (hardening DF180): an M5 bolt hole with a hex recess on an
// 80 × 50 × 12 walnut block, the developer's tools: a 1/4" main end mill, a 1/16" corner end mill
// and a Ø 5.5 drill. The 1/4" roughs the hexagon, the 1/16" cuts only the six corners it left
// (R3 rest clipping, no finishing ring: HX-D); the drill goes first (machining order v2). The small tool's cut length is a
// small fraction of the main tool's; every small-tool cut lies near a hexagon corner; the two
// toolpaths leave nothing the 1/16" reaches and gouge nothing (heightmap oracle); the program
// exports for GRBL and streams through the virtual machine to Idle (golden). Four holes: one
// change to the corner tool. The rough pass removed: the 1/16" alone, for the comparison.
// Spec: docs/modes/hex-recess.md#tests
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { bulgeLoop } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { streamProgram } from '../run/grbl/sender.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { endMill } from '../toolpath/testing/fixtures'
import { regionCoverage } from '../toolpath/testing/region-coverage'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { drill6, drillPreset, flat6, opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

const BLOCK = {
  name: 'Block',
  shape: 'block' as const,
  length: '80',
  width: '50',
  thickness: '12',
  material: { name: 'Walnut', class: 'hardwood' as const },
}

const AF = 8.2 // M5: ISO 4032 s 8 + 0.2 mm
const RC = 0.8 // the corner radius (the 1/16" fits: r 0.794)
const AF_CUT = AF + 2 * RC * (1 - Math.sqrt(3) / 2) // the corner relief on each flat
const DEPTH = 4.9 // m 4.7 + headSink 0.2

/** Bolt holes with a hex recess planned, generated, exported and streamed. */
async function block(centers: readonly [number, number][], roughing = true) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc, stock: BLOCK })
  const add = (values: object) => s.run('library.tool.add', { values: libraryInput(values) })
  await add({ ...flat6(), name: 'Flat 1/4', diameter: len('1/4"'), presets: [] })
  await add({
    ...flat6(),
    name: 'Flat 1/16',
    diameter: len('1/16"'),
    fluteLength: len('6'),
    presets: [],
  })
  await add({
    ...drill6(),
    name: 'Drill 5.5',
    diameter: len('5.5'),
    presets: [{ ...drillPreset(), name: 'Walnut drill', materialClass: 'hardwood' }],
  })
  for (const [x, y] of centers)
    await s.run('design.hole.add', {
      partId: s.partId,
      center: [String(x), String(y)],
      fastener: 'M5',
      type: 'hexRecess',
    })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  // PW8: a hex recess's roughing is its default rough pass in Plan; removing it is the former
  // `hexRoughing: false`
  if (!roughing)
    for (const o of opsOf(s.plan(planId)))
      if (o.designOperationIds[0]!.endsWith('_hex'))
        await s.run('plan.operation.update', {
          planId,
          planOperationId: o.id,
          passes: [{ type: 'rough', remove: true }],
        })
  const warnings = (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] })
    .warnings
  expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  const gen = expectOk(await s.d.job(jobId).unwrap().result) as {
    operations: { status: string }[]
  }
  expect(gen.operations.every((o) => o.status === 'generated')).toBe(true)
  const ops = loadPlan(s.d.doc, planId, 'test').unwrap().operations
  const paths = ops.map(
    (o) =>
      (s.query('plan.toolpath.get', { planId, planOperationId: o.id }) as { toolpath: Toolpath })
        .toolpath,
  )
  const e = expectOk(await exportPlan(s.d.doc, planId, svc as never))
  const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
  const run = await streamProgram(e.lines, loaded.machine.unwrap())
  expect(run.lines).toBe(e.lines.length)
  const tools = ops.map(
    (o) => (loaded.dto.snapshots.find((x) => x.id === o.tool)?.values as { name?: string })?.name,
  )
  return { ops, paths, lines: e.lines, tools, warnings }
}

/** The cut moves' end points below the top (rapids and retracts excluded). */
const cutPoints = (tp: Toolpath) =>
  tp.passes.flatMap((p) =>
    p.moves.flatMap((m) =>
      (m.kind === 'line' || m.kind === 'arc') && m.to[2] < -1e-6 ? [m.to] : [],
    ),
  )

describe('hex recess DF180 exit', () => {
  it('M5, 1/4" + 1/16": the small tool cuts only the corners; oracle; machine; golden', async () => {
    const r = await block([[40, 25]])
    // machining order v2 (drilling before pockets in a setup): the hole, then the hexagon
    expect(r.ops.map((o) => o.designOperationIds.join('+'))).toEqual([
      'hole1_drill',
      'hole1_hex_roughing',
      'hole1_hex',
    ])
    expect(r.tools).toEqual(['Drill 5.5', 'Flat 1/4', 'Flat 1/16'])
    const [, mainTp, cornerTp] = r.paths as [Toolpath, Toolpath, Toolpath]
    // no finishing ring: the 1/16" has nothing but the corner rest to cut (HX-D)
    expect(cornerTp.passes.every((p) => p.kind !== 'finish')).toBe(true)
    const alone = await block([[40, 25]], false)
    const aloneTp = alone.paths[1]!
    expect(alone.tools).toEqual(['Drill 5.5', 'Flat 1/16'])
    const ofAlone = cornerTp.stats.cutLength / aloneTp.stats.cutLength
    // The 1/4" nearly fills the 8.4 mm hexagon: its own path is short (the helix entry and a
    // ring of Ø ≈ 2), so the corner tool is measured against what it would cut alone and against
    // the removed material: the corner rest is 6 × 0.0538 (R² − r²) ≈ 3.0 mm² of the hexagon's
    // 61.3 mm² (5 %); per level the 1/16" traces the six corners and the links between them
    // DF1426: the tool alone takes fewer rings, so the share went from under 0.3 to 0.305
    expect(ofAlone).toBeLessThan(0.32)
    // M11: 0.44 with the assumed acceleration (the corner tool's short moves cost more), < 0.4
    // before, without acceleration
    expect(cornerTp.stats.estimatedSeconds).toBeLessThan(0.5 * aloneTp.stats.estimatedSeconds)
    const levels = new Set(cutPoints(cornerTp).map((p) => p[2].toFixed(3))).size
    expect(cornerTp.stats.cutLength / levels).toBeLessThan(25)
    // every small-tool cut lies in a corner: within 2 mm of one of the six hexagon corners
    const R = AF_CUT / Math.sqrt(3) // circumradius
    const corners = [0, 1, 2, 3, 4, 5].map((k) => [
      40 + R * Math.cos((k * Math.PI) / 3),
      25 + R * Math.sin((k * Math.PI) / 3),
    ])
    const far = cutPoints(cornerTp).filter(
      (p) => Math.min(...corners.map(([x, y]) => Math.hypot(p[0] - x!, p[1] - y!))) > 2,
    )
    expect(far).toEqual([])
    // heightmap oracle: nothing the 1/16" reaches is left above the floor, no gouge
    // (the port offsets inward for a positive distance: round the corners to RC, then the tool
    // centre region of the 1/16")
    const hex = region2d
      .normalise([bulgeLoop(corners.map(([x, y]) => [x!, y!, 0] as const))])
      .unwrap()
    const region = region2d.offset(region2d.offset(hex, RC).unwrap(), -RC).unwrap()
    const cov = regionCoverage(
      region,
      region2d.offset(region, 1.5875 / 2).unwrap(),
      cornerTp,
      endMill(1.5875),
      { length: 80, width: 50 },
      -DEPTH,
      0.05,
      0.01,
      undefined,
      [{ tool: endMill(6.35), tp: mainTp }],
    )
    expect(cov.gouge).toBe(0)
    expect(cov.belowFloor).toBe(0)
    expect(cov.leftover).toBeLessThan(0.05)
    await expect(r.lines.join('\n') + '\n').toMatchFileSnapshot('__golden__/hex-recess-m5.nc')
    // measured (hex-recess.md#implementation, DF220 A5): the 1/4" 140 mm in 8 s (a smaller helix
    // entry); the 1/16" 254 mm in 15 s (11 levels × 22 mm); the 1/16" alone 900 mm in 47 s
  }, 90_000) // plans and simulates two plans; slow under the check-under-load criterion

  it('four holes: the drills, every main-tool roughing, then one change to the corner tool', async () => {
    const r = await block([
      [20, 15],
      [60, 15],
      [20, 35],
      [60, 35],
    ])
    const changes = r.tools.filter((t, i) => i === 0 || r.tools[i - 1] !== t)
    expect(changes).toEqual(['Drill 5.5', 'Flat 1/4', 'Flat 1/16'])
  }, 90_000)
})
