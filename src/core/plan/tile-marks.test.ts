// @module-tag heavy
// Where tiling puts its witness marks, and what the overcut check says of them (DF1440): in the
// waste wherever the stock has some, else on the part, said so and asked at export.
// Doc: docs/modes/tiling.md#islands-for-marks-tg-246
import { describe, expect, it, vi } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { len, libraryInput, machineValues } from '../library/library.fixture'
import { overcutApp } from './overcut.fixture'
import { rect, skinSheet } from './skin.fixture'
import { addVBit } from './tiling-oracle.testing'

vi.setConfig({ testTimeout: 90_000 })

/** The 200 × 120 sheet in two tiles, with a pocket away from the overlap and maybe an outline. */
async function tiled(
  part?: readonly [number, number],
  center: readonly [number, number] = [100, 60],
) {
  const s = await skinSheet()
  await addVBit(s)
  const shape = { ...rect([45, 60], 40, 30), cornerRadius: '6.5 mm' }
  await s.run('design.pocket.add', { partId: s.partId, shape, depth: '2 mm' })
  if (part !== undefined) await s.outline(center, ...part, { skin: undefined })
  const { kind: _k, ...machine } = machineValues()
  const travel = { x: len('140'), y: len('300'), z: len('100') }
  const values = libraryInput({ ...machine, travel })
  const { id } = (await s.run('library.machine.add', { values })) as { id: string }
  await s.planIt({ machineLibraryItemId: id })
  const { planId } = s
  const setupId = s.plan(planId).setups[0]!.id
  await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '50 mm' } })
  const marks = () =>
    s
      .plan(planId)
      .setups.flatMap((x) => x.operations)
      .flatMap((p) =>
        p.aid?.kind === 'witnessMark' && 'at' in p.aid ? [{ ...p, at: p.aid.at }] : [],
      )
  return { s, marks, across: () => marks().map((p) => p.at![1]) }
}

async function compared({ s }: Awaited<ReturnType<typeof tiled>>) {
  const app = overcutApp(s.d.doc, s.library, s.planId)
  await app.evaluate()
  expect((await app.generate()).failed).toEqual([])
  return app
}

describe('tile marks and the part (DF1440)', () => {
  it.each([
    ['a wide border: 8 mm in', [160, 80], [8, 112]],
    ['6 mm of border', [188, 108], [4, 116]],
    ['4 mm of border', [192, 112], [2.5, 117.5]],
  ] as const)('%s: in the waste, and the program is exported', async (_, part, across) => {
    const t = await tiled(part)
    expect(t.across()).toEqual(across)
    expect(t.s.findings('plan.tiling').map((f) => f.rule)).not.toContain('markOnPart')
    const app = await compared(t)
    expect(app.listed()).toEqual([])
    expectOk(await app.export())
  })

  it.each([
    ['no outline: the part is the stock', undefined],
    ['a border too narrow for a mark', [196, 116]],
  ] as const)('%s: on the part, said, and asked at export', async (_, part) => {
    const t = await tiled(part)
    const said = t.s.findings('plan.tiling').filter((f) => f.rule === 'markOnPart')
    expect(said.map((f) => f.params['noWaste'])).toEqual([1, 1])
    expect(said[0]!.message).toContain('there is no waste beside it')
    const app = await compared(t)
    const e = expectErrCode(await app.export(), 'plan.overcut')
    expect(e.issues!.map((i) => i.params?.['noWaste'])).toEqual([1, 1])
    expect(e.message).toContain('there is no waste here')
    expectOk(await app.export({ acceptOvercut: true }))
  })

  it('a border on one side: the other mark is not sent to its place', async () => {
    const t = await tiled([200, 100], [100, 70])
    expect(t.across()).toEqual([8, 112])
    const said = t.s.findings('plan.tiling').filter((f) => f.rule === 'markOnPart')
    expect(said.map((f) => [f.planOperationId, f.params['noWaste']])).toEqual([
      [t.marks()[1]!.id, 1],
    ])
  })

  it('a mark moved onto the part: the place in the waste is named', async () => {
    const t = await tiled([160, 80])
    const [mark] = t.marks()
    const at = [`${mark!.at![0]} mm`, '40 mm']
    await t.s.run('plan.aid.set', {
      planId: t.s.planId,
      planOperationId: mark!.id,
      aid: { kind: 'witnessMark', at },
    })
    const said = t.s.findings('plan.tiling').filter((f) => f.rule === 'markOnPart')
    expect(said).toHaveLength(1)
    expect(said[0]!.message).toContain(`move it into the waste at X ${mark!.at![0]} Y 8`)
    expect(said[0]!.params).not.toHaveProperty('noWaste')
  })
})
