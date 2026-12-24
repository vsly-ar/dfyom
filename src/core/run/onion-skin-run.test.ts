// Onion skin and what a run leaves behind (docs/modes/onion-skin.md#run): a skin is never taken as
// cut when it is not. Marks from a run stopped before the skin pass, from a whole one and by hand;
// the next program then cuts the skins alone, swept over the sheet as the first one left it
// (plan/skin.fixture.ts); starts at the skin pass with and without the profiles proven cut.
import { describe, expect, it } from 'vitest'
import { alreadyCutOperations, recutUnits, standingSkins } from '../design/already-cut'
import { expectErrCode } from '../../shared/testing/result'
import { machiningDTO } from '../plan/passes/roughing'
import {
  Field,
  motions,
  SHEET,
  skinPauseLine,
  skinSheet,
  sweepProgram,
  type SkinSheet,
} from '../plan/skin.fixture'
import { exportPlan } from '../post/plan-export'
import { runCutMarks, runMarkUpdate, type RunCutMarks } from './cut-marks'
import { runPlanHash } from './plan-hash'
import type { LastRun } from './service'

const SKIN = -SHEET.thickness + 0.3

async function planned(skin: object = {}): Promise<{ s: SkinSheet; a: string; b: string }> {
  const s = await skinSheet()
  const extra = { skin: { thickness: '0.3 mm', ...skin } }
  // small parts on the whole sheet: a smaller sheet would be simulated on a finer grid
  const a = await s.outline([40, 60], 20, 16, extra)
  const b = await s.outline([90, 60], 24, 18, extra)
  await s.planIt()
  return { s, a, b }
}
const part = (s: SkinSheet) => s.d.doc.parts[s.partId]!
const plan = (s: SkinSheet) => s.plan(s.planId)
const ids = (s: SkinSheet) => machiningDTO(plan(s)).setups[0]!.operations.map((o) => o.id)
const opOf = (s: SkinSheet, d: string) =>
  plan(s).setups[0]!.operations.find((o) => o.designOperationIds.includes(d))!.id

/** What Run does after a real run that finished `finished` of the program. */
function after(s: SkinSheet, finished: readonly string[], done = true): RunCutMarks {
  const p = plan(s)
  const run: LastRun = {
    jobId: 'j',
    planId: p.id,
    setupId: p.setups[0]!.id,
    outcome: done ? 'done' : 'stopped',
    planHash: runPlanHash(p, p.setups[0]!.id),
    finished: [...finished],
    real: true,
  }
  return runCutMarks(run, p, part(s))
}
/** Marks it, as Run does, and lets the plan follow. */
async function mark(s: SkinSheet, r: RunCutMarks): Promise<void> {
  if (r.kind === 'none') throw new Error(`nothing to mark: ${r.reason}`)
  await s.run('design.part.update', {
    partId: s.partId,
    cutByRun: r.planId,
    ...runMarkUpdate(part(s), r.units, r.skins),
  })
  await follow(s)
}
const follow = async (s: SkinSheet) => {
  await s.run('project.apply', {})
  await s.run('plan.rebuild', { planId: s.planId })
}
/** Nothing is left to cut. */
const expectAllCut = async (s: SkinSheet) => {
  const e = expectErrCode(await exportPlan(s.d.doc, s.planId, s.services as never), 'plan.check')
  expect(e.issues[0]!.rule).toBe('allCut')
}
/** The sheet as the profiles' program left it, and the program that cuts the rest. */
async function cutToSkin(s: SkinSheet): Promise<Field> {
  const first = await s.program()
  const field = new Field()
  for (const m of motions(first.lines).filter((x) => x.line < skinPauseLine(first.lines)))
    field.cut(m, 3)
  return field
}

describe('a run that stopped before the skin pass', () => {
  it('marks the profiles cut to their skin; the next program is the skin pass alone', async () => {
    const { s, a, b } = await planned()
    const field = await cutToSkin(s)
    const r = after(s, [opOf(s, a), opOf(s, b)], false)
    expect(r).toMatchObject({ kind: 'offer', units: [a, b] })
    expect(r).not.toHaveProperty('skins')
    await mark(s, r)
    expect([...standingSkins(part(s))]).toEqual([a, b])
    expect(part(s).alreadyCutMarks![a]!.toSkin).toEqual([a])

    const e = await s.program()
    expect(e.operationLines.map((o) => o.planOperationId)).toEqual(
      [a, b].map((d) => `${opOf(s, d)}_skin`),
    )
    const pause = skinPauseLine(e.lines)
    const before = motions(e.lines).filter((m) => m.line < pause)
    expect(before.every((m) => m.points.every((p) => p[2] > 0))).toBe(true)
    const swept = sweepProgram(e.lines, pause, SKIN, field)
    expect(swept.before).toHaveLength(1)
    expect(swept.after).toHaveLength(3)
    expect(swept.overLoose).toEqual([])

    // that run done: now the skins are gone too, and nothing is left to cut
    const second = after(
      s,
      ids(s).filter((id) => id.endsWith('_skin')),
    )
    expect(second).toMatchObject({ kind: 'mark', units: [a, b], skins: [a, b] })
    await mark(s, second)
    expect([...standingSkins(part(s))]).toEqual([])
    await expectAllCut(s)
  })

  it('a skin pass stopped in the middle leaves the parts it did not reach at their skin', async () => {
    const { s, a, b } = await planned()
    const r = after(s, [opOf(s, a), opOf(s, b), `${opOf(s, a)}_skin`], false)
    expect(r).toMatchObject({ kind: 'offer', units: [a, b], skins: [a] })
    await mark(s, r)
    expect([...standingSkins(part(s))]).toEqual([b])
    const e = await s.program()
    expect(e.operationLines.map((o) => o.planOperationId)).toEqual([`${opOf(s, b)}_skin`])
    expect(skinPauseLine(e.lines)).toBeGreaterThan(0)
  })

  it('a skin pass that finished without its profile proves nothing', async () => {
    const { s, a } = await planned()
    expect(after(s, [`${opOf(s, a)}_skin`], false)).toEqual({ kind: 'none', reason: 'nothing' })
  })
})

describe('a whole run', () => {
  it('marks the parts cut out, skins too', async () => {
    const { s, a, b } = await planned()
    const r = after(s, ids(s))
    expect(r).toMatchObject({ kind: 'mark', units: [a, b], skins: [a, b] })
    await mark(s, r)
    expect(part(s).alreadyCutMarks![a]!.toSkin).toBeUndefined()
    expect([...alreadyCutOperations(machiningDTO(plan(s)).design.part)].sort()).toEqual(
      [a, b, `${a}_skin`, `${b}_skin`].sort(),
    )
  })

  it('with the skin pass switched off leaves the skins, which a skin pass switched on cuts', async () => {
    const { s, a, b } = await planned()
    for (const d of [a, b])
      await s.run('plan.operation.update', {
        planId: s.planId,
        planOperationId: opOf(s, d),
        passes: [{ type: 'skin', enabled: false }],
      })
    expect(ids(s)).toHaveLength(2)
    await mark(s, after(s, ids(s)))
    expect([...standingSkins(part(s))]).toEqual([a, b])
    await expectAllCut(s)
    // the profile is locked, its skin pass is not
    const at = { planId: s.planId, planOperationId: opOf(s, a) }
    await s.failWith(
      'plan.operation.update',
      { ...at, passes: [{ type: 'profile', params: { entry: 'plunge' } }] },
      'plan.status',
    )
    await s.run('plan.operation.update', { ...at, passes: [{ type: 'skin', enabled: true }] })
    expect((await s.program()).operationLines.map((o) => o.planOperationId)).toEqual(
      [a, b].map((d) => `${opOf(s, d)}_skin`),
    )
  })

  it('without a skin pass in the design leaves them; asking for one later cuts them alone', async () => {
    const { s, a, b } = await planned({ pass: false })
    await mark(s, after(s, ids(s)))
    expect([...standingSkins(part(s))]).toEqual([a, b])
    for (const d of [a, b])
      await s.run('design.profile.update', {
        partId: s.partId,
        operationId: d,
        skin: { pass: true },
      })
    await follow(s)
    // the profile itself is cut the same: no recut
    expect([...recutUnits(part(s))]).toEqual([])
    const e = await s.program()
    expect(e.operationLines.map((o) => o.planOperationId)).toEqual(
      [a, b].map((d) => `${opOf(s, d)}_skin`),
    )
  })

  // three plans generated and simulated: 3 to 6 s alone
  it(
    'a thicker skin afterwards is an edit: recut, and the old cut counts',
    { tags: ['heavy'] },
    async () => {
      const { s, a } = await planned()
      await mark(
        s,
        after(
          s,
          ids(s).filter((id) => !id.endsWith('_skin')),
          false,
        ),
      )
      await s.run('design.profile.update', {
        partId: s.partId,
        operationId: a,
        skin: { thickness: '0.2 mm' },
      })
      await follow(s)
      expect([...recutUnits(part(s))]).toEqual([a])
      const e = await s.program()
      const swept = sweepProgram(e.lines, skinPauseLine(e.lines), -5.8)
      expect(swept.lowBefore).toBeCloseTo(-5.8, 3)
    },
  )
})

describe('marks by hand', () => {
  it('leave the skin standing unless they say it is cut too', async () => {
    const { s, a, b } = await planned()
    await s.run('design.part.update', { partId: s.partId, alreadyCut: [a, b] })
    expect([...standingSkins(part(s))]).toEqual([a, b])
    await follow(s)
    expect((await s.program()).operationLines).toHaveLength(2)
    await s.run('design.part.update', { partId: s.partId, alreadyCut: [a, b], skinsCut: [a] })
    expect([...standingSkins(part(s))]).toEqual([b])
    await follow(s)
    expect((await s.program()).operationLines.map((o) => o.planOperationId)).toEqual([
      `${opOf(s, b)}_skin`,
    ])
  })
})

/** The deepest bite of a program's moves into `field`, mm below the surface they meet. */
function deepestBite(lines: readonly string[], field: Field): number {
  let bite = 0
  for (const m of motions(lines)) {
    for (const [x, y, z] of m.points)
      field.under(x, y, 3, (k) => {
        bite = Math.max(bite, field.z[k]! - z)
      })
    field.cut(m, 3)
  }
  return bite
}

describe('a start at the skin pass', () => {
  it('counts on the profiles only when they are proven cut, else cuts down in levels', async () => {
    const { s, a, b } = await planned()
    const start = async (proven: string[]) =>
      (
        await exportPlan(s.d.doc, s.planId, s.services as never, {
          resumeFrom: `${opOf(s, a)}_skin`,
          earlier: { proven: new Set(proven) },
        })
      ).unwrap().lines
    const whole = deepestBite((await s.program()).lines, new Field())
    expect(whole).toBeLessThan(3)

    // the sheet the profiles were cut in: the skin and the breakthrough, at once
    const ready = await start([opOf(s, a), opOf(s, b)])
    expect(skinPauseLine(ready)).toBeGreaterThan(0)
    expect(deepestBite(ready, await cutToSkin(s))).toBeLessThan(1)
    // …and that program in a new sheet would go through it in one cut: what must never happen
    expect(deepestBite(ready, new Field())).toBeGreaterThan(5)

    // a new sheet, or an unknown one
    expect(deepestBite(await start([]), new Field())).toBeLessThanOrEqual(whole + 1e-6)
    // only the first of the two proven: the second is cut down in levels
    const one = new Field()
    const first = (await s.program()).operationLines[1]!.fromLine
    for (const m of motions((await s.program()).lines).filter((x) => x.line < first)) one.cut(m, 3)
    expect(deepestBite(await start([opOf(s, a)]), one)).toBeLessThanOrEqual(whole + 1e-6)
  })
})
