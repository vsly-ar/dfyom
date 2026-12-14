// Stickout advice never puts the collet on the flutes (hardening DF707, user feedback): a Ø3.11 mm
// tool with 1/2" (12.7 mm) flutes, 13 mm out, was told to go down to 5.5 mm.
// Spec: docs/modes/plan-v0.1.md#no-suggestion-on-the-flutes-hardening-df707
import { describe, expect, it } from 'vitest'
import { Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { flatEndMillValues, len, libraryInput } from '../library/library.fixture'
import { Quantity } from '../quantity/quantity'
import { chuckAtLeastText, usableStickout, type PlanWarning } from './checks'
import { planSetup } from './plan.fixture'

/** The warnings about the stickout of one tool on a 0.5 mm facing (5.5 mm needed) or `depth`. */
async function advice(
  stickout: string,
  tool: { depth?: string; fluteLength?: string; overallLength?: string } = {},
) {
  const s = await planSetup({ part: false })
  await s.run('design.facing.add', { partId: s.partId, depth: tool.depth ?? '0.5' })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = s.plan(planId).setups[0]!.operations[0]!
  const { id } = (await s.run('library.tool.add', {
    values: libraryInput({
      ...flatEndMillValues(),
      name: 'Flat 3.11',
      diameter: len('3.11'),
      shankDiameter: len('3.175'),
      fluteLength: len(tool.fluteLength ?? '12.7'),
      overallLength: len(tool.overallLength ?? '45'),
      stickout: len(stickout),
    }),
  })) as { id: string }
  await s.run('plan.tool.assign', { planId, planOperationId: op.id, toolLibraryItemId: id })
  return (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
    (w) => w.planOperationId === op.id && w.field === 'stickout',
  )
}

describe('longStickout keeps the collet off the flutes (DF707)', () => {
  it("the user's tool, 13 mm out with 12.7 mm flutes: no warning", async () => {
    expect(await advice('13')).toEqual([])
  })

  it('30 mm out: told 13.7 mm, with the stiffness gained there, not the 5.5 mm the cut needs', async () => {
    const [w, ...rest] = await advice('30')
    expect(rest).toEqual([])
    expect(w).toMatchObject({ rule: 'longStickout', severity: 'warning' })
    expect(w!.message).toContain(
      'the Ø3.11 mm tool is set 30 mm out (9.6 × Ø) but can go down to 13.7 mm with the collet clear of its 12.7 mm flutes: chucked at 13.7 mm it is 10.5 × stiffer',
    )
    expect(w!.message).not.toContain('deepest cut')
    expect(w!.params).toEqual({
      stickout: 30,
      suggested: expect.closeTo(13.7, 9),
      diameter: 3.11,
      stiffnessGain: expect.closeTo((30 / 13.7) ** 3, 6),
    })
  })

  it('the threshold counts from the suggestion: twice as stiff at 13.7 mm is 17.3 mm out', async () => {
    expect(await advice('17.2')).toEqual([])
    expect((await advice('17.3')).map((w) => w.rule)).toEqual(['longStickout'])
  })

  it('short flutes: the deepest cut decides and is named', async () => {
    const [w] = await advice('30', { depth: '4', fluteLength: '6' })
    expect(w!.message).toContain('but the deepest cut needs 9 mm: chucked at 9 mm')
    expect(w!.params).toMatchObject({ suggested: 9 })
  })
})

describe('"at least" remedies keep the collet off the flutes too (DF707)', () => {
  it('shortStickout still warns at its need; only the length to chuck at is longer', async () => {
    const [w, ...rest] = await advice('5')
    expect(rest).toEqual([])
    expect(w).toMatchObject({ rule: 'shortStickout', params: { stickout: 5, needed: 5.5 } })
    expect(w!.message).toContain('stickout 5 mm is shorter than the 5.5 mm the deepest cut')
    expect(w!.message).toContain('chuck the tool with at least 13.7 mm out (clear of its flutes)')
  })

  it('never below the need, and never beyond the length the minimum grip leaves', () => {
    const mm = (v: string) => expectOk(Quantity.fromDTO(len(v)))
    const usable = (fluteLength: string, overallLength: string) =>
      usableStickout({
        diameter: mm('3'),
        shankDiameter: Some(mm('3')),
        fluteLength: mm(fluteLength),
        overallLength: mm(overallLength),
      })
    expect(chuckAtLeastText(20, usable('12', '45'))).toBe('chuck the tool with at least 20 mm out')
    expect(chuckAtLeastText(8, undefined)).toBe('chuck the tool with at least 8 mm out')
    // 30 − 9 mm grip = 21 mm, under the 24 + 1 mm of the flutes
    expect(chuckAtLeastText(10, usable('24', '30'))).toContain('at least 21 mm out')
  })
})
