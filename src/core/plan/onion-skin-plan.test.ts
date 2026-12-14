// Onion skin through the plan (docs/modes/onion-skin.md): a sheet of parts planned, generated
// behind the worker's zod schemas and exported, then read back from the program's text alone
// (skin.fixture.ts): nothing before the skin pass goes below the skins' tops, the skin pass comes
// last after its pause, every part comes free whole and the tool never meets one that is loose.
import { beforeAll, describe, expect, it } from 'vitest'
import type { PlanExport } from '../post/plan-export'
import { streamProgram } from '../run/grbl/sender.fixture'
import { loadPlan } from './plan'
import { opsOf } from './plan.fixture'
import {
  motions,
  SHEET,
  skinPauseLine,
  skinSheet,
  sweepProgram,
  type SkinSheet,
} from './skin.fixture'

const SKIN = -SHEET.thickness + 0.3

/** Three parts, one with an opening and a pocket: the largest first in the design. */
async function sheet(extra: object = {}): Promise<SkinSheet> {
  const s = await skinSheet()
  await s.outline([130, 60], 80, 60, extra)
  await s.outline([130, 60], 30, 20, { side: 'inside', ...extra })
  await s.outline([35, 35], 40, 30, extra)
  await s.outline([35, 85], 24, 24, extra)
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'circle', center: ['105 mm', '60 mm'], diameter: '12 mm' },
    depth: '2 mm',
  })
  return s
}

const passesOf = (s: SkinSheet) => s.plan(s.planId).setups[0]!.passes
const skinPass = (s: SkinSheet) => passesOf(s).find((p) => p.type === 'skin')!

describe('a sheet of skinned parts', () => {
  let s: SkinSheet
  let e: PlanExport
  beforeAll(async () => {
    s = await sheet()
    await s.planIt()
    e = await s.program()
  })

  it('has one skin pass, last, its parts by area: an opening before its part', () => {
    const passes = passesOf(s)
    expect(passes.filter((p) => p.type === 'skin')).toHaveLength(1)
    expect(passes.at(-1)!.type).toBe('skin')
    const byId = new Map(opsOf(s.plan(s.planId)).map((o) => [o.id, o.designOperationIds[0]]))
    expect(skinPass(s).targets.map((t) => byId.get(t.op))).toEqual([
      'profile4', // 24 × 24
      'profile2', // 30 × 20, the opening: 600 mm² < 24 × 24 + the slot
      'profile3',
      'profile1',
    ])
  })

  it('has no error, says the parts come loose and nothing of loose pieces', () => {
    expect(s.findings().filter((w) => w.severity === 'error')).toEqual([])
    const loose = s.findings('plan.skinLoose')
    expect(loose).toHaveLength(1)
    expect(loose[0]!.params).toMatchObject({ parts: 4 })
    expect(s.findings('plan.loosePiece')).toEqual([])
    expect(s.findings('plan.skinByHand')).toEqual([])
  })

  it('says once what the profile’s feeds do in both its cut and its skin’s', async () => {
    const t = await skinSheet()
    await t.outline([50, 60], 50, 40)
    await t.planIt()
    const op = opsOf(t.plan(t.planId))[0]!
    const pass = passesOf(t).find((p) => p.type === 'profile')!
    await t.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: op.id,
      passes: [{ id: pass.id, feeds: { overrides: { feedRate: '4000 mm/min' } } }],
    })
    const high = () => t.findings().filter((w) => /[cC]hip/.test(w.message))
    expect(high().map((w) => w.planOperationId)).toEqual([op.id])
    // feeds of its own are its own finding
    await t.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: op.id,
      passes: [{ id: skinPass(t).id, feeds: { overrides: { feedRate: '4500 mm/min' } } }],
    })
    expect(high().map((w) => w.field)).toEqual([high()[0]!.field, 'passes.skin.feedRate'])
  })

  it('goes nowhere below the skins before the pause, and through after it', () => {
    const pause = skinPauseLine(e.lines)
    expect(pause).toBeGreaterThan(0)
    expect(e.lines.filter((l) => l.includes('Skin pass next'))).toHaveLength(2) // comment and M0
    const all = motions(e.lines)
    const low = (ms: typeof all) => Math.min(...ms.flatMap((m) => m.points.map((p) => p[2])))
    expect(low(all.filter((m) => m.line < pause))).toBeCloseTo(SKIN, 6)
    expect(low(all.filter((m) => m.line > pause))).toBeLessThan(-SHEET.thickness)
    // spindle off and up at the pause, on again before the next feed
    const before = e.lines.slice(0, pause)
    expect(before.findLastIndex((l) => l === 'M5')).toBeGreaterThan(
      before.findLastIndex((l) => l.startsWith('M3')),
    )
    const after = e.lines.slice(pause + 1)
    const spin = after.findIndex((l) => l.startsWith('M3'))
    const feed = after.findIndex((l) => /^G[123]\b/.test(l))
    expect(spin).toBeGreaterThanOrEqual(0)
    expect(spin).toBeLessThan(feed)
  })

  it('leaves one sheet before the skin pass; after it each part is free, whole and untouched', () => {
    const r = sweepProgram(e.lines, skinPauseLine(e.lines), SKIN)
    expect(r.before).toHaveLength(1)
    expect(r.overLoose).toEqual([])
    // three parts, the opening's offcut and the frame
    expect(r.after).toHaveLength(5)
    const { field } = r
    // walk the designed parts: whole inside, gone around them
    const whole = (cx: number, cy: number, l: number, w: number) => {
      for (let x = cx - l / 2 + 0.75; x < cx + l / 2 - 0.5; x += 0.5) {
        expect(field.at(x, cy - w / 2 + 0.75)).toBe(0)
        expect(field.at(x, cy + w / 2 - 0.75)).toBe(0)
        expect(field.at(x, cy - w / 2 - 3)).toBeLessThanOrEqual(-SHEET.thickness)
        expect(field.at(x, cy + w / 2 + 3)).toBeLessThanOrEqual(-SHEET.thickness)
      }
    }
    whole(130, 60, 80, 60)
    whole(35, 35, 40, 30)
    whole(35, 85, 24, 24)
    expect(field.at(105, 60)).toBeCloseTo(-2, 6)
  })

  it('rises to the clearance height between parts, where other links stay low', async () => {
    // no clamps: the links between the profiles stay low
    await s.run('plan.setup.update', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[0]!.id,
      clampHeight: '0 mm',
    })
    const e = await s.program()
    const pause = skinPauseLine(e.lines)
    const clearance = e.program.clearanceZ
    // the lowest rapid across the sheet, before and after the pause
    const lowest = (after: boolean) =>
      Math.min(
        ...motions(e.lines)
          .filter((m) => m.rapid && m.line > pause === after)
          .flatMap((m) => {
            const [a, b] = [m.points[0]!, m.points.at(-1)!]
            return Math.hypot(a[0] - b[0], a[1] - b[1]) > 1 ? [a[2], b[2]] : []
          }),
      )
    expect(lowest(false)).toBeLessThan(clearance - 1)
    expect(lowest(true)).toBeCloseTo(clearance, 6)
  })

  it('streams through the simulated machine', async () => {
    const machine = loadPlan(s.d.doc, s.planId, 'test').unwrap().machine.unwrap()
    const run = await streamProgram(e.lines, machine)
    expect(run.lines).toBe(e.lines.length)
  })
})
