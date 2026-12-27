// PW8: roughing as a Plan pass. The machining view (`machiningDTO`) expands a rough pass into a
// roughing operation before its target; the pass's tool is the auto choice (the largest library
// end mill that fits) or the one chosen; its findings (no tool, no gain) and the load-time drop of
// Design's former roughing.
// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw8
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { designSetup } from '../../design/design.fixture'
import { len, libraryInput } from '../../library/library.fixture'
import { docToFiles, loadProjectFilesReset } from '../../project/layout'
import { dropDesignRoughing } from '../../project/roughing-drop'
import type { PlanWarning } from '../checks'
import { addRoughPass, flat6, opsOf, planSetup } from '../plan.fixture'
import { machiningDTO, roughPlanOperationId } from './roughing'

const LID = {
  name: 'Lid',
  shape: 'block' as const,
  length: '80',
  width: '50',
  thickness: '12',
  material: { name: 'Walnut', class: 'hardwood' as const },
}

/** The lid with a 60 × 40 pocket (R 1.5 corners), a Ø 3 and a Ø 8 in the library. */
async function lid() {
  const s = await planSetup({ part: false, stock: LID })
  const add = (values: object) => s.run('library.tool.add', { values: libraryInput(values) })
  await add({ ...flat6(), name: 'Flat 3', diameter: len('3'), fluteLength: len('12'), presets: [] })
  const big = (await add({ ...flat6(), name: 'Flat 8', diameter: len('8'), presets: [] })) as {
    id: string
  }
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '25'],
      length: '60',
      width: '40',
      cornerRadius: '1.5',
    },
    depth: '8',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const pocket = opsOf(s.plan(planId))[0]!
  return { s, planId, pocket, big: big.id }
}

const warnings = (s: Awaited<ReturnType<typeof lid>>['s'], planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings

describe('rough passes (PW8)', () => {
  it('the machining view: a roughing operation before its target, with the pass tool', async () => {
    const { s, planId, pocket } = await lid()
    const raw = s.plan(planId)
    // no rough pass: the view is the plan itself
    expect(machiningDTO(raw)).toBe(raw)
    const passId = await addRoughPass(s, planId, [pocket.id], { wall: '0.3' })
    const plan = s.plan(planId)
    const pass = plan.setups[0]!.passes.find((p) => p.id === passId)!
    expect(pass.tool).toBeDefined()
    const view = machiningDTO(plan)
    // memoized per plan DTO
    expect(machiningDTO(plan)).toBe(view)
    // the stored plan holds no roughing operation; the view does, first
    expect(plan.setups[0]!.operations.map((o) => o.id)).toEqual([pocket.id])
    const ops = view.setups[0]!.operations
    expect(ops.map((o) => o.id)).toEqual([roughPlanOperationId(pocket.id), pocket.id])
    expect(ops[0]).toMatchObject({ tool: pass.tool, designOperationIds: ['pocket1_roughing'] })
    const rough = view.design.part.operations.find((o) => o.id === 'pocket1_roughing')
    expect(rough).toMatchObject({ kind: 'pocket', roughing: true, roughingOf: 'pocket1' })
    // the stock to leave is the roughing operation's wall margin
    expect(rough).toHaveProperty('leave')
    // the auto tool is the Ø 8 (the largest end mill that fits the 40 mm width)
    const copy = plan.snapshots.find((x) => x.id === pass.tool)!
    expect((copy.values as { name: string }).name).toBe('Flat 8')
  })

  it('UXP5: auto takes only a tool larger than the operation’s; none: it waits for one', async () => {
    const { s, planId, pocket, big } = await lid()
    // the operation cuts with the largest mill itself: nothing larger is left
    await s.run('plan.tool.assign', { planId, planOperationId: pocket.id, toolLibraryItemId: big })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ type: 'rough' }],
    })
    const pass = s.plan(planId).setups[0]!.passes.find((p) => p.type === 'rough')!
    expect(pass.tool).toBeUndefined()
    const found = warnings(s, planId).filter((w) => w.code.startsWith('plan.roughing'))
    expect(found).toEqual([
      expect.objectContaining({
        code: 'plan.roughingNoTool',
        params: { passId: pass.id, larger: 1 },
      }),
    ])
  })

  it('a chosen tool not larger than the operation’s warns; auto (null) chooses again', async () => {
    const { s, planId, pocket } = await lid()
    const passId = await addRoughPass(s, planId, [pocket.id])
    const opTool = s.plan(planId).snapshots.find((x) => x.id === pocket.tool)!
    const own = opTool.kind === 'tool' ? opTool.libraryItemId : ''
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ id: passId, tool: own }],
    })
    expect(warnings(s, planId)).toContainEqual(
      expect.objectContaining({
        code: 'plan.roughingNoGain',
        planOperationId: pocket.id,
        field: 'passes.rough.tool',
      }),
    )
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ id: passId, tool: null }],
    })
    expect(warnings(s, planId).map((w) => w.code)).not.toContain('plan.roughingNoGain')
    // a tool on a pass that is not a roughing pass is refused
    const clear = s.plan(planId).setups[0]!.passes.find((p) => p.type === 'clear')!
    const e = await s.failWith(
      'plan.operation.update',
      { planId, planOperationId: pocket.id, passes: [{ id: clear.id, tool: null }] },
      'plan.pass',
    )
    expect(e.issues[0]!.rule).toBe('notForPass')
  })

  it('DF862: its feed findings name the rough pass’s fields; their fix edits that pass', async () => {
    const { s, planId, pocket } = await lid()
    const passId = await addRoughPass(s, planId, [pocket.id])
    const passOf = (id: string) => s.plan(planId).setups[0]!.passes.find((p) => p.id === id)!
    const clear = s.plan(planId).setups[0]!.passes.find((p) => p.type === 'clear')!
    // above the 30,000 rpm spindle: the machine finding, as the rough pass's field
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ id: passId, feeds: { overrides: { spindleSpeed: '40000' } } }],
    })
    const range = warnings(s, planId).filter((w) => w.rule === 'spindleRange')
    expect(range.map((w) => [w.planOperationId, w.field])).toEqual([
      [pocket.id, 'passes.rough.spindleSpeed'],
    ])
    // no finishing-feed check of a walls pass it does not cut (DF861)
    expect(
      warnings(s, planId).filter(
        (w) => w.rule === 'finishRubbing' && w.field?.startsWith('passes.rough') === true,
      ),
    ).toEqual([])
    // the fix's edit (useFindingFixes: the pass of the field's type) with its lock
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [
        {
          id: passId,
          feeds: { overrides: { spindleSpeed: '30000' }, locks: { spindleSpeed: true } },
        },
      ],
    })
    expect(passOf(passId).feeds).toMatchObject({
      overrides: { spindleSpeed: { source: '30000' } },
      locked: ['spindleSpeed'],
    })
    expect(passOf(clear.id).feeds?.overrides?.spindleSpeed).toBeUndefined()
    expect(warnings(s, planId).filter((w) => w.rule === 'spindleRange')).toEqual([])
  })

  it('DF863: a lock on the rough pass is checked and pinned by its own operation', async () => {
    const { s, planId, pocket } = await lid()
    const passId = await addRoughPass(s, planId, [pocket.id])
    const setup = () => s.plan(planId).setups[0]!
    const clear = setup().passes.find((p) => p.type === 'clear')!
    const opsList = () =>
      (
        s.query('plan.operation.list', { planId }) as {
          operations: { id: string; feeds: Record<string, { value: number } | null> }[]
        }
      ).operations
    const roughFeed = opsList().find((o) => o.id === roughPlanOperationId(pocket.id))!.feeds
    const cutFeed = opsList().find((o) => o.id === pocket.id)!.feeds
    // the Ø 8's recommendation differs from the cutting pass's Ø 3
    expect(roughFeed['feedRate']!.value).not.toBe(cutFeed['feedRate']!.value)
    // a cutting preset on the cutting pass (auto off there): the rough pass's own mode decides
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ id: clear.id, feeds: { preset: 'builtin-clear-flatendmill-hardwood' } }],
    })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ id: passId, feeds: { locks: { feedRate: true } } }],
    })
    const pass = setup().passes.find((p) => p.id === passId)!
    expect(pass.feeds?.locked).toEqual(['feedRate'])
    // pinned at the rough pass's own value, not the cutting pass's
    expect(parseFloat(pass.feeds!.overrides!.feedRate!.source)).toBe(roughFeed['feedRate']!.value)
    expect(setup().passes.find((p) => p.id === clear.id)!.feeds?.locked).toBeUndefined()
    // a tool preset of the rough pass's own tool (the cutting Ø 3 has none)
    const withPreset = (await s.run('library.tool.add', {
      values: libraryInput({ ...flat6(), name: 'Flat 8 P', diameter: len('8') }),
    })) as { id: string }
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ id: passId, tool: withPreset.id }],
    })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ id: passId, feeds: { presetName: 'Alu finish' } }],
    })
    expect(setup().passes.find((p) => p.id === passId)!.feeds?.presetName).toBe('Alu finish')
  })

  it('removing the rough pass leaves the plan as before', async () => {
    const { s, planId, pocket } = await lid()
    const before = s.plan(planId).setups[0]!.operations
    await addRoughPass(s, planId, [pocket.id])
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ type: 'rough', remove: true }],
    })
    const plan = s.plan(planId)
    expect(plan.setups[0]!.passes.some((p) => p.type === 'rough')).toBe(false)
    expect(machiningDTO(plan).setups[0]!.operations).toEqual(before)
  })
})

describe('Design roughing dropped at load (PW8)', () => {
  it('drops roughing operations, their keys and the feature switches; lists the parts', () => {
    const parts = {
      part1: {
        name: 'Lid',
        operations: [
          { id: 'pocket1', kind: 'pocket', roughingPass: { wall: '0.3' } },
          { id: 'pocket1_roughing', kind: 'pocket', roughing: true, roughingOf: 'pocket1' },
          { id: 'profile1', kind: 'profile', leave: '0.2' },
        ],
        features: [
          { id: 'pattern1', kind: 'pattern', roughing: true },
          { id: 'hole1', kind: 'hole', hexRoughing: false },
        ],
      },
      part2: { name: 'Base', operations: [{ id: 'pocket1', kind: 'pocket' }], features: [] },
    }
    const r = dropDesignRoughing(parts)
    expect(r.dropped).toEqual([{ partId: 'part1', name: 'Lid' }])
    expect(r.parts['part1']).toEqual({
      name: 'Lid',
      operations: [
        { id: 'pocket1', kind: 'pocket' },
        { id: 'profile1', kind: 'profile' },
      ],
      features: [
        { id: 'pattern1', kind: 'pattern' },
        { id: 'hole1', kind: 'hole' },
      ],
    })
    // a part without roughing is the same record
    expect(r.parts['part2']).toBe(parts.part2)
  })
})

describe('a project with Design roughing opens without it (PW8)', () => {
  it('loadProjectFilesReset drops it and lists the part; the rest loads as saved', async () => {
    const s = await designSetup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['30', '20'], diameter: '14' },
      depth: '3',
    })
    const files = new Map(expectOk(docToFiles(s.d.doc)))
    const path = `parts/${s.partId}.json`
    const part = JSON.parse(files.get(path)!) as { operations: Record<string, unknown>[] }
    // as saved before PW8: the pocket's margins and its roughing pocket
    const pocket = part.operations[0]!
    part.operations.push({
      ...pocket,
      id: 'pocket1_roughing',
      roughing: true,
      roughingOf: 'pocket1',
    })
    pocket['roughingPass'] = { wall: '0.3' }
    files.set(path, JSON.stringify(part))
    const r = expectOk(loadProjectFilesReset(files))
    expect(r.roughingDropped).toEqual([{ partId: s.partId, name: 'Bracket' }])
    expect(r.doc).toEqual(s.d.doc)
    // a project without it lists none
    const plain = expectOk(loadProjectFilesReset(expectOk(docToFiles(s.d.doc))))
    expect(plain.roughingDropped).toEqual([])
  })
})
