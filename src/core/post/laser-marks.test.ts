// @module-tag heavy
// DF234 LZ4: the laser's part of a program. Doc: docs/architecture/grbl.md#laser-marks
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { len, num, rpm } from '../library/library.fixture'
import { laserPlan, type LaserPlan } from '../plan/laser-marks.fixture'
import { loadPlan } from '../plan/plan'
import { createToolpathCache } from '../toolpath/cache'
import { beamOf, playLaser } from './laser-check.fixture'
import { exportPlan } from './plan-export'
import { laserStretches } from '../run/laser-stretch'
import { fileOperations, programOperations } from '../run/operations'
import { programToolChanges } from './export'

const services = () => ({ workers: createInProcessWorkers(), toolpaths: createToolpathCache() })
const exportOf = (p: LaserPlan, opts: object = {}) =>
  exportPlan(p.s.d.doc, p.planId, services() as never, { setupId: p.setupId, ...opts })
const machineOf = (p: LaserPlan) => expectOk(loadPlan(p.s.d.doc, p.planId, 'test')).machine.unwrap()
const marker = (lines: readonly string[]) =>
  lines.findIndex((l) => l.startsWith('(DFYOM HEAD CHANGE 1'))
/** From the last cut's last line to the end. */
const laserPart = (lines: readonly string[]) => {
  const cut = lines.slice(0, marker(lines)).findLastIndex((l) => /^(G1 )?[XY]/.test(l))
  return lines.slice(cut).join('\n') + '\n'
}
const spot = (p: LaserPlan, at: [string, string], aid: object = {}) =>
  p.s.run('plan.aid.set', {
    planId: p.planId,
    setupId: p.setupId,
    aid: { kind: 'witnessMark', at, head: 'laser', ...aid },
  }) as Promise<{ planOperationIds: string[] }>
const setParams = async (p: LaserPlan, id: string, params: object) =>
  p.s.run('plan.operation.update', {
    planId: p.planId,
    planOperationId: id,
    passes: [{ params }],
  })

/** Two edge lines and a cross in two passes of its own power. */
async function lineAndCross(opts: Parameters<typeof laserPlan>[0] = {}) {
  const p = await laserPlan(opts)
  const { planOperationIds } = await spot(p, ['30', '10'], { markDiameter: '4' })
  await setParams(p, planOperationIds[0]!, {
    power: '25',
    speed: '600',
    passes: '2',
    zStepPerPass: '0.1',
  })
  return p
}

describe('laser marks in a program (DF234 LZ4)', () => {
  it('golden: lines and a cross at the beam’s offset, S scaled, dark links', async () => {
    const p = await lineAndCross()
    const e = expectOk(await exportOf(p))
    await expect(laserPart(e.lines)).toMatchFileSnapshot('__golden__/laser/laser-marks.nc')
    expect(beamOf(e.lines).violations).toEqual([])
  })

  it('golden: in inches on an M3/M5 spindle, the tool out first, 8 bit S', async () => {
    const p = await lineAndCross({
      machine: {
        programUnits: 'in',
        spindle: { control: 'gcode', maxSpeed: rpm('30000') },
      },
      laser: { control: { maxS: num('255'), minS: num('0') } },
      aid: { toolOut: true },
    })
    const e = expectOk(await exportOf(p))
    await expect(laserPart(e.lines)).toMatchFileSnapshot('__golden__/laser/laser-marks-inch.nc')
    const { strokes, violations } = beamOf(e.lines)
    expect(violations).toEqual([])
    expect([...new Set(strokes.map((s) => s.s))]).toEqual([153, 64])
  })

  it('the text: the beam draws exactly the marks, nothing else and nothing beside the stock', async () => {
    const p = await lineAndCross()
    const { strokes, violations } = beamOf(expectOk(await exportOf(p)).lines)
    expect(violations).toEqual([])
    // back from the spindle to the beam: X - 45, Y + 2
    const seen = strokes.map((s) => [
      ...[s.from, s.to].map((v) => [v[0] - 45, v[1] + 2]),
      s.s,
      s.feed,
      s.to[2],
    ])
    const cross = (z: number, back: boolean) => {
      const a = [
        [28, 10],
        [32, 10],
      ]
      const b = [
        [30, 8],
        [30, 12],
      ]
      return [a, b].map((l) => [...(back ? [...l].reverse() : l), 250, 600, z])
    }
    expect(seen).toHaveLength(6)
    expect(seen.slice(0, 2)).toEqual([
      [[10, 4], [10, 0], 600, 300, 14.5],
      [[90, 56], [90, 60], 600, 300, 14.5],
    ])
    expect(seen.slice(2)).toEqual(expect.arrayContaining([...cross(14.5, false)]))
    expect(new Set(seen.slice(2).map((x) => x[4]))).toEqual(new Set([14.5, 14.4]))
  })

  it('the virtual machine: power only in the marks, the energy of each is S / F per mm', async () => {
    const p = await lineAndCross()
    const e = expectOk(await exportOf(p))
    const segments = await playLaser(e.lines, machineOf(p))
    const lasered = segments.filter((s) => s.laser !== undefined)
    const lit = lasered.filter((s) => s.laser!.peak > 0)
    expect(lasered.length).toBeGreaterThan(lit.length)
    const { strokes } = beamOf(e.lines)
    // one executed segment per stroke of the text, at its own ends
    expect(
      lit.map((s) => [s.from, s.to].map((v) => v.map((c) => Math.round(c * 100) / 100))),
    ).toEqual(strokes.map((s) => [s.from, s.to]))
    for (const [i, s] of lit.entries()) {
      const { s: power, feed } = strokes[i]!
      expect(s.kind).toBe('feed')
      expect(s.from[2]).toBe(s.to[2])
      expect(s.laser).toMatchObject({ mode: 'M4', s: power })
      const mm = Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])
      expect((s.laser!.mean * (s.t1 - s.t0)) / 60_000 / mm).toBeCloseTo(power / feed, 2)
    }
    // dark: every rapid, Z move and wait
    expect(lasered.filter((s) => s.kind !== 'feed' && s.laser!.peak > 0)).toEqual([])
    expect(lasered.filter((s) => s.from[2] !== s.to[2] && s.laser!.peak > 0)).toEqual([])
    // and the laser head never mills: no feed below the laser's focus height
    expect(Math.min(...lasered.map((s) => s.to[2]))).toBeGreaterThan(14)
  })

  it('the milling before the marks is the program without them, byte for byte', async () => {
    const withMarks = expectOk(await exportOf(await laserPlan())).lines
    const without = expectOk(await exportOf(await laserPlan({ marks: false }))).lines
    // from the first move to the spindle's stop: then the laser's part lifts to its own travel
    const body = (lines: readonly string[]) =>
      lines.slice(
        lines.findIndex((l) => l.startsWith('G90 ')),
        lines.lastIndexOf('M5', marker(lines) < 0 ? lines.length : marker(lines)),
      )
    expect(body(withMarks).length).toBeGreaterThan(20)
    // but for the last tool's stickout, which the laser's focus counts from (DF945)
    expect(body(withMarks).some((l) => l.includes(' mm exact'))).toBe(true)
    expect(body(withMarks).map((l) => l.replace(' mm exact', ' mm'))).toEqual(body(without))
    expect(without.some((l) => /HEAD CHANGE|M4/.test(l))).toBe(false)
  })

  it('a spindle-only plan exports as before on a machine with a laser and without', async () => {
    const a = expectOk(await exportOf(await laserPlan({ marks: false })))
    const b = expectOk(await exportOf(await laserPlan({ marks: false, laser: null })))
    expect(a.lines).toEqual(b.lines)
  })
})

describe('what a laser program refuses (DF234 LZ4)', () => {
  const refused = async (p: LaserPlan, code: string, rule: string, opts: object = {}) => {
    const e = expectErrCode(await exportOf(p, opts), code as never)
    expect(e.issues?.map((i) => i.rule)).toContain(rule)
  }

  it.each([
    ['no laser head', { laser: null }, 'noHead'],
    ['an unset offset', { laser: { offset: undefined } }, 'unmeasured'],
    ['an unset focus height', { laser: { focusBelowNose: undefined } }, 'unmeasured'],
    ['no power and speed', { params: { passes: '1' } }, 'noParams'],
    ['the tool in the way', { stickout: '44' }, 'toolInTheWay'],
  ] as const)('%s', async (_, opts, rule) => {
    await refused(await laserPlan(opts), 'plan.check', rule)
  })

  it('the other setup still exports', async () => {
    const p = await laserPlan({ laser: { offset: undefined } })
    const e = expectOk(await exportOf(p, { setupId: p.plan().setups[1]!.id }))
    expect(e.lines.join('\n')).not.toMatch(/HEAD CHANGE|M4/)
  })

  it('an air pass: the laser would fire over the stock', async () => {
    await refused(await laserPlan(), 'run.airPass', 'airPassHead', { airPass: { height: 10 } })
  })

  it('a start at a mark: Z0 comes from the cut before', async () => {
    const p = await laserPlan()
    await refused(p, 'plan.check', 'laserStart', { resumeFrom: p.marks[0]! })
  })

  it('the other setup’s points and zero stay on the marks', async () => {
    const p = await laserPlan()
    const [, second] = p.plan().setups
    const point = second!.alignment![0]!.id
    const before = expectOk(await exportOf(p, { setupId: second!.id })).lines
    expect(before.join('\n')).toContain('Witness mark 1')
    await p.s.run('plan.setup.update', {
      planId: p.planId,
      setupId: second!.id,
      zero: { point },
    })
    const after = expectOk(await exportOf(p, { setupId: second!.id })).lines
    // a zero on the mark moves every X: never silently the stock's corner
    const firstX = (lines: readonly string[]) => lines.find((l) => /^(G0 )?X/.test(l))
    expect(firstX(after)).not.toBe(firstX(before))
  })

  it('the time estimate goes by the laser’s speed', async () => {
    const seconds = async (speed: string) =>
      expectOk(await exportOf(await laserPlan({ params: { power: '60', speed, passes: '1' } })))
        .stats.estimatedSeconds
    // two strokes of 4 mm: 24 s at 20 mm/min, 1.6 s at 300
    expect((await seconds('20')) - (await seconds('300'))).toBeCloseTo(22.4, 0)
  })

  it('a measured 0 is written as 0', async () => {
    const p = await laserPlan({ laser: { offset: { x: len('0'), y: len('0') } } })
    const { strokes } = beamOf(expectOk(await exportOf(p)).lines)
    expect(strokes[0]).toMatchObject({ from: [10, 4, 14.5], to: [10, 0, 14.5] })
  })
})

describe('a program with marks as Run reads it', () => {
  it('the marks are the laser’s, not the tool’s beside it; the planned stickout is said', async () => {
    const e = expectOk(await exportOf(await lineAndCross()))
    const seconds = new Float64Array(e.lines.length)
    const ops = programOperations(
      e.lines,
      {
        lineOps: e.lineOps,
        linePasses: e.linePasses,
        passes: e.passes as never,
        toolChanges: programToolChanges(e),
      },
      seconds,
    )
    expect(ops.filter((o) => o.laser !== undefined).map((o) => [o.label, o.tool])).toEqual([
      ['Witness mark 1', undefined],
      ['Witness mark 2', undefined],
      ['Witness mark 3', undefined],
    ])
    // and the same program as a file, read from its text
    for (const list of [ops, fileOperations(e.lines, seconds)]) {
      expect(list.flatMap((o) => o.laser ?? [])).toEqual(['IR 2 W', 'IR 2 W', 'IR 2 W'])
      const milled = list.filter((o) => o.laser === undefined)
      expect(milled.length).toBeGreaterThan(0)
      expect(milled.every((o) => o.tool !== undefined)).toBe(true)
    }
    expect(expectOk(laserStretches(e.lines))[0]!.planned).toEqual({ stickout: 30, tool: 'Flat 6' })
  })
})

describe('the text checker itself', () => {
  const run = (...body: string[]) =>
    beamOf(['(DFYOM HEAD CHANGE 1: laser x)', 'G21', 'G0 X0 Y0 Z5', ...body]).violations.map((v) =>
      v.replace(/^\d+ |:.*$/g, ''),
    )
  it.each([
    [['M4 S0', 'G1 X5 F300 S600', 'G0 Z9', 'M5'], 'power in a rapid'],
    [['M4 S0', 'G1 X5 F300 S600', 'G1 Z3 S600', 'M5'], 'power in a Z move'],
    [['M4 S600', 'M5'], 'power without a move'],
    [['M3 S0', 'M5'], 'constant power'],
    [['M4 S0', 'G1 X5 F300 S600'], 'the program ends with the output on'],
    [['$32=1'], 'setting in a file'],
  ])('%j: %s', (body, rule) => {
    expect(run(...body)).toContain(rule)
  })
})
