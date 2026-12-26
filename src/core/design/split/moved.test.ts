// SP4: a change of the split (or of the part) never hands the plans or the name of one piece to
// another. The 610 mm panel, cut at x = 305: piece 1 is the left half, piece 2 the right one.
// Spec: docs/modes/split-parts.md#a-piece-keeps-its-plans
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { designSetup, type DesignSetup } from '../design.fixture'
import type { PartDTO } from '../part.dto'
import { PANEL_STOCK, panelCommands } from './split.fixture'

const region2d = nodeRegion2d()
const lines = (...at: string[]) => ({ lines: at.map((x) => ({ axis: 'x' as const, at: x })) })

const pieces = (s: DesignSetup): PartDTO[] =>
  Object.values(s.d.doc.parts)
    .filter((p) => p.derivedFrom !== undefined)
    .sort((a, b) => a.derivedFrom!.index - b.derivedFrom!.index)

async function panel(...at: string[]) {
  const s = await designSetup({ stock: PANEL_STOCK, services: { region2d } })
  for (const [name, args] of panelCommands(s.partId)) await s.run(name, args)
  await s.run('library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  const cut = (...x: string[]) => ({ partId: s.partId, split: lines(...x) })
  await s.run('design.split.set', cut(...at))
  /** Plans piece `n`; its plan's name. */
  const plan = async (n: number) => {
    const { planId } = (await s.run('plan.create', { partId: pieces(s)[n - 1]!.id })) as {
      planId: string
    }
    return { planId, name: s.d.doc.plans[planId]!.name }
  }
  const refused = async (...x: string[]) => {
    const before = s.d.doc
    const e = await s.fail('design.split.set', cut(...x), 'model.invariant')
    expect(s.d.doc).toBe(before)
    return e.issues[0]!
  }
  return { s, cut, plan, refused }
}

describe('a piece keeps its plans (SP4)', () => {
  it('a line before a planned piece is refused, naming its plan; one after it is not', async () => {
    const t = await panel('305')
    const { planId, name } = await t.plan(2)
    const issue = await t.refused('100', '305')
    expect(issue).toMatchObject({ rule: 'piecesMove', params: { plans: [name], pieces: [] } })
    expect(issue.message).toContain(name)
    // the piece itself cut in two: its number stays on a part of it
    await t.s.run('design.split.set', t.cut('305', '450'))
    expect(pieces(t.s)).toHaveLength(3)
    // the way out
    await t.s.run('plan.remove', { planId, confirm: true })
    await t.s.run('design.split.set', t.cut('100', '305', '450'))
    expect(pieces(t.s)).toHaveLength(4)
  })

  it('a moved line keeps both pieces; a removed one hands piece 2 on, and is refused', async () => {
    const t = await panel('200', '400')
    await t.plan(1)
    await t.plan(2)
    await t.s.run('design.split.set', t.cut('60', '400'))
    await t.s.run('design.split.set', t.cut('200', '400'))
    expect(await t.refused('400')).toMatchObject({ rule: 'piecesMove' })
  })

  it('a name of its own counts; without plans or names pieces are free to change', async () => {
    const t = await panel('305')
    await t.s.run('design.split.set', t.cut('100', '305'))
    await t.s.run('design.split.set', t.cut('305'))
    await t.s.run('design.part.update', { partId: pieces(t.s)[1]!.id, name: 'Right half' })
    expect(await t.refused('100', '305')).toMatchObject({
      rule: 'piecesMove',
      params: { plans: [], pieces: ['Right half'] },
    })
  })

  it('an edit of the part that empties a piece in front is refused too', async () => {
    const t = await panel('100', '305')
    await t.plan(2)
    const before = t.s.d.doc
    // the outline shrinks to x 110…600: nothing is left before the first line
    const profile = t.s.part().operations.find((o) => o.kind === 'profile')!
    const e = await t.s.fail(
      'design.profile.update',
      {
        partId: t.s.partId,
        operationId: profile.id,
        shape: {
          kind: 'rectangle',
          center: ['355', '205'],
          length: '490',
          width: '400',
          cornerRadius: '3',
        },
      },
      'model.invariant',
    )
    expect(e.issues).toMatchObject([{ rule: 'piecesMove' }])
    expect(t.s.d.doc).toBe(before)
  })
})
