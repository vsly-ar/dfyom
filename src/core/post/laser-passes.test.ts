// @module-tag heavy
// DF234 LZ6: laser lines and fills in a program, and the split files for other senders.
// Docs: docs/modes/laser-passes.md, docs/architecture/grbl.md#split-files
import { describe, expect, it } from 'vitest'
import { fail, Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, num, rpm } from '../library/library.fixture'
import { laserWorkPlan, type LaserWorkPlan } from '../plan/laser-marks.fixture'
import { laserMarks } from '../plan/laser-marks'
import { loadPlan } from '../plan/plan'
import { headChanges } from './grbl/head-change'
import { focusRange, laserStretches } from '../run/laser-stretch'
import { createToolpathCache } from '../toolpath/cache'
import { beamOf, playLaser, type Stroke } from './laser-check.fixture'
import type { LaserSplit } from './laser-split'
import { exportPlan, type ExportFiles } from './plan-export'

const region2d = nodeRegion2d()
const services = () => ({
  region2d,
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  toolpaths: createToolpathCache(),
})
const exportOf = (p: LaserWorkPlan, opts: object = {}) =>
  exportPlan(p.s.d.doc, p.planId, services() as never, { setupId: p.topId, ...opts })
const laserPart = (lines: readonly string[]) =>
  `${lines.slice(lines.findIndex((l) => l.startsWith('(DFYOM HEAD CHANGE 1'))).join('\n')}\n`

const FILL = { type: 'laserFill', params: { laserPreset: 'Marks', lineInterval: '2' } }
const LINE = { type: 'laserLine', params: { laserPreset: 'Marks' } }

/** From the spindle back to the beam (its offset: X - 45, Y + 2). */
const beam = (s: Stroke) => [s.from, s.to].map((v) => [v[0] - 45, v[1] + 2] as const)

/** A fill beside its cut and a line instead of its cut. */
async function work(opts: Parameters<typeof laserWorkPlan>[0] = {}) {
  const p = await laserWorkPlan(opts)
  await p.passes('pocket1', {
    type: 'laserFill',
    params: { laserPreset: 'Marks', lineInterval: '4', outline: 'on' },
  })
  await p.passes('line1', { type: 'laserLine', params: { power: '25', speed: '600', passes: '3' } })
  return p
}

describe('laser lines and fills in a program (DF234 LZ6)', () => {
  it('golden: a fill with its outline on a pocket floor, a line in three passes', async () => {
    const e = expectOk(await exportOf(await work()))
    await expect(laserPart(e.lines)).toMatchFileSnapshot('__golden__/laser/laser-passes.nc')
    expect(beamOf(e.lines, { overscan: 1 }).violations).toEqual([])
    expect(headChanges(e.lines).isOk()).toBe(true)
  })

  it('golden: an outline of the profile and a fill at 45 degrees one way, in inches', async () => {
    const p = await laserWorkPlan({
      machine: {
        programUnits: 'in',
        spindle: { control: 'gcode', maxSpeed: rpm('30000') },
      },
      laser: { control: { maxS: num('255'), minS: num('0') } },
    })
    await p.passes('profile1', LINE)
    await p.passes('pocket1', {
      type: 'laserFill',
      params: {
        laserPreset: 'Marks',
        lineInterval: '5',
        angle: '45',
        overscan: '2.5',
        bothWays: 'off',
      },
    })
    const e = expectOk(await exportOf(p))
    await expect(laserPart(e.lines)).toMatchFileSnapshot('__golden__/laser/laser-passes-inch.nc')
    expect(beamOf(e.lines, { overscan: 2.5 }).violations).toEqual([])
  })

  it('the beam is on only where a stroke belongs', async () => {
    const p = await laserWorkPlan()
    for (const angle of ['0', '30', '90']) {
      await p.passes('pocket1', {
        type: 'laserFill',
        params: { laserPreset: 'Marks', lineInterval: '0.5', angle, overscan: '3' },
      })
      const { strokes, violations } = beamOf(expectOk(await exportOf(p)).lines, { overscan: 3 })
      expect(violations).toEqual([])
      // the 40 x 25 pocket with 4 mm corners at 50, 30, half the 0.1 mm spot inside
      let length = 0
      for (const s of strokes)
        for (const q of beam(s)) {
          const [x, y] = [Math.abs(q[0] - 50), Math.abs(q[1] - 30)]
          expect(x).toBeLessThanOrEqual(19.95 + 1e-3)
          expect(y).toBeLessThanOrEqual(12.45 + 1e-3)
          if (x > 16 && y > 8.5)
            expect(Math.hypot(x - 16, y - 8.5)).toBeLessThanOrEqual(3.95 + 2e-3)
        }
      for (const s of strokes) length += Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])
      // and all of it: area over interval
      const area = 39.9 * 24.9 - (4 - Math.PI) * 3.95 ** 2
      expect(Math.abs(length * 0.5 - area)).toBeLessThan(25)
    }
  })

  it('the virtual machine: full speed and full power over the whole of a fill’s line', async () => {
    const p = await laserWorkPlan()
    await p.passes('pocket1', FILL)
    const e = expectOk(await exportOf(p))
    const machine = expectOk(loadPlan(p.s.d.doc, p.planId, 'test')).machine.unwrap()
    const segments = (await playLaser(e.lines, machine)).filter((s) => s.laser !== undefined)
    const lit = segments.filter((s) => s.laser!.peak > 0)
    const { strokes } = beamOf(e.lines, { overscan: 1 })
    expect(lit).toHaveLength(strokes.length)
    for (const s of lit) {
      expect([s.kind, s.from[2]]).toEqual(['feed', s.to[2]])
      // the overscan takes the ramps: the beam never burns at less than the speed of the program
      const mm = Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])
      expect(mm / (s.t1 - s.t0) / (300 / 60_000)).toBeCloseTo(1, 1)
    }
    // dark feeds: the same plane, beside the lines
    const dark = segments.filter((s) => s.kind === 'feed' && s.laser!.peak === 0)
    expect(dark).toHaveLength(2 * strokes.length)
  })

  it('Run finds the strokes of a laser pass: frame, focus check and test fire use them', async () => {
    const e = expectOk(await exportOf(await work()))
    const [stretch] = laserStretches(e.lines)
    const { strokes } = beamOf(e.lines, { overscan: 1 })
    const of = (k: 0 | 1) => strokes.flatMap((s) => [s.from[k], s.to[k]])
    // the frame goes round the strokes, not round the dark runs beside them
    const rect = stretch!.rect!
    for (const k of [0, 1] as const) {
      expect(Math.min(...rect.map((q) => q[k]))).toBeCloseTo(Math.min(...of(k)), 3)
      expect(Math.max(...rect.map((q) => q[k]))).toBeCloseTo(Math.max(...of(k)), 3)
    }
    expect(stretch!.first).toMatchObject({ at: strokes[0]!.from.slice(0, 2), s: 250, feed: 600 })
  })

  it('DF830: with the nozzle height entered the focus steps still have their room', async () => {
    // the nozzle 25 mm over its focus passes the stock at the focus height itself
    const p = await work({ laser: { focusDistance: len('25') } })
    // mounted, it would meet the stock beside the outline (DF832)
    await p.s.run('plan.setup.update', { planId: p.planId, setupId: p.topId, moduleOff: true })
    const [stretch] = expectOk(laserStretches(expectOk(await exportOf(p)).lines))
    expect(stretch!.focusZ).toBeDefined()
    expect(focusRange(stretch!)!.max).toBeCloseTo(2)
  })

  it('a refused laser pass refuses the program', async () => {
    const p = await laserWorkPlan({ laser: { offset: undefined } })
    await p.passes('line1', LINE)
    const e = await exportOf(p)
    expect(e.isErr() && e.unwrapErr().issues.map((i) => i.rule)).toEqual(['unmeasured'])
  })

  it('the overscan needs room in the travel: too much of it refuses the program', async () => {
    // the stock is 100 mm long and the beam 45 mm beside the spindle: the fill fits, its run-up not
    const p = await laserWorkPlan({
      machine: { travel: { x: len('125'), y: len('100'), z: len('100') } },
    })
    const fill = (overscan: string) =>
      p.passes('pocket1', { type: 'laserFill', params: { ...FILL.params, overscan } })
    await fill('1')
    expectOk(await exportOf(p))
    await fill('40')
    const e = await exportOf(p)
    expect(e.isErr() && e.unwrapErr().issues.map((i) => i.rule)).toEqual(['travel'])
  })

  it('no start at a laser pass', async () => {
    const p = await work()
    const pass = p.plan().setups[1]!.passes.find((x) => x.type === 'laserLine')!
    const e = await exportOf(p, { resumeFrom: pass.id })
    expect(e.isErr() && e.unwrapErr().issues[0]!.rule).toBe('laserStart')
  })
})

describe('the split files (DF792)', () => {
  const split = async (opts: Parameters<typeof laserWorkPlan>[0] = {}) =>
    expectOk(await exportOf(await work(opts), { split: true })).split as Required<LaserSplit>

  it('two programs: neither has a head change, the milling never fires, the laser never mills', async () => {
    const { milling, laser } = await split()
    for (const f of [milling, laser]) {
      expect(f.text).not.toMatch(/HEAD CHANGE/)
      expect(f.lines.filter((l) => l.startsWith('$'))).toEqual([])
      expect(f.lines.slice(-1)).toEqual(['M30'])
    }
    expect(milling.text).not.toMatch(/M4|laser/i)
    expect(laser.text).not.toMatch(/M3\b/)
    const { strokes, violations } = beamOf(laser.lines, { overscan: 1, laserFile: true })
    expect(violations).toEqual([])
    const whole = expectOk(await exportOf(await work()))
    // the same strokes as the one program
    expect(strokes).toEqual(beamOf(whole.lines, { overscan: 1 }).strokes)
  })

  it('golden: the laser file says what to send before and after', async () => {
    const { laser } = await split({
      machine: { spindle: { control: 'gcode', maxSpeed: rpm('29300'), minSpeed: rpm('2930') } },
    })
    const end = laser.lines.findIndex((l) => l.startsWith('(Laser '))
    await expect(`${laser.lines.slice(0, end).join('\n')}\n`).toMatchFileSnapshot(
      '__golden__/laser/laser-file-header.nc',
    )
    expect(laser.before).toEqual(['$32=1', '$30=1000', '$31=0'])
    expect(laser.after).toEqual(['$30=29300', '$31=2930', '$32=0'])
  })

  it('a manual spindle: its range is the operator’s to note', async () => {
    const { laser } = await split({
      machine: { spindle: { control: 'manual', maxSpeed: rpm('30000') } },
    })
    expect(laser.after).toEqual(['$32=0'])
    expect(laser.text).toContain('(Note your $30 and $31 first)')
  })

  it('the tool out is the laser file’s first instruction, not a stop of the milling file', async () => {
    const p = await work()
    await p.passes('line1', { type: 'laserLine', params: { toolOut: 'on' } })
    const { milling, laser } = expectOk(await exportOf(p, { split: true })).split!
    expect(milling!.text).not.toContain('Take the tool out')
    expect(laser.text).toContain('(Take the tool out for the laser, do not touch Z0)')
  })

  it('a module taken off for the milling (DF832) is mounted again before the laser', async () => {
    const OFF = '(Take the laser module off before milling)'
    const ON = 'Supply off, mount laser, check focus, keep Z0'
    for (const toolOut of ['off', 'on']) {
      const p = await work()
      await p.passes('line1', { type: 'laserLine', params: { toolOut } })
      const mounted = expectOk(await exportOf(p)).lines
      await p.s.run('plan.setup.update', { planId: p.planId, setupId: p.topId, moduleOff: true })
      const { lines, split } = expectOk(await exportOf(p, { split: true }))
      const at = (f: (l: string) => boolean) => lines.findIndex(f)
      expect(lines).toContain(OFF)
      expect(lines.filter((l) => l.startsWith('M0') && l.endsWith(ON))).toHaveLength(1)
      // the stop: after the last cut and the stop for the tool, before the head change, up first
      const stop = at((l) => l.startsWith('M0') && l.includes(ON))
      const head = at((l) => l.startsWith('(DFYOM HEAD CHANGE 1'))
      const tool = at((l) => l.startsWith('M0') && l.includes('Take the tool out'))
      expect(stop).toBeGreaterThan(toolOut === 'on' ? tool : 0)
      expect(tool > 0).toBe(toolOut === 'on')
      expect(head).toBeGreaterThan(stop)
      expect(lines.slice(stop, head).filter((l) => /^(G[01] )?[XY]/.test(l))).toEqual([])
      expect(lines.findLastIndex((l, i) => i < stop && /^M5/.test(l))).toBeGreaterThan(0)
      // the beam draws the same
      expect(beamOf(lines, { overscan: 1 })).toEqual(beamOf(mounted, { overscan: 1 }))
      // split: each file says its own part of it
      expect(split!.milling!.text).toContain(OFF)
      expect(split!.milling!.text).not.toContain(ON)
      expect(split!.milling!.text).not.toContain('Take the tool out')
      expect(split!.laser.text).toContain(`(${ON})`)
      expect(split!.laser.text).not.toContain(OFF)
      expect(split!.laser.text.includes('Take the tool out')).toBe(toolOut === 'on')
      for (const l of [...lines, ...split!.laser.lines]) expect(l.length).toBeLessThan(81)
    }
  })

  it('Z0 is where the last tool took it: the same heights as the one program', async () => {
    const { laser } = await split()
    expect(laser.text).toContain('(Z0 stays as the last tool took it: on Facing 1 floor)')
    expect(laser.lines).toContain('Z15')
  })

  // the module may hang below the tool's tip, and may be mounted only after the milling
  const CASES = ['mm', 'in'].flatMap((units) =>
    [undefined, '12', '25'].flatMap((nozzle) =>
      ['off', 'on'].map((toolOut) => ({ units, nozzle, toolOut })),
    ),
  )
  const heightsOf = async ({ units, nozzle, toolOut }: (typeof CASES)[number]) => {
    const p = await work({
      machine: { programUnits: units },
      laser: nozzle === undefined ? {} : { focusDistance: len(nozzle) },
    })
    await p.passes('line1', { type: 'laserLine', params: { toolOut } })
    // mounted, it would meet the stock beside the outline (DF832)
    if (nozzle !== undefined)
      await p.s.run('plan.setup.update', { planId: p.planId, setupId: p.topId, moduleOff: true })
    const marks = [...laserMarks(expectOk(loadPlan(p.s.d.doc, p.planId, 'test')), region2d)]
    const travel = Math.max(...marks.map(([, m]) => m.mark.unwrap().travelZ))
    const unit = units === 'in' ? 25.4 : 1
    /** The work heights (mm) the lines move to (not `G53`: the machine's own, up). */
    const heights = (lines: readonly string[]) =>
      lines.flatMap((l) => {
        const z = /^[^(;]*Z(-?[\d.]+)/.exec(l)
        return z === null || l.startsWith('G53') ? [] : [Number(z[1]) * unit]
      })
    return { e: expectOk(await exportOf(p, { split: true })), travel: travel - 2e-3, heights }
  }
  const XY = /^(G[01] )?[XY]/

  it.each(CASES)(
    'the laser file is never below the travel height beside its work: $units, nozzle $nozzle, tool out $toolOut',
    async (c) => {
      const { e, travel, heights } = await heightsOf(c)
      const { lines } = e.split!.laser
      const before = heights(
        lines.slice(
          0,
          lines.findIndex((l) => XY.test(l)),
        ),
      )
      const after = heights(lines.slice(lines.findLastIndex((l) => XY.test(l)) + 1))
      expect(before.length).toBeGreaterThan(0)
      expect(after.length).toBeGreaterThan(0)
      expect(Math.min(...before, ...after)).toBeGreaterThanOrEqual(travel)
    },
  )

  it.each(CASES)(
    'nor is the one program, from the stop for the tool on: $units, nozzle $nozzle, tool out $toolOut',
    async (c) => {
      const { e, travel, heights } = await heightsOf(c)
      const head = e.lines.findIndex((l) => l.startsWith('(DFYOM HEAD CHANGE 1'))
      const stop = e.lines.findLastIndex((l, i) => i < head && l.startsWith('M0'))
      const from = c.toolOut === 'on' ? stop : head
      const rest = e.lines.slice(from)
      const before = heights(
        rest.slice(
          0,
          rest.findIndex((l) => XY.test(l)),
        ),
      )
      const after = heights(rest.slice(rest.findLastIndex((l) => XY.test(l)) + 1))
      expect(before.length).toBeGreaterThan(0)
      expect(Math.min(...before, ...after)).toBeGreaterThanOrEqual(travel)
    },
  )
})

describe('plan.export with laser work (DF792)', () => {
  const written = new Map<string, string>()
  const files: ExportFiles = {
    async write(target, text, o) {
      if (!o.confirm && [target, ...(o.free ?? [])].some((f) => written.has(f)))
        return fail('input.malformed', 'exists', { issues: [] })
      written.set(target, text)
      return Ok({ filePath: target })
    },
  }
  const run = (p: LaserWorkPlan, args: object = {}) =>
    p.s.run('plan.export', {
      planId: p.planId,
      setupId: p.topId,
      target: '/out/lid.nc',
      ...args,
    }) as Promise<{ filePath: string; lines: number; laserFile?: Record<string, unknown> }>

  it('writes the milling and the laser’s file, never one program another sender would run', async () => {
    written.clear()
    const p = await work({ services: { ...services(), exportFiles: files } as never })
    const r = await run(p)
    expect([...written.keys()]).toEqual(['/out/lid.nc', '/out/lid-laser.nc'])
    expect(r.filePath).toBe('/out/lid.nc')
    expect(r.laserFile).toMatchObject({
      filePath: '/out/lid-laser.nc',
      sendBefore: ['$32=1', '$30=1000', '$31=0'],
    })
    for (const text of written.values()) expect(text).not.toContain('HEAD CHANGE')
    expect(r.lines).toBe(written.get('/out/lid.nc')!.trimEnd().split('\n').length)
  })

  it('a laser file already there refuses both', async () => {
    written.clear()
    written.set('/out/lid-laser.nc', 'old')
    const p = await work({ services: { ...services(), exportFiles: files } as never })
    await p.s.fail(
      'plan.export',
      { planId: p.planId, setupId: p.topId, target: '/out/lid.nc' },
      'input.malformed',
    )
    expect([...written]).toEqual([['/out/lid-laser.nc', 'old']])
    await run(p, { confirm: true })
    expect(written.get('/out/lid-laser.nc')).toContain('LASER FILE')
  })

  it('without laser work there is one file, as before', async () => {
    written.clear()
    const p = await laserWorkPlan({ services: { ...services(), exportFiles: files } as never })
    const r = await run(p)
    expect([...written.keys()]).toEqual(['/out/lid.nc'])
    expect(r.laserFile).toBeUndefined()
    expect(expectOk(await exportOf(p)).text.length).toBe(written.get('/out/lid.nc')!.length)
  })
})
