// The laser module beside the spindle while milling (DF832), hand-computed: the nozzle stands
// stickout − focusBelowNose + focusDistance above the tip, the disc of 20 mm at the laser's offset,
// 2 mm kept. An independent oracle walks the exported programs and compares with the findings.
// Spec: docs/modes/module-clearance.md
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { LaserDTO } from '../library/laser.dto'
import { len, libraryInput, machineValues } from '../library/library.fixture'
import { exportPlan, withoutAppVersion } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { Move, Toolpath } from '../toolpath/model'
import { CutGrid } from '../toolpath/simulate'
import type { PlanWarning } from './checks'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { laserHead } from './laser-marks.fixture'
import { moduleClampHits, modulePose } from './module-clearance'
import { ModuleWatch } from './module-watch'
import { moduleOracle } from './module-clearance.testing'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'
import { tiltedPlan } from './tilted.fixture'

const region2d = nodeRegion2d()

/** A pocket of a case: centre, size, depth; on the top unless `on`. */
interface Pocket {
  readonly at: readonly [number, number]
  readonly size: readonly [number, number]
  readonly depth: number
  readonly on?: string
}
interface Case {
  readonly stock?: readonly [number, number, number]
  readonly pockets: readonly Pocket[]
  /** Through holes Ø6 at these centres. */
  readonly holes?: readonly (readonly [number, number])[]
  /** The focus below the nose, the nozzle above the focus, the beam's offset (mm). */
  readonly nose?: number
  readonly nozzle?: number
  readonly offset?: readonly [number, number]
  /** Of every operation; null: not entered. */
  readonly stickout?: number | null
  readonly laser?: Partial<LaserDTO> | null
  readonly holder?: object
  readonly units?: 'mm' | 'in'
  readonly rotation?: number
  readonly zero?: readonly [string, string]
  readonly items?: readonly object[]
}

async function milled(c: Case) {
  const services = {
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    toolpaths: createToolpathCache(),
    region2d,
  }
  const [length, width, thickness] = c.stock ?? [200, 120, 20]
  const s = await planSetup({
    part: false,
    services,
    stock: {
      name: 'Oak',
      shape: 'block',
      length: String(length),
      width: String(width),
      thickness: String(thickness),
      material: { name: 'Oak', class: 'hardwood' },
    },
  })
  for (const p of c.pockets)
    await s.run('design.pocket.add', {
      partId: s.partId,
      ...(p.on === undefined ? {} : { on: p.on }),
      shape: {
        kind: 'rectangle',
        center: p.at.map(String),
        length: String(p.size[0]),
        width: String(p.size[1]),
        cornerRadius: '4',
      },
      depth: String(p.depth),
      floorRadius: '0',
    })
  for (const h of c.holes ?? [])
    await s.run('design.drilling.add', {
      partId: s.partId,
      center: h.map(String),
      diameter: '6',
    })
  await s.run('project.apply', {})
  const { kind: _, ...m } = machineValues()
  const [ox, oy] = c.offset ?? [-45, 0]
  const head = laserHead({
    offset: { x: len(String(ox)), y: len(String(oy)) },
    focusBelowNose: len(String(c.nose ?? 45)),
    focusDistance: len(String(c.nozzle ?? 21)),
  })
  const laser =
    c.laser === null
      ? {}
      : {
          laser: Object.fromEntries(
            Object.entries({ ...head, ...c.laser }).filter(([, v]) => v !== undefined),
          ),
        }
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({
      ...m,
      name: 'Router',
      programUnits: c.units ?? 'mm',
      ...laser,
      ...(c.holder === undefined ? {} : { holder: c.holder }),
    }),
  })) as { id: string }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  for (const setup of s.plan(planId).setups) {
    for (const op of setup.operations) {
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: op.id,
        toolLibraryItemId: c.holes === undefined ? s.tools.flat6 : s.tools.drill6,
      })
      if (c.holes !== undefined)
        await s.run('plan.operation.update', {
          planId,
          planOperationId: op.id,
          passes: [
            { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
          ],
        })
      if (c.stickout !== null)
        await s.run('plan.operation.update', {
          planId,
          planOperationId: op.id,
          stickout: String(c.stickout ?? 30),
        })
    }
    if (c.rotation !== undefined || c.zero !== undefined)
      await s.run('plan.setup.update', {
        planId,
        setupId: setup.id,
        ...(c.rotation === undefined ? {} : { rotation: c.rotation }),
        ...(c.zero === undefined ? {} : { zero: { at: c.zero } }),
      })
    if (c.items !== undefined)
      await s.run('plan.workholding.set', { planId, setupId: setup.id, items: c.items })
  }
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
    .value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const findings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter((w) =>
      w.rule.startsWith('module'),
    )
  const setups = () => s.plan(planId).setups
  const off = (moduleOff: boolean, setupId = setups()[0]!.id) =>
    s.run('plan.setup.update', { planId, setupId, moduleOff })
  const program = (setupId = setups()[0]!.id) => exportPlan(s.d.doc, planId, services, { setupId })
  return { s, planId, services, findings, setups, off, program, size: [length, width, thickness] }
}

/** 20 × 20, 8 deep, its middle at X150: the module over uncut stock around X105. */
const ONE: Pocket = { at: [150, 60], size: [20, 20], depth: 8 }
/** The first operation's stickout in the plan and what decides it. */
const stickoutOf = (p: Awaited<ReturnType<typeof milled>>) => {
  const [o] = (
    p.s.query('plan.operation.list', { planId: p.planId }) as {
      operations: { stickout: number; stickoutReason: { kind: string } }[]
    }
  ).operations
  return { stickout: o!.stickout, reason: o!.stickoutReason.kind }
}
const rows = (f: PlanWarning[]) => f.map((w) => [w.rule, w.severity, w.params['missing']])

describe('where the module is', () => {
  const pose = async (c: Partial<Case>) => {
    const p = await milled({ pockets: [ONE], ...c })
    const plan = expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
    const input = expectOk(planOperationInputs(p.s.d.doc, p.planId, undefined, region2d))[0]!
    return modulePose(plan, input)
  }

  it('above the tip by stickout − focusBelowNose + focusDistance; negative: below it', async () => {
    expect(await pose({ stickout: 30, nose: 45, nozzle: 21 })).toEqual({
      offset: [-45, 0],
      above: 6,
      lowest: false,
    })
    expect((await pose({ stickout: 30, nose: 45, nozzle: 12 }))!.above).toBe(-3)
    expect((await pose({ stickout: 22.5, nose: 40, nozzle: 30.5 }))!.above).toBe(13)
  })

  it('at its lowest without the nozzle distance; none without a head or its place', async () => {
    expect(await pose({ laser: { focusDistance: undefined } as never })).toMatchObject({
      above: -15,
      lowest: true,
    })
    expect(await pose({ laser: null })).toBeUndefined()
    expect(await pose({ laser: { offset: undefined } as never })).toBeUndefined()
  })
})

describe('the module against the stock', () => {
  it('goes into it: an error with the missing height and the stickout, and no export', async () => {
    // the tip 8 deep, the nozzle 6 above it: 2 into the stock, 4 short of the margin
    const p = await milled({ pockets: [ONE] })
    const [f, ...more] = p.findings()
    expect(more).toEqual([])
    expect(f).toMatchObject({
      code: 'plan.laser',
      rule: 'moduleStock',
      severity: 'error',
      planOperationId: p.setups()[0]!.operations[0]!.id,
      params: { nozzleZ: -2, top: 0, missing: 4, neededStickout: 34, inside: 1 },
    })
    expect(f!.message).toMatch(
      /^Pocket 1 \(.*\): the laser module beside the spindle meets the stock or its base with the tool at X1[45][\d.]* Y[\d.]+: its nozzle goes down to Z-2, the top there is at Z0; it must be 4 mm higher to keep 2 mm\. To clear: use the recommended stickout, 34 mm; or raise the module, or take it off for the milling and say so in the setup$/,
    )
    const e = expectErrCode(await p.program(), 'plan.check')
    expect(e.message).toMatch(/^Pocket 1: the laser module/)
  })

  it('the stickout just enough, just not, and just into it', async () => {
    const of = async (stickout: number) =>
      rows((await milled({ pockets: [ONE], stickout })).findings())
    // 34: the nozzle 10 above the tip, 2 above the stock
    expect(await of(34)).toEqual([])
    expect(await of(33.9)).toEqual([['moduleStock', 'warning', 0.1]])
    expect(await of(32.1)).toEqual([['moduleStock', 'warning', 1.9]])
    expect(await of(31.9)).toEqual([['moduleStock', 'error', 2.1]])
  })

  it('a warning does not refuse the program', async () => {
    const p = await milled({ pockets: [ONE], stickout: 33 })
    expect(rows(p.findings())).toEqual([['moduleStock', 'warning', 1]])
    expectOk(await p.program())
  })

  it('says when the tool is too short for it', async () => {
    // Ø6 of 60 mm: at most 42 out; the nozzle 6 below the tip needs 30 + 8 + 6 + 2 = 46
    const p = await milled({ pockets: [ONE], nozzle: 9 })
    const [f] = p.findings()
    expect(f!.params).toMatchObject({ missing: 16, neededStickout: 46, maxStickout: 42 })
    expect(f!.message).toContain('the tool goes at most 42 mm out')
  })

  it('a stickout nobody entered is the recommended one, which clears the module (DF945, SF7)', async () => {
    const p = await milled({ pockets: [ONE], stickout: null })
    // SF7: 8 deep, 24 mm from the nozzle up to the nose, 2 mm kept: 34, and nothing to say
    expect(stickoutOf(p)).toEqual({ stickout: 34, reason: 'module' })
    expect(p.findings()).toEqual([])
    expectOk(await p.program())
  })

  it('SF7: the recommended stickout clears the module only where it can meet something and the tool reaches', async () => {
    const of = async (c: Partial<Case>) =>
      stickoutOf(await milled({ pockets: [ONE], stickout: null, ...c }))
    // 25 mm flutes and 1: what the tool goes out at least
    const plain = { stickout: 26, reason: 'min' }
    expect(await of({ laser: null })).toEqual(plain)
    expect(await of({ laser: { focusDistance: undefined } as never })).toEqual(plain)
    // it would need 46 of the 42 the tool goes out: a longer one clears nothing
    expect(await of({ nozzle: 9 })).toEqual(plain)
    // the module beside the stock, over its base
    const beside = { stock: [60, 60, 20] as const, offset: [-60, 0] as const }
    const small = [{ at: [30, 30] as const, size: [14, 14] as const, depth: 8 }]
    expect(await of({ ...beside, pockets: small })).toEqual(plain)
    // a block under it, 12 mm high: 12 + 8 + 24 + 2 = 46 again; 6 mm high: 40
    const items = (top: string) => [
      {
        kind: 'block',
        name: 'Stop',
        center: ['-30', '30'],
        length: '10',
        width: '10',
        bottom: '0',
        top,
      },
    ]
    expect(await of({ ...beside, pockets: small, items: items('6') })).toEqual({
      stickout: 40,
      reason: 'module',
    })
    expect(await of({ ...beside, pockets: small, items: items('12') })).toEqual(plain)
    // taken off in the setup
    const p = await milled({ pockets: [ONE], stickout: null })
    await p.off(true)
    expect(stickoutOf(p)).toEqual(plain)
  })

  it('SF7: one finding for a setup, of its worst operation, with the others', async () => {
    const deep: Pocket = { at: [150, 25], size: [20, 20], depth: 12 }
    const p = await milled({ pockets: [ONE, deep] })
    const [f, ...more] = p.findings()
    expect(more).toEqual([])
    const [a, b] = p.setups()[0]!.operations.map((o) => o.id)
    expect(f).toMatchObject({
      severity: 'error',
      planOperationId: b,
      params: { missing: 8, more: 1, operations: `${b},${a}` },
    })
    expect(f!.message).toMatch(/\. 1 more operation of the setup the same way$/)
  })

  it('a cavity cut before has room for it; the same pocket in uncut stock does not', async () => {
    const stock = [300, 200, 30] as const
    const cavity: Pocket = { at: [150, 100], size: [140, 140], depth: 8 }
    const deep: Pocket = { at: [165, 100], size: [12, 12], depth: 14 }
    const c = { stock, offset: [-30, 0] as const, nozzle: 25 }
    // the cavity: nozzle 10 over the tip, 2 over the stock; the pocket: 4 below the face, 4 over
    // the cavity's floor
    const p = await milled({ ...c, pockets: [cavity, deep] })
    expect(p.findings()).toEqual([])
    expectOk(await p.program())
    const alone = await milled({ ...c, pockets: [deep] })
    expect(rows(alone.findings())).toEqual([['moduleStock', 'error', 6]])
  })

  it('beside the stock it has room down to the base', async () => {
    // the tool at X10 to X30, the module around X-45 … X-15: no stock within 22 mm of it
    const stock = [60, 60, 20] as const
    const p = { at: [30, 30] as const, size: [14, 14] as const }
    const of = async (depth: number, nozzle: number) =>
      rows(
        (await milled({ stock, offset: [-60, 0], nozzle, pockets: [{ ...p, depth }] })).findings(),
      )
    expect(await of(8, 16)).toEqual([])
    // the tip at -19, the nozzle level with it: 1 over the base; then 1.5 under it
    expect(await of(19, 15)).toEqual([['moduleStock', 'warning', 1]])
    expect(await of(19, 12.5)).toEqual([['moduleStock', 'error', 3.5]])
  })
})

describe('other moves and setups', () => {
  it('a drilling cycle counts with the way to its hole at the retract height', () => {
    // 200 × 60, all cut 12 deep but for X90 to X110; holes at X20 and X180, the module on the beam
    const grid = new CutGrid(200, 60, 0.5)
    for (let k = 0; k < grid.h.length; k++)
      if (Math.abs(((k % grid.nu) + 0.5) * 0.5 - 100) > 10) grid.h[k] = -12
    const input = { planOperationId: 'op', setup: { rotation: 0 } } as PlanOperationInput
    const pose = { offset: [0, 0], above: -4, lowest: false } as const
    const watch = new ModuleWatch(grid, -20, input, pose)
    const drill = { kind: 'drill', cycle: 'simple', at: [180, 30], retract: 1, bottom: -3 }
    watch.see([20, 30, 5], { ...drill, feed: 100 } as unknown as Move, [180, 30, 1])
    // at Z-3 on the way, against the island at Z0; in the hole Z-7 over the floor at Z-12
    expect(watch.hit()).toMatchObject({ inside: true, nozzleZ: -3, top: 0, lift: 5 })
  })

  it('an arc counts along its bow, a rising move from its lower end', () => {
    // 200 × 100, all cut 12 deep but for an island of 4 × 4 around (100, 90)
    const watch = () => {
      const grid = new CutGrid(200, 100, 0.5)
      for (let k = 0; k < grid.h.length; k++) {
        const x = ((k % grid.nu) + 0.5) * 0.5
        const y = (Math.floor(k / grid.nu) + 0.5) * 0.5
        if (Math.abs(x - 100) > 2 || Math.abs(y - 90) > 2) grid.h[k] = -12
      }
      const input = { planOperationId: 'op', setup: { rotation: 0 } } as PlanOperationInput
      const pose = { offset: [0, 0], above: 0, lowest: false } as const
      return new ModuleWatch(grid, -20, input, pose)
    }
    // a half circle R40 from (60, 40) over (100, 80) to (140, 40): both ends 64 mm from the island
    const arc = watch()
    const bow = { kind: 'arc', to: [140, 40, -5], center: [100, 40], cw: true, feed: 100 }
    arc.see([60, 40, -5], bow as unknown as Move, [140, 40, -5])
    expect(arc.hit()).toMatchObject({ inside: true, nozzleZ: -5, top: 0, lift: 7 })
    // the straight way between the same ends is 50 mm off
    const line = watch()
    line.see(
      [60, 40, -5],
      { kind: 'line', to: [140, 40, -5], feed: 100 } as unknown as Move,
      [140, 40, -5],
    )
    expect(line.hit()).toBeUndefined()
    // from Z-5 far away up to Z5 over the island: at the move's lowest
    const rising = watch()
    rising.see([20, 90, -5], { kind: 'rapid', to: [100, 90, 5] } as unknown as Move, [100, 90, 5])
    expect(rising.hit()).toMatchObject({ inside: true, nozzleZ: -5, top: 0, lift: 7 })
  })

  it('a drilling cycle at its bottom', async () => {
    const p = await milled({ pockets: [], holes: [[150, 60]] })
    // a through hole in 20 mm: the point below the underside, the nozzle 6 above it
    const [f] = p.findings()
    const { nozzleZ, missing } = f!.params as Record<string, number>
    expect(f).toMatchObject({ rule: 'moduleStock', severity: 'error', params: { top: 0 } })
    expect(nozzleZ).toBeLessThan(-14)
    expect(missing).toBeCloseTo(2 - nozzleZ!, 6)
    expect([f!.params['x'], f!.params['y']]).toEqual([150, 60])
  })

  it('tiles: each has the statement of the setup it was made from', async () => {
    // longer than the 800 mm of travel
    const p = await milled({ stock: [1200, 120, 20], pockets: [ONE] })
    await p.off(true)
    await p.s.run('plan.setup.update', {
      planId: p.planId,
      setupId: p.setups()[0]!.id,
      tiling: {},
    })
    expect(p.setups().length).toBeGreaterThan(1)
    expect(new Set(p.setups().map((x) => x.moduleOff))).toEqual(new Set([true]))
  })

  // heavy: two plans of a tilted setup generated, 3–4 s alone
  it(
    'a tilted setup: a warning at most, against the stock box in its frame',
    { tags: ['heavy'] },
    async () => {
      const of = async (nozzle: string) => {
        const t = await tiltedPlan({
          laser: laserHead({
            offset: { x: len('-30'), y: len('0') },
            focusBelowNose: len('25'),
            focusDistance: len(nozzle),
          }),
        })
        const tilted = t.d.doc.plans[t.planId]!.setups.find((x) => x.plane !== undefined)!
        for (const x of t.d.doc.plans[t.planId]!.setups)
          for (const o of x.operations)
            await t.run('plan.operation.update', {
              planId: t.planId,
              planOperationId: o.id,
              stickout: '25',
            })
        const { jobId } = (await t.run('plan.toolpath.generate', { planId: t.planId })) as {
          jobId: string
        }
        expectOk(await t.d.job(jobId).unwrap().result)
        const all = expectOk(t.d.query('plan.warning.list', { planId: t.planId }, uiSource()))
        return (all.value as { warnings: PlanWarning[] }).warnings.filter(
          (w) => w.rule === 'moduleStock' && w.params['setupId'] === tilted.id,
        )
      }
      // the pocket 6 deep on the plane, the stock rising behind it: the nozzle 5 above the tip is in
      // the box, 60 above it is over everything
      const [f, ...more] = await of('5')
      expect(more).toEqual([])
      expect(f).toMatchObject({
        severity: 'warning',
        params: { nozzleZ: -1, inside: 1, tilted: 1 },
      })
      expect(Number(f!.params['top'])).toBeGreaterThan(0)
      expect(await of('60')).toEqual([])
    },
  )
})

describe('the module against the workholding', () => {
  /** A block on the stock's left half, under the module only. */
  const block = (top: string, x = '105') => ({
    kind: 'block',
    name: 'Stop',
    center: [x, '60'],
    length: '10',
    width: '10',
    bottom: '0',
    top,
  })

  it('meets a block the tool never comes near; the block is named', async () => {
    // the nozzle 13 over the tip at -8: at Z5
    const p = await milled({ pockets: [ONE], nozzle: 28, items: [block('12')] })
    const [f, ...more] = p.findings()
    expect(more).toEqual([])
    expect(f).toMatchObject({
      rule: 'moduleClamp',
      severity: 'error',
      params: { nozzleZ: 5, top: 12, missing: 9, neededStickout: 39, items: 'Stop' },
    })
    expect(f!.message).toContain('meets Stop with the tool at')
    expect(f!.message).toContain('; or move the item; or ')
    expectErrCode(await p.program(), 'plan.check')
  })

  it('clears a low one and one out of its way; close to one is a warning', async () => {
    const of = async (...items: object[]) =>
      rows((await milled({ pockets: [ONE], nozzle: 28, items })).findings())
    expect(await of(block('3'))).toEqual([])
    expect(await of(block('4'))).toEqual([['moduleClamp', 'warning', 1]])
    // the module's edge comes to X76 at the left (tool centre 143 − 45 − 20 = 78, less 2): the
    // block from X62 to X72 is clear, up to X77 it is close, up to X79 hit
    expect(await of(block('12', '67'))).toEqual([])
    expect(await of(block('12', '72'))).toEqual([['moduleClamp', 'warning', 9]])
    expect(await of(block('12', '74'))).toEqual([['moduleClamp', 'error', 9]])
  })

  it('an arc meets a block its ends are far from; just past its bow it does not', () => {
    // R40 from (60, 40) over (100, 80) to (140, 40); the module's edge comes to Y100, close to Y102
    const bow = { kind: 'arc', to: [140, 40, -5], center: [100, 40], cw: true, feed: 100 }
    const moves = [{ kind: 'rapid', to: [60, 40, -5] }, bow]
    const of = (y: number) => {
      const footprint = { kind: 'circle', center: [100, y + 1], radius: 1 } as const
      const [hit] = moduleClampHits(
        [
          {
            input: { planOperationId: 'op', setup: {} } as PlanOperationInput,
            toolpath: { passes: [{ kind: 'rough', moves }] } as unknown as Toolpath,
            pose: { offset: [0, 0], above: 0, lowest: false },
          },
        ],
        [{ itemId: 'post', footprint, zMin: 0, zMax: 5 }],
      )
      return hit === undefined ? undefined : [hit.inside, hit.lift]
    }
    expect(of(99.5)).toEqual([true, 12])
    expect(of(101.5)).toEqual([false, 12])
    expect(of(102.5)).toBeUndefined()
  })

  it('a moved work zero moves neither the module nor the block', async () => {
    const of = async (x: string) =>
      rows(
        (
          await milled({
            pockets: [ONE],
            nozzle: 28,
            zero: ['30', '-20'],
            items: [block('12', x)],
          })
        ).findings(),
      )
    expect(await of('67')).toEqual([])
    expect(await of('74')).toEqual([['moduleClamp', 'error', 9]])
  })

  it('a rapid at the clearance height counts: only the way between two pockets meets it', async () => {
    // at the pockets the module stays left of X44 and right of X96; the block is between, X65 to
    // X75. The nozzle hangs 14 below the tip and the travel is at Z14 (its top 12 + 2): at Z0
    const left = { ...ONE, at: [60, 60] as const }
    const right = { ...ONE, at: [170, 60] as const }
    const p = await milled({ pockets: [left, right], nozzle: 1, items: [block('12', '70')] })
    const clamps = p.findings().filter((f) => f.rule === 'moduleClamp')
    const ops = p.setups()[0]!.operations
    expect(clamps.map((f) => [f.planOperationId, f.severity, f.params['missing']])).toEqual([
      [ops[1]!.id, 'error', 14],
    ])
  })
})

describe('what is not measured', () => {
  it('no nozzle distance: one warning where the lowest nozzle would hit, else nothing', async () => {
    const two = [ONE, { ...ONE, at: [100, 60] as const }]
    const laser = { focusDistance: undefined } as never
    const p = await milled({ pockets: two, laser })
    expect(p.findings()).toEqual([
      expect.objectContaining({
        rule: 'moduleUnchecked',
        severity: 'warning',
        field: 'machine',
        params: {
          setupId: p.setups()[0]!.id,
          missing: 'focusDistance',
          // DF1407: the operations that would hit
          scope: expect.stringMatching(/^[0-9A-Z.]+$/),
        },
      }),
    ])
    expectOk(await p.program())
    // the focus itself 10 above the tip
    expect((await milled({ pockets: two, laser, nose: 20 })).findings()).toEqual([])
  })

  it('no offset or focus height: one info', async () => {
    const laser = { offset: undefined, focusBelowNose: undefined } as never
    const p = await milled({ pockets: [ONE], laser })
    expect(p.findings()).toEqual([
      expect.objectContaining({
        rule: 'moduleUnchecked',
        severity: 'info',
        params: expect.objectContaining({ missing: 'offset,focusBelowNose' }),
      }),
    ])
    expectOk(await p.program())
  })

  it('a machine without a laser head: no findings, and the program of one with the module off but for its line', async () => {
    const none = await milled({ pockets: [ONE], laser: null })
    expect(none.findings()).toEqual([])
    const text = withoutAppVersion(expectOk(await none.program()).text)
    // without a head the statement changes nothing
    await none.off(true)
    expect(withoutAppVersion(expectOk(await none.program()).text)).toBe(text)
    const head = await milled({ pockets: [ONE] })
    await head.off(true)
    const lines = withoutAppVersion(expectOk(await head.program()).text).split('\n')
    expect(lines).toContain('(Take the laser module off before milling)')
    expect(lines.filter((l) => !l.includes('Take the laser module off')).join('\n')).toBe(text)
  })
})

describe('the module taken off', () => {
  it('takes its findings away, keeps the toolpaths, and comes back', async () => {
    const p = await milled({ pockets: [ONE] })
    const hash = () =>
      expectOk(planOperationInputs(p.s.d.doc, p.planId, undefined, region2d))[0]!.inputHash
    const before = hash()
    await p.off(true)
    expect(p.setups()[0]!.moduleOff).toBe(true)
    expect(p.findings()).toEqual([])
    expect(hash()).toBe(before)
    expectOk(await p.program())
    await p.off(false)
    expect(p.setups()[0]).not.toHaveProperty('moduleOff')
    expect(rows(p.findings())).toEqual([['moduleStock', 'error', 4]])
    await p.s.undo()
    expect(p.setups()[0]!.moduleOff).toBe(true)
  })

  it('a check of the holder alone is not taken for one with the module', async () => {
    const p = await milled({ pockets: [ONE], holder: { preset: 'er11' } })
    await p.off(true)
    expect(p.findings()).toEqual([])
    await p.off(false)
    expect(rows(p.findings())).toEqual([['moduleStock', 'error', 4]])
  })

  it('a split setup keeps it; a merged one only when all had it', async () => {
    const p = await milled({ pockets: [ONE, { ...ONE, at: [100, 60] }] })
    await p.off(true)
    const [first] = p.setups()
    await p.s.run('plan.setup.split', {
      planId: p.planId,
      setupId: first!.id,
      planOperationIds: [first!.operations[1]!.id],
    })
    expect(p.setups().map((x) => x.moduleOff)).toEqual([true, true])
    const merge = () =>
      p.s.run('plan.setup.merge', { planId: p.planId, setupIds: p.setups().map((x) => x.id) })
    await merge()
    expect(p.setups().map((x) => x.moduleOff)).toEqual([true])
    await p.s.undo()
    await p.off(false, p.setups()[1]!.id)
    await merge()
    expect(p.setups().map((x) => x.moduleOff)).toEqual([undefined])
  })
})

describe('the oracle: the exported program against the findings', { tags: ['heavy'] }, () => {
  const A: Pocket = { at: [160, 85], size: [40, 26], depth: 9 }
  const B: Pocket = { at: [60, 40], size: [50, 34], depth: 6 }
  const C: Pocket = { at: [60, 40], size: [20, 20], depth: 13 }
  const low = { on: 'stock.bottom' }
  const clamp = {
    kind: 'block',
    name: 'Stop',
    center: ['20', '100'],
    length: '16',
    width: '12',
    bottom: '0',
    top: '9',
  }
  const CASES: Record<string, Case> = {
    plain: { pockets: [A, B, C] },
    'nozzle below the tip': { pockets: [A, B, C], nozzle: 11 },
    'just clear': { pockets: [A], stickout: 35 },
    'offset to the back right': { pockets: [A, B, C], offset: [38, 41], nozzle: 23 },
    'turned 90°': { pockets: [A, B, C], rotation: 90, offset: [-70, 12] },
    'turned 180°': { pockets: [A, C], rotation: 180, offset: [-80, 12] },
    flipped: { pockets: [A, B, C].map((p) => ({ ...p, ...low })), offset: [-70, 25] },
    'flipped and turned 270°': {
      pockets: [A, C].map((p) => ({ ...p, ...low })),
      rotation: 270,
      offset: [-66, -20],
    },
    inch: { pockets: [A, B, C], units: 'in', offset: [-60, 30] },
    'moved zero': { pockets: [A, C], zero: ['30', '20'], offset: [-70, 9] },
    'a clamp': { pockets: [B, C], nozzle: 27, offset: [-25, 45], items: [clamp] },
    'a clamp, turned, moved zero': {
      pockets: [B, C],
      nozzle: 27,
      offset: [-35, 20],
      rotation: 90,
      zero: ['10', '15'],
      items: [{ ...clamp, center: ['60', '70'] }],
    },
    'a cavity cleared before': {
      stock: [260, 180, 30],
      pockets: [
        { at: [130, 90], size: [150, 130], depth: 8 },
        { at: [140, 90], size: [60, 40], depth: 15 },
      ],
      offset: [-34, 0],
      nozzle: 25,
    },
    'a thin stock beside the module': {
      stock: [50, 50, 6],
      pockets: [{ at: [25, 25], size: [20, 20], depth: 5 }],
      offset: [-52, 0],
      nozzle: 14,
    },
  }

  it.each(Object.entries(CASES))('%s', async (_, c) => {
    const p = await milled(c)
    const findings = p.findings()
    // the same toolpaths, exported
    await p.off(true)
    const e = expectOk(await p.program())
    const turned = (c.rotation ?? 0) % 180 !== 0
    const [L, W, T] = p.size as [number, number, number]
    const [X, Y] = turned ? [W, L] : [L, W]
    const [zx, zy] = (c.zero ?? ['0', '0']).map(Number) as [number, number]
    const rises = moduleOracle({
      text: e.text,
      operations: e.operationLines,
      stock: { x: [-zx, X - zx], y: [-zy, Y - zy] },
      thickness: T,
      boxes: ((c.items ?? []) as (typeof clamp)[]).map((b) => ({
        x: [-0.5, 0.5].map((k) => Number(b.center[0]) + k * Number(b.length) - zx) as never,
        y: [-0.5, 0.5].map((k) => Number(b.center[1]) + k * Number(b.width) - zy) as never,
        top: Number(b.top),
      })),
      toolRadius: 3,
      module: { x: c.offset?.[0] ?? -45, y: c.offset?.[1] ?? 0, radius: 20 },
      above: (c.stickout ?? 30) - (c.nose ?? 45) + (c.nozzle ?? 21),
    })
    expect(rises.size).toBe(c.pockets.length)
    for (const [id, rise] of rises)
      for (const [kind, rule] of [
        ['stock', 'moduleStock'],
        ['boxes', 'moduleClamp'],
      ] as const) {
        // SF7: one finding per rule, exact for its worst operation, naming the others
        const one = findings.find((x) => x.rule === rule)
        const worst = one?.planOperationId === id
        const listed = String(one?.params['operations'] ?? '').split(',')
        const f = worst || listed.includes(id) ? one : undefined
        const { low: least, high: most } = rise[kind]
        const said =
          f === undefined ? -Infinity : worst ? Number(f.params['missing']) - 2 : Infinity
        // no miss: what the oracle sees is in the finding, a hit as an error
        if (least > 0.05) expect(f?.severity, `${id} ${rule} ${least}`).toBe('error')
        if (least > -1.95) expect(said).toBeGreaterThan(least - 0.05)
        // no false error: the oracle's upper bound goes into it too
        if (worst && f?.severity === 'error') expect(most, `${id} ${rule}`).toBeGreaterThan(0)
      }
  })

  it('the cases hold hits, near ones and clear operations', async () => {
    const seen = new Set<string>()
    for (const name of ['plain', 'just clear', 'a cavity cleared before', 'a clamp'] as const) {
      const p = await milled(CASES[name]!)
      const f = p.findings()
      for (const x of f) seen.add(`${x.rule} ${x.severity}`)
      if (f.length < p.setups()[0]!.operations.length) seen.add('clear')
    }
    expect([...seen].toSorted()).toEqual(
      expect.arrayContaining(['clear', 'moduleClamp error', 'moduleStock error']),
    )
  })
})
