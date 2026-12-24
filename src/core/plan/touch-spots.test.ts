// DF1359 b: perlage by touch spots, read off the exported program: down, dwell, up, never a rapid
// into the material, on the grid asked for; its limits; its time and its resume points.
// Doc: docs/modes/surface-finish.md#touch-spots
import { describe, expect, it } from 'vitest'
import { expectErrCode } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import type { PlanExport } from '../post/plan-export'
import { resumeFindings, resumeLineOf, resumePoints, scanProgram } from '../run/recovery'
import { addMachine, addVBit } from './tiling-oracle.testing'
import { Field, motions, rect, skinSheet, type SkinSheet } from './skin.fixture'

const FACE = 0.5
const passes = (s: SkinSheet) => s.plan(s.planId).setups.flatMap((v) => v.passes)
const finishPass = (s: SkinSheet) => passes(s).find((p) => p.type === 'perlee')!
const edit = (s: SkinSheet, params: object) =>
  s.run('plan.operation.update', {
    planId: s.planId,
    planOperationId: finishPass(s).targets[0]!.op,
    passes: [{ type: 'perlee', params }],
  })
const diameter = (s: SkinSheet): number => {
  const copy = s.plan(s.planId).snapshots.find((x) => x.id === finishPass(s).tool)
  return copy?.kind === 'tool' ? Number.parseFloat(copy.values.diameter.source) : Number.NaN
}
const strategy = (s: SkinSheet) =>
  (
    s.query('plan.operation.list', { planId: s.planId }) as {
      operations: { id: string; strategy: Record<string, number | string> }[]
    }
  ).operations.find((o) => o.id.endsWith('_perlee'))!.strategy
const rules = (s: SkinSheet) =>
  s
    .findings()
    .filter((w) => w.field?.startsWith('passes.perlee.') === true)
    .map((w) => `${w.severity} ${String(w.rule)}`)

/** A faced sheet, touch spots on `size` of it. */
async function touched(params: object = {}, size: readonly [number, number] = [60, 40]) {
  const s = await skinSheet()
  await s.run('design.facing.add', { partId: s.partId, depth: `${FACE} mm` })
  await s.run('design.surfaceFinish.add', {
    partId: s.partId,
    on: 'facing1.floor',
    shape: rect([100, 60], ...size),
  })
  await s.planIt()
  await edit(s, { spotMotion: 'touch', ...params })
  return s
}

/** The lines of the program that dwell in the material. */
const dwells = ({ lines }: Pick<PlanExport, 'lines'>) =>
  scanProgram(lines).filter((l) => l.dwell === true && (l.start[2] ?? 1) < -FACE)

describe('touch spots (DF1359)', () => {
  it('goes straight down, waits, and lifts just clear; no rapid enters the material', async () => {
    const s = await touched()
    const D = diameter(s)
    expect(strategy(s)).toMatchObject({
      spotMotion: 'touch',
      depthMax: 0.02,
      spot: D,
      pitch: D / 2,
      dwell: 0.3,
    })
    const program = await s.program()
    const at = dwells(program)
    expect(at.length).toBeGreaterThan(100)
    const field = new Field(0.5)
    const byLine = new Map(motions(program.lines).map((m) => [m.line, m]))
    let entered = 0
    // the whole program through the sheet: what each rapid lowers
    for (const m of byLine.values()) {
      const n = field.cut(m, D / 2)
      if (m.rapid) entered += n
    }
    expect(entered).toBe(0)
    for (const d of at) {
      const k = d.line - 1
      expect(program.lines[k]).toBe('G4 P0.3')
      const [down, up] = [byLine.get(k - 1)!, byLine.get(k + 1)!]
      const over = byLine.get(k + 2)
      expect(down.rapid).toBe(false)
      expect(up.rapid).toBe(true)
      const [a, b] = [down.points[0]!, down.points.at(-1)!]
      expect(b[2]).toBeCloseTo(-FACE - 0.02, 6)
      expect(a[2]).toBeCloseTo(-FACE + 0.5, 6)
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeCloseTo(0, 6)
      const top = up.points.at(-1)!
      expect(top.slice(0, 2)).toEqual(b.slice(0, 2))
      expect(top[2]).toBeGreaterThan(-FACE)
      // (the last one ends the operation)
      if (d !== at.at(-1)) expect(over?.rapid).toBe(true)
    }
    // every spot lies whole on the shape, and the face below it is 0.02 mm lower, no more
    for (const { start } of at) {
      expect(Math.abs(start[0]! - 100)).toBeLessThanOrEqual(30 - D / 2 + 1e-3)
      expect(Math.abs(start[1]! - 60)).toBeLessThanOrEqual(20 - D / 2 + 1e-3)
    }
    const inside = [...field.z].filter((z) => Math.abs(z + FACE + 0.02) < 1e-6).length
    expect(inside * 0.25).toBeGreaterThan(0.8 * 60 * 40)
    expect(Math.min(...field.z)).toBeCloseTo(-FACE - 0.02, 6)
  })

  it('has rows shifted by half a pitch, each cut the same way', async () => {
    const s = await touched({ pitch: '5 mm' })
    const at = dwells(await s.program()).map((l) => l.start as readonly [number, number, number])
    const rows = [...new Set(at.map((p) => p[1]))]
    expect(rows.length).toBeGreaterThan(3)
    const firsts = rows.map((y) => {
      const x = at.filter((p) => p[1] === y).map((p) => p[0])
      expect(x).toEqual([...x].sort((a, b) => a - b))
      x.slice(1).forEach((v, k) => expect(v - x[k]!).toBeCloseTo(5, 3))
      return x[0]!
    })
    rows.slice(1).forEach((y, k) => expect(Math.abs(y - rows[k]!)).toBeCloseTo(5, 3))
    firsts.slice(1).forEach((x, k) => expect(Math.abs(x - firsts[k]!) % 5).toBeCloseTo(2.5, 3))
  })

  it('no dwell, no G4; the longer one is in the time', async () => {
    const s = await touched({ dwell: '0' })
    const none = await s.program()
    expect(dwells(none)).toEqual([])
    const spots = motions(none.lines).filter(
      (m) => !m.rapid && Math.abs(m.points.at(-1)![2] + FACE + 0.02) < 1e-6,
    ).length
    await edit(s, { dwell: '1' })
    const long = await s.program()
    expect(dwells(long)).toHaveLength(spots)
    expect(long.stats.estimatedSeconds - none.stats.estimatedSeconds).toBeCloseTo(spots, 3)
  })

  it('a change of Spot brings that kind’s own depth and pitch, but not over entered ones', async () => {
    const s = await touched()
    const D = diameter(s)
    await edit(s, { spotMotion: 'swirl', depthMax: '0.08 mm', pitch: '4 mm' })
    expect(strategy(s)).toMatchObject({ depthMax: 0.08, pitch: 4, spot: 2 * D })
    expect(strategy(s)['spotMotion']).toBeUndefined()
    await edit(s, { spotMotion: 'touch', pitch: '2.5 mm' })
    expect(strategy(s)).toMatchObject({ depthMax: 0.02, pitch: 2.5, spot: D })
    await edit(s, { spotMotion: null })
    expect(strategy(s)).toMatchObject({ depthMax: 0.05, pitch: D, spot: 2 * D })
  })

  it('its limits, one finding on the depth at a time', async () => {
    const s = await touched()
    const D = diameter(s)
    expect(rules(s)).toEqual(['info touchZ'])
    await edit(s, { depthMax: '0.06 mm' })
    expect(rules(s)).toEqual(['error touchDepth'])
    // over the hollow of the end at 1°
    const hollow = (D / 2) * Math.tan(Math.PI / 180)
    await edit(s, { depthMax: '0.05 mm' })
    expect(rules(s)).toEqual([hollow < 0.05 ? 'warning touchCentre' : 'info touchZ'])
    await edit(s, { depthMax: null, pitch: `${0.29 * D} mm` })
    expect(rules(s)).toEqual(['info touchZ', 'error decorPitch'])
    await edit(s, { pitch: `${1.1 * D} mm` })
    expect(rules(s)).toEqual(['info touchZ', 'warning decorGap'])
    const r = await s.d.dispatch(
      'plan.operation.update' as never,
      {
        planId: s.planId,
        planOperationId: finishPass(s).targets[0]!.op,
        passes: [{ type: 'perlee', params: { dwell: '3' } }],
      } as never,
      uiSource(),
    )
    expect(expectErrCode(r, 'input.malformed').issues.map((i) => i.rule)).toEqual(['range'])
  })

  it('in tiles each spot is made once, by one of them', async () => {
    const s = await skinSheet()
    // (the tile marks' tool)
    await addVBit(s)
    await s.run('design.facing.add', { partId: s.partId, depth: `${FACE} mm` })
    await s.run('design.surfaceFinish.add', { partId: s.partId, on: 'facing1.floor' })
    const spots = async (args: object, tiled: boolean) => {
      await s.planIt(args)
      await edit(s, { spotMotion: 'touch', pitch: '5 mm' })
      const [first] = s.plan(s.planId).setups
      if (tiled)
        await s.run('plan.setup.update', {
          planId: s.planId,
          setupId: first!.id,
          tiling: { overlap: '50 mm' },
        })
      const counts: number[] = []
      for (const { id } of s.plan(s.planId).setups)
        // (a later tile has its own work zero, so by the text)
        counts.push((await s.program({ setupId: id })).lines.filter((l) => l === 'G4 P0.3').length)
      return counts
    }
    const [whole] = await spots({}, false)
    const tiles = await spots(
      { machineLibraryItemId: await addMachine(s, { x: '120', y: '300' }) },
      true,
    )

    expect(tiles.length).toBeGreaterThan(1)
    for (const n of tiles) expect(n).toBeGreaterThan(0)
    expect(tiles.reduce((a, b) => a + b, 0)).toBe(whole)
  })

  it('a start at a dwell goes back to its plunge; each spot is a resume point', async () => {
    const s = await touched()
    const program = await s.program()
    const scan = scanProgram(program.lines, program)
    const points = new Set(resumePoints(scan).map((p) => p.line))
    const at = dwells(program)
    // (the first spot's start is its approach)
    for (const d of at.slice(1)) {
      expect(points.has(d.line)).toBe(false)
      // (the rapid down to it, right before the plunge)
      expect(points.has(d.line - 2)).toBe(true)
      expect(resumeLineOf(scan, d.line)).toBe(d.line - 1)
    }
    const mid = at[50]!
    expect(resumeFindings(scan, mid.line).map((f) => f.rule)).toEqual(
      resumeFindings(scan, mid.line - 1).map((f) => f.rule),
    )
    expect(resumeFindings(scan, mid.line).map((f) => f.rule)).not.toContain('inMaterial')
    // the spin-up's dwell is a start like any other line
    const spin = scanProgram(['G21 G90', 'G0 X1 Y1 Z5', 'M3 S9000', 'G4 P3', 'G1 Z-1 F100'])
    expect(spin[3]!.dwell).toBe(true)
    expect(resumeLineOf(spin, 4)).toBe(4)
  })
})
