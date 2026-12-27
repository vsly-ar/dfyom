// @module-tag heavy
// Adaptive clearing AC3t, hardening DF1044: the stepped test cut the user runs on their 3020 in
// 6063, built through the commands as the app builds it and exported for GRBL. Four 30 × 20 × 6 mm
// r4 pockets in a 180 × 40 × 10 bar, adaptive at load 40 %, 60 %, 60 % with Both ways and 80 %,
// in that order, with the user's own machine and wexme 1/4" 1F (copied from the 40_clamp fixture,
// their project file); no walls pass, so the walls show the adaptive cut. Proved before the cut:
// no finding above info, the engagement oracle (passes max within the limit + 4°, AC3t's bound),
// no rapid in material and no gouge on the program's own G-code (stock oracle), every fed move
// within the machine's rates, the soft-limit check at a work zero on the bed, and a run through
// the virtual GRBL machine ($110–$122 from the machine) to Idle. The program is the guide's file.
// Spec: docs/guides/ac3t-test-cut.md, docs/plans/proposal-adaptive-clearing.md#slices (AC3t)
// Regenerate the program: `npx vitest run -u src/core/plan/ac3t-test-cut.test.ts`
import { strFromU8, unzipSync } from 'fflate'
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { designSetup } from '../design/design.fixture'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Vec3 } from '../geometry/model'
import { libraryInput } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { streamProgram } from '../run/grbl/sender.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { proveAdaptive } from '../toolpath/testing/adaptive-proof'
import { Heightmap } from '../toolpath/testing/oracles'
import { gcodeSweeps, replay } from '../toolpath/testing/stock-oracle'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { opsOf } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()
const CLAMP = new URL('../../../e2e/fixtures/clamp-40.dfyom', import.meta.url)

/**
 * The bar, the pockets (centre X, in cut order), their loads and stepovers. The stepovers are the
 * ones the calculator rates at each load, entered so the cut stays the deep, narrow one it is there
 * to prove: the choice by time (DF1177) would take a wider, shallower pair.
 */
const BAR = { length: 180, width: 40, thickness: 10 }
const POCKET = { length: 30, width: 20, radius: 4, depth: 6, y: 20 }
const POCKETS = [
  { x: 33, name: 'Pocket 40 %', load: 40, stepover: '0.311', bothWays: false },
  { x: 71, name: 'Pocket 60 %', load: 60, stepover: '0.4665', bothWays: false },
  { x: 109, name: 'Pocket 60 % both ways', load: 60, stepover: '0.4665', bothWays: true },
  { x: 147, name: 'Pocket 80 %', load: 80, stepover: '0.5598', bothWays: false },
] as const
/** G54 in machine coordinates (homed back right: X, Y and Z negative): the bar front left. */
const WORK_ZERO: Vec3 = [-280, -180, -50]

/** The user's machine and wexme 1/4" 1F as their 40_clamp project holds them. */
function userValues(): { machine: object; tool: object } {
  const proc = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL): Uint8Array } }
    }
  ).process
  const z = unzipSync(proc.getBuiltinModule('node:fs').readFileSync(CLAMP))
  const plan = Object.entries(z).find(([n]) => n.startsWith('plans/'))![1]
  const snaps = (
    JSON.parse(strFromU8(plan)) as {
      snapshots: { kind: string; values: { kind?: string; name?: string } }[]
    }
  ).snapshots
  const { kind: _, ...machine } = snaps.find((s) => s.kind === 'machine')!.values
  const tool = snaps.find((s) => s.kind === 'tool' && s.values.name === 'wexme 1/4" 1F')!.values
  return { machine, tool }
}

/** Whether (x, y) lies in a pocket's rounded rectangle (outset by `d`). */
function inPocket(x: number, y: number, d = 0): boolean {
  const r = POCKET.radius + d
  return POCKETS.some((p) => {
    const dx = Math.max(Math.abs(x - p.x) - (POCKET.length / 2 - POCKET.radius), 0)
    const dy = Math.max(Math.abs(y - POCKET.y) - (POCKET.width / 2 - POCKET.radius), 0)
    return Math.hypot(dx, dy) <= r
  })
}

async function testCut() {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await designSetup({
    services: svc,
    stock: {
      name: '6063 bar 180 × 40 × 10',
      shape: 'block',
      length: String(BAR.length),
      width: String(BAR.width),
      thickness: String(BAR.thickness),
      material: { name: '6063', class: 'aluminum' },
    },
  })
  const user = userValues()
  const { id: machineId } = (await s.run('library.machine.add', {
    values: libraryInput(user.machine),
  })) as { id: string }
  await s.run('library.tool.add', { values: libraryInput(user.tool) })
  for (const p of POCKETS)
    await s.run('design.pocket.add', {
      partId: s.partId,
      name: p.name,
      shape: {
        kind: 'rectangle',
        center: [String(p.x), String(POCKET.y)],
        length: String(POCKET.length),
        width: String(POCKET.width),
        cornerRadius: String(POCKET.radius),
      },
      depth: String(POCKET.depth),
    })
  await s.run('project.apply', {})
  const { planId } = (await s.run('plan.create', {
    partId: s.partId,
    name: 'AC3t adaptive test cut',
    machineLibraryItemId: machineId,
  })) as { planId: string }
  const ops = opsOf(s.d.doc.plans[planId]!)
  expect(ops).toHaveLength(POCKETS.length)
  for (const [i, op] of ops.entries()) {
    const p = POCKETS[i]!
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [
        {
          id: `${op.id}.clear`,
          params: { clearing: 'adaptive', ...(p.bothWays ? { bothWays: 'on' } : {}) },
          feeds: { load: p.load, overrides: { stepover: p.stepover } },
        },
        // the walls show the adaptive cut, not a finishing pass's
        { type: 'walls', remove: true },
      ],
    })
  }
  return { s, svc, planId, ops: opsOf(s.d.doc.plans[planId]!) }
}

type TestCut = Awaited<ReturnType<typeof testCut>>

/** The plan generated and exported, with the soft-limit check at a work zero on the bed. */
async function exported(t: TestCut) {
  const { s, svc, planId } = t
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  const gen = expectOk(await s.d.job(jobId).unwrap().result) as {
    operations: { status: string }[]
  }
  expect(gen.operations.map((o) => o.status)).toEqual(POCKETS.map(() => 'generated'))
  const e = expectOk(await exportPlan(s.d.doc, planId, svc as never, { workZero: WORK_ZERO }))
  return { e, text: `${e.lines.join('\n')}\n`, loaded: loadPlan(s.d.doc, planId, 'test').unwrap() }
}

describe('AC3t: the stepped adaptive test cut (DF1044)', () => {
  let t: TestCut
  let x: Awaited<ReturnType<typeof exported>>
  // builds, generates and exports the plan once: about 10 s alone
  beforeAll(async () => {
    t = await testCut()
    x = await exported(t)
  }, 120_000)

  it('the pockets in load order, no finding above info but the Z travel, the soft-limit check ran', () => {
    const { s, planId, ops } = t
    const part = s.d.doc.parts[s.partId]!
    const names = ops.map(
      (o) => part.operations.find((d) => d.id === o.designOperationIds[0])?.name,
    )
    expect(names).toEqual(POCKETS.map((p) => p.name))
    const warnings = (
      expectOk(s.d.query('plan.warning.list', { planId }, ui)).value as { warnings: PlanWarning[] }
    ).warnings
    // the user's machine as recorded in the clamp project ends its Z travel above the floor: said
    // here as by the export (UXP2), nothing else
    expect(warnings.filter((w) => w.severity !== 'info').map((w) => w.rule)).toEqual(['zReach'])
    expect(x.e.softLimitChecked).toBe(true)
  })

  // the engagement oracle on each pocket's adaptive passes: 4–10 s each alone
  for (const [i, p] of POCKETS.entries())
    it(`${p.name}: adaptive, passes within the limit + 4°, no rapid in material`, () => {
      const { s, planId } = t
      const o = x.loaded.operations[i]!
      const tp = (
        expectOk(s.d.query('plan.toolpath.get', { planId, planOperationId: o.id }, ui)).value as {
          toolpath: Toolpath
        }
      ).toolpath
      expect(tp.passes.every((q) => q.kind === 'rough')).toBe(true)
      expect(tp.adaptiveFallbacks ?? []).toEqual([])
      const input = expectOk(planOperationInputs(s.d.doc, planId, [o.id], region2d))[0]!
      const req = expectOk(toGeneratorInputs(input, region2d))
      if (req.kind !== 'regionPocket') throw new Error(`${p.name}: not a region pocket`)
      const { cutting, tool, strategy } = req.inputs[0]!
      expect(strategy.clearing).toBe('adaptive')
      expect(strategy.bothWays === true).toBe(p.bothWays)
      const R = tool.diameter / 2
      const x0 = p.x - POCKET.length / 2
      const y0 = POCKET.y - POCKET.width / 2
      const region = region2d
        .normalise([rect(x0, y0, POCKET.length, POCKET.width, POCKET.radius)])
        .unwrap()
      const pr = proveAdaptive(tp, {
        radius: R,
        optimalLoad: Math.min(cutting.stepover, R),
        centre: region2d.offset(region, R + strategy.finishAllowance).unwrap(),
        bounds: { min: [x0 - 2, y0 - 2], max: [x0 + POCKET.length + 2, y0 + POCKET.width + 2] },
        cell: 0.025,
        sampling: { step: 0.1, angleStep: 2 },
      })
      expect(pr.rapidsInMaterial).toBe(0)
      expect(pr.passes.max, pr.explain(pr.passes)).toBeLessThanOrEqual(pr.limit + 4)
    })

  // the stock oracle on the program's own G-code: about 10 s alone
  it('the G-code: no rapid in material, nothing cut outside the pockets or below, nothing left', () => {
    const hm = new Heightmap(BAR.length, BAR.width, 0.1)
    const r = replay(hm, gcodeSweeps(x.text), { size: BAR, cell: 0.1 })
    expect(r.rapidsInMaterial).toBe(0)
    let gouge = 0
    let left = 0
    for (let j = 0; j < hm.ny; j++)
      for (let i = 0; i < hm.nx; i++) {
        const [cx, cy] = hm.center(i, j)
        const z = hm.z[j * hm.nx + i]!
        if (z < -POCKET.depth - 0.01 || (!inPocket(cx, cy, 0.1) && z < -0.01)) gouge++
        if (inPocket(cx, cy, -0.1) && z > -POCKET.depth + 0.01) left++
      }
    expect({ gouge, left }).toEqual({ gouge: 0, left: 0 })
  })

  // the rates, the virtual GRBL machine (32 k lines: about 3 s alone) and the guide's file
  it('the G-code: within the rates, one spindle speed, runs to Idle on the virtual machine', async () => {
    let from: Vec3 = [0, 0, 10]
    for (const sw of gcodeSweeps(x.text))
      for (const pass of sw.tp.passes)
        for (const m of pass.moves) {
          if (m.kind === 'line' || m.kind === 'arc') {
            const xy = Math.hypot(m.to[0] - from[0], m.to[1] - from[1])
            const dz = Math.abs(m.to[2] - from[2])
            expect(m.feed).toBeLessThanOrEqual(3000 + 1e-6)
            // a move with Z: no axis over its rate ($112 1000 mm/min)
            if (dz > 1e-9) expect((m.feed * dz) / Math.hypot(xy, dz)).toBeLessThanOrEqual(1000.5)
          }
          if (m.kind !== 'drill') from = m.to
        }
    // DF993: the spindle speed stays the calculator's in metal
    expect([...x.text.matchAll(/S(\d+)/g)].map((m) => m[1])).toEqual(['15598'])
    // the user's $110–$122, homed frame, G54 at the bar
    const run = await streamProgram(x.e.lines, x.loaded.machine.unwrap(), {
      position: [0, 0, 0],
      workOffset: WORK_ZERO,
    })
    expect(run.lines).toBe(x.e.lines.length)
    await expect(x.text).toMatchFileSnapshot('../../../docs/guides/assets/ac3t-test-cut.nc')
  })
})
