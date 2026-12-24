// DF1399: one pocket with several equal regions cuts every one of them, whatever a hair of
// rounding makes of their widths; a region that gets no cut is said, by the plan and by the export.
// The exported program is swept through a height field, which knows nothing of the plan.
// Docs: docs/modes/plan-v0.3.md#equal-regions-df1399,
// docs/modes/safe-links.md#regions-without-a-cut-df1399
import { describe, expect, it } from 'vitest'
import { len, libraryInput } from '../library/library.fixture'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { findingKey, restored, splitDismissed } from './finding-key'
import { loadMachiningPlan } from './plan'
import { flat6 } from './plan.fixture'
import { regionFindings } from './region-uncut'
import { Field, motions, SHEET, skinSheet, type SkinSheet } from './skin.fixture'
import { uncutSummary } from './uncut-findings'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'

type At = readonly [number, number]
type Shape = 'circle' | 'round' | 'square' | 'slot'

const mm = (v: number) => `${v.toFixed(7)} mm`

/** `n` places in rows of six, off the round numbers. */
const places = (n: number): At[] =>
  Array.from({ length: n }, (_, i) => [20.123 + (i % 6) * 30, 20.077 + Math.floor(i / 6) * 30])

const item = (shape: Shape, w: number, at: At, rotation = 0) => ({
  center: at.map(mm),
  ...(shape === 'circle'
    ? { kind: 'circle', diameter: mm(w) }
    : {
        kind: 'rectangle',
        length: mm(shape === 'square' ? w : 16),
        width: mm(w),
        cornerRadius: mm(shape === 'slot' ? w / 2 : shape === 'round' ? 1 : 0),
        ...(rotation === 0 ? {} : { rotation: `${rotation} deg` }),
      }),
})

const endMill = async (s: SkinSheet, diameter: number) =>
  (
    (await s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: `Flat ${diameter}`,
        diameter: len(String(diameter)),
      }),
    })) as { id: string }
  ).id

/** One pocket of `items` 2 mm deep; its design operation id. */
async function pocket(s: SkinSheet, items: object[], at: readonly At[], tool: string) {
  const { shapeId } = (await s.run('design.shape.add', { partId: s.partId, items })) as {
    shapeId: string
  }
  const mid = (k: 0 | 1) =>
    (Math.min(...at.map((p) => p[k])) + Math.max(...at.map((p) => p[k]))) / 2
  const { operationId } = (await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'named', shapeId, center: [mm(mid(0)), mm(mid(1))] },
    depth: '2 mm',
  })) as { operationId: string }
  await s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId,
    tool: { kind: 'specific', toolLibraryItemId: tool },
  })
  return operationId
}

/** The plan with a stepdown and stepover the tool takes. */
async function planned(s: SkinSheet, diameter: number, passes: object[] = []) {
  await s.planIt()
  for (const o of s.plan(s.planId).setups[0]!.operations)
    await s.run('plan.operation.update', {
      planId: s.planId,
      planOperationId: o.id,
      passes: [
        { feeds: { overrides: { stepover: mm(diameter * 0.4), stepdown: '1 mm' } } },
        ...passes,
      ],
    })
}

/** The places of `at` the program leaves above the floor. */
async function uncutAt(s: SkinSheet, at: readonly At[], diameter: number): Promise<At[]> {
  const field = new Field(0.25, SHEET)
  for (const m of motions((await s.program()).lines)) field.cut(m, diameter / 2)
  return at.filter(([x, y]) => field.at(x, y) > -1.9)
}

const uncut = (s: SkinSheet): PlanWarning[] => s.findings('plan.restMaterial')

describe('equal regions of one pocket', () => {
  for (const shape of ['circle', 'round', 'square', 'slot'] as const)
    for (const [diameter, clearing] of [
      [6, 'offset'],
      [3.175, 'adaptive'],
    ] as const)
      it(`cuts every ${shape} with a Ø${diameter} (${clearing})`, async () => {
        for (const [n, extra, hair, rotation] of [
          [8, 0, 1e-3, 0],
          [5, 0, 1e-6, 30],
          [2, 0.005, 9e-3, 90],
          [12, 1, 1e-3, 0],
          [7, 4, 0, 45],
        ] as const) {
          const s = await skinSheet()
          const at = places(n)
          // some a hair wider than the tool, some as wide, some a hair narrower
          const width = (i: number) => diameter + extra + ((i % 3) - 1) * hair
          await pocket(
            s,
            at.map((p, i) => item(shape, width(i), p, rotation)),
            at,
            await endMill(s, diameter),
          )
          await planned(s, diameter, [{ params: { clearing } }])
          const what = `${n} × ${extra} ± ${hair} at ${rotation}°`
          expect(uncut(s), what).toEqual([])
          expect(await uncutAt(s, at, diameter), what).toEqual([])
          expect(uncut(s), `${what}, generated`).toEqual([])
        }
      }, 120_000)

  it('cuts them again after an edit as a new plan would', async () => {
    const s = await skinSheet()
    const at = places(6)
    const tool = await endMill(s, 6)
    await pocket(
      s,
      at.map((p, i) => item('circle', 6 - (i % 2) * 1e-3, p)),
      at,
      tool,
    )
    await planned(s, 6)
    const first = await s.program()
    const [o] = s.plan(s.planId).setups[0]!.operations
    for (const stepdown of ['0.5 mm', '1 mm'])
      await s.run('plan.operation.update', {
        planId: s.planId,
        planOperationId: o!.id,
        passes: [{ feeds: { overrides: { stepover: '2.4 mm', stepdown } } }],
      })
    expect((await s.program()).lines).toEqual(first.lines)
    expect(await uncutAt(s, at, 6)).toEqual([])
  })
})

describe('a region without a cut', () => {
  /** Six circles, the third and fifth 5 mm wide, for a Ø6. */
  const some = async () => {
    const s = await skinSheet()
    const at = places(6)
    const id = await pocket(
      s,
      at.map((p, i) => item('circle', i === 2 || i === 4 ? 5 : 8, p)),
      at,
      await endMill(s, 6),
    )
    return { s, at, id }
  }

  it('is one finding of the operation with the count and the places, before and after generating', async () => {
    const { s, at, id } = await some()
    await planned(s, 6)
    const [o] = s.plan(s.planId).setups[0]!.operations
    const told = () => {
      const found = uncut(s)
      expect(found).toHaveLength(1)
      expect(found[0]).toMatchObject({
        severity: 'warning',
        rule: 'regionUncut',
        planOperationId: o!.id,
        params: { operation: id, count: 2, diameter: 6 },
      })
      expect(found[0]!.message).toContain('2 regions')
      expect(found[0]!.message).toContain('narrower than the 6 mm tool')
      const named = String(found[0]!.params['places']).split(';')
      expect(named).toHaveLength(2)
      named.forEach((p, k) => {
        const [x, y] = p.split(',').map(Number)
        expect(Math.hypot(x! - at[k * 2 + 2]![0], y! - at[k * 2 + 2]![1])).toBeLessThan(0.1)
      })
    }
    told()
    expect(await uncutAt(s, at, 6)).toEqual([at[2], at[4]])
    told()
  })

  it('is in the export, first, unless the user dismissed it', async () => {
    const { s } = await some()
    await planned(s, 6)
    const e = await s.program()
    expect(e.warnings[0]).toMatchObject({ code: 'plan.restMaterial', rule: 'regionUncut' })
    expect(uncutSummary(s.plan(s.planId), e.warnings)).toEqual({
      count: 2,
      first: [expect.stringContaining('Pocket 1')],
    })
    await s.run('plan.update', { planId: s.planId, dismissed: [findingKey(e.warnings[0]!)] })
    const after = await s.program()
    expect(after.warnings.filter((w) => w.code === 'plan.restMaterial')).toEqual([])
    expect(uncutSummary(s.plan(s.planId), after.warnings)).toBeUndefined()
  })

  it('comes back when other regions, or more, stay uncut, not when fewer do (DF1403)', async () => {
    const { s } = await some()
    await planned(s, 6)
    const pocketOp = s.plan(s.planId).setups[0]!.operations[0]!
    const plan = () => loadMachiningPlan(s.plan(s.planId), 'mm', 'test').unwrap()
    /** The finding with the circles `narrow` 5 mm wide, the others 8 mm. */
    const shape = s.d.doc.parts[s.partId]!.shapes![0]!.id
    const at = places(6)
    const told = async (narrow: number[]) => {
      await s.run('design.shape.update', {
        partId: s.partId,
        shapeId: shape,
        items: at.map((p, i) => item('circle', narrow.includes(i) ? 5 : 8, p)),
      })
      await s.run('project.apply', {})
      return regionFindings(plan(), nodeRegion2d(), () => undefined)
    }
    const both = await told([2, 4])
    expect(both).toHaveLength(1)
    expect(both[0]!.planOperationId).toBe(pocketOp.id)
    const dismissed = [findingKey(both[0]!)]
    const active = async (narrow: number[]) =>
      splitDismissed(await told(narrow), dismissed).active.length
    expect(await active([2, 4])).toBe(0)
    expect(await active([4])).toBe(0)
    expect(await active([2, 3, 4])).toBe(1)
    expect(await active([1, 4])).toBe(1)
    // what is dismissed later counts with it
    const more = [...dismissed, findingKey((await told([3]))[0]!)]
    expect(splitDismissed(await told([2, 3, 4]), more).active).toEqual([])
    // the same pocket at another place of the part
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: s.op('pocket1').id,
      shape: { kind: 'named', shapeId: shape, center: ['98 mm', '22 mm'] },
    })
    expect(await active([2, 4])).toBe(0)
    // a key without the places says nothing about them
    const [code, rule, op, field, setup] = dismissed[0]!.split('|')
    expect(splitDismissed(both, [[code, rule, op, field, setup].join('|')]).active).toEqual(both)
    // Restore of fewer places than were dismissed brings them back
    expect(restored(dismissed, [findingKey((await told([4]))[0]!)])).toEqual([])
    expect(restored(dismissed, [findingKey((await told([3]))[0]!)])).toEqual(dismissed)
  })

  it('is none where another operation of the plan cuts it', async () => {
    const { s, at } = await some()
    const small = [at[2]!, at[4]!]
    await pocket(
      s,
      small.map((p) => item('circle', 5, p)),
      small,
      await endMill(s, 3),
    )
    await planned(s, 3)
    expect(uncut(s)).toEqual([])
    const e = await s.program()
    expect(e.warnings.filter((w) => w.code === 'plan.restMaterial')).toEqual([])
    expect(uncut(s)).toEqual([])
  })

  it('stays the error it was where no region takes the tool', async () => {
    const s = await skinSheet()
    const at = places(3)
    await pocket(
      s,
      at.map((p) => item('circle', 5, p)),
      at,
      await endMill(s, 6),
    )
    await planned(s, 6)
    expect(s.findings('plan.check').filter((w) => w.severity === 'error')).toMatchObject([
      { rule: 'pocketSize' },
    ])
    expect(uncut(s).filter((w) => w.rule === 'regionUncut')).toEqual([])
  })

  it('is seen in the moves alone, whatever left it out', async () => {
    const s = await skinSheet()
    const at = places(4)
    const id = await pocket(
      s,
      at.map((p) => item('circle', 12, p)),
      at,
      await endMill(s, 6),
    )
    await planned(s, 6)
    await s.program()
    const plan = loadMachiningPlan(s.plan(s.planId), 'mm', 'test').unwrap()
    const [o] = s.plan(s.planId).setups[0]!.operations
    const tp = (
      s.query('plan.toolpath.get', { planId: s.planId, planOperationId: o!.id }) as {
        toolpath: Toolpath
      }
    ).toolpath
    const found = (path: Toolpath) => regionFindings(plan, nodeRegion2d(), () => path)
    expect(found(tp)).toEqual([])
    // the same toolpath without the moves round the second circle
    const [x, y] = at[1]!
    const without: Toolpath = {
      ...tp,
      passes: tp.passes.map((p) => ({
        ...p,
        moves: p.moves.filter(
          (m) => m.kind === 'drill' || Math.hypot(m.to[0] - x, m.to[1] - y) > 8,
        ),
      })),
    }
    expect(found(without)).toMatchObject([
      { rule: 'regionNoCut', params: { operation: id, count: 1 } },
    ])
    expect(found(without)[0]!.message).toContain('no toolpath goes there')
  })
})
