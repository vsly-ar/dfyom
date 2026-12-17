// Cutting presets through the plan's commands (v0.7 PW12): applying a built-in or a library preset
// copies its values (scaled to the tool, adapted to the machine) and params into the pass; the
// preset's revision drives the Update chip; refusals; auto mode, a tool preset and a tool change
// clear it; plan.operation.feeds.get ranks presets and counts unreadable ones. AC6: an adaptive
// built-in switches the pocket's clearing to adaptive; AC7: a profile's too (its slot cleared
// adaptively), and back to offset drops it.
// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw12,
// docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes,
// docs/plans/proposal-adaptive-clearing.md#ac7-implementation-notes
import { describe, expect, it } from 'vitest'
import { presetState } from '../../presets/apply'
import { findPreset, presetToSave } from './preset'
import { cutPassOf, operationPasses } from './persisted'
import { planSetup } from '../plan.fixture'
import { testStock } from '../../design/design.fixture'
import { feed, libraryInput, machineValues, rpm, watt } from '../../library/library.fixture'
import type { AppliedPresetDTO } from '../plan.dto'

interface Listed {
  id: string
  kind: string
  presetName: string | null
  auto: string | object
  feeds: Record<string, { value: number; source: string } | null>
  finishFeeds: Partial<
    Record<'walls' | 'floor', Record<string, { value: number; source: string } | null>>
  >
  strategy: Record<string, number | string>
}

async function setup() {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const listed = () =>
    (s.query('plan.operation.list', { planId }) as { operations: Listed[] }).operations
  const pocket = () => listed().find((o) => o.kind === 'pocket')!
  // the auto choice is the bull nose; the presets below are for a flat end mill
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: pocket().id,
    toolLibraryItemId: s.tools.flat6,
  })
  const passes = () => operationPasses(s.plan(planId), { id: pocket().id })
  const update = (passArgs: object[]) =>
    s.run('plan.operation.update', { planId, planOperationId: pocket().id, passes: passArgs })
  const fail = (passArgs: object[], code: 'input.malformed' | 'plan.pass') =>
    s.failWith(
      'plan.operation.update',
      { planId, planOperationId: pocket().id, passes: passArgs },
      code,
    )
  return { s, planId, listed, pocket, passes, update, fail }
}

const appliedOf = (
  p: { feeds?: { preset?: AppliedPresetDTO | undefined } | undefined } | undefined,
) => p?.feeds?.preset

describe('cutting presets through plan.operation.update (PW12)', () => {
  it('a built-in on the cutting pass: its values scaled to the tool, source preset', async () => {
    const { s, planId, pocket, passes, update } = await setup()
    const clear = cutPassOf(s.plan(planId), { id: pocket().id })!
    await update([{ id: clear.id, feeds: { preset: 'builtin-clear-flatendmill-aluminum' } }])
    const applied = appliedOf(passes().find((p) => p.id === clear.id))!
    expect(applied).toMatchObject({
      id: 'builtin-clear-flatendmill-aluminum',
      source: 'builtin',
      revision: 2,
      provenance: 'builtin',
    })
    const p = pocket()
    expect(p.presetName).toBe(applied.name)
    expect(p.auto).toBe('off')
    // DF882: vc 200 m/min on a 6 mm tool: 10610 rpm; fz 0.006 · 6 · 2 flutes: 764 mm/min, a chip
    // above the ≤ 6 mm band's 0.0254 mm: fitted down to it at resolution; ap 0.1 D; ae 0.25 D
    expect(p.feeds['spindleSpeed']).toMatchObject({ value: 10610, source: 'preset' })
    expect(p.feeds['feedRate']).toMatchObject({
      value: 538,
      source: 'preset',
      adapted: { from: 764, reason: 'chipLoad' },
    })
    expect(p.feeds['stepdown']).toMatchObject({ value: 0.6, source: 'preset' })
    expect(p.feeds['stepover']).toMatchObject({ value: 1.5, source: 'preset' })
    // an entered value still wins over it
    await update([{ id: clear.id, feeds: { overrides: { feedRate: '250' } } }])
    expect(pocket().feeds['feedRate']).toMatchObject({ value: 250, source: 'override' })
    expect(appliedOf(passes().find((x) => x.id === clear.id))).toBeDefined()
  })

  it('a walls preset sets its allowance and its own feeds (source preset)', async () => {
    const { pocket, passes, update } = await setup()
    const walls = passes().find((p) => p.type === 'walls')!
    await update([{ id: walls.id, feeds: { preset: 'builtin-walls-flatendmill-aluminum' } }])
    const p = pocket()
    expect(p.strategy['finishAllowance']).toBe(0.1)
    expect(p.finishFeeds.walls?.['spindleSpeed']).toMatchObject({ value: 10610, source: 'preset' })
    expect(p.finishFeeds.walls?.['feedRate']).toMatchObject({ source: 'preset' })
    expect(appliedOf(passes().find((x) => x.id === walls.id))?.values.spindleSpeed).toBeDefined()
  })

  it('a library preset: revision kept; an edit makes it changed; applying again updates', async () => {
    const { s, pocket, passes, update } = await setup()
    const added = (await s.run('library.cuttingPreset.add', {
      values: {
        name: 'My alu clearing',
        passType: 'clear',
        toolType: 'flatEndMill',
        diameter: '6 mm',
        fluteCount: 2,
        materialClass: 'aluminum',
        vc: 100,
        fz: 0.005,
        plunge: 0.25,
        ap: 0.15,
        ae: 0.3,
      },
    })) as { id: string; revision: number }
    expect(added.id).toMatch(/^preset-/)
    const clear = passes().find((p) => p.type === 'clear')!
    await update([{ id: clear.id, feeds: { preset: added.id } }])
    const applied = appliedOf(passes().find((x) => x.id === clear.id))!
    expect(applied).toMatchObject({ id: added.id, source: 'library', revision: 1 })
    const lookup = s.library.lookup.bind(s.library)
    const candidates = () => {
      const c = findPreset(added.id, lookup)
      return c === undefined ? [] : [c]
    }
    expect(presetState(applied, candidates())).toBe('current')
    // the preset edited in the library (Save as preset… again): revision 2
    await s.run('library.cuttingPreset.update', {
      id: added.id,
      revision: 1,
      values: {
        name: 'My alu clearing',
        passType: 'clear',
        toolType: 'flatEndMill',
        materialClass: 'aluminum',
        vc: 110,
        fz: 0.005,
        plunge: 0.25,
      },
    })
    expect(presetState(applied, candidates())).toBe('changed')
    const before = pocket().feeds['spindleSpeed']!.value
    await update([{ id: clear.id, feeds: { preset: added.id } }])
    const again = appliedOf(passes().find((x) => x.id === clear.id))!
    expect(again.revision).toBe(2)
    expect(presetState(again, candidates())).toBe('current')
    expect(pocket().feeds['spindleSpeed']!.value).toBeGreaterThan(before)
    // removed from the library: missing (the copy keeps cutting)
    await s.run('library.cuttingPreset.remove', { id: added.id, revision: 2, confirm: true })
    expect(presetState(again, candidates())).toBe('missing')
    expect(pocket().feeds['spindleSpeed']).toMatchObject({ source: 'preset' })
  })

  it('refuses an unknown preset and one for another pass family or tool type', async () => {
    const { passes, fail } = await setup()
    const clear = passes().find((p) => p.type === 'clear')!
    const e1 = await fail([{ id: clear.id, feeds: { preset: 'nope' } }], 'input.malformed')
    expect(e1.issues[0]).toMatchObject({ rule: 'unknownPreset' })
    const e2 = await fail(
      [{ id: clear.id, feeds: { preset: 'builtin-drill-drill-aluminum' } }],
      'plan.pass',
    )
    expect(e2.issues[0]).toMatchObject({ rule: 'presetNotFor' })
    const e3 = await fail(
      [{ id: clear.id, feeds: { preset: 'builtin-walls-flatendmill-aluminum' } }],
      'plan.pass',
    )
    expect(e3.issues[0]).toMatchObject({ rule: 'presetNotFor' })
  })

  it('AC6: an adaptive built-in switches the pocket’s clearing to adaptive; AC7: a profile’s too', async () => {
    const { s, planId, listed, pocket, passes, update } = await setup()
    const clear = passes().find((p) => p.type === 'clear')!
    expect(pocket().strategy['clearing']).not.toBe('adaptive')
    await update([
      { id: clear.id, feeds: { preset: 'builtin-clear-adaptive-flatendmill-aluminum' } },
    ])
    expect(pocket().strategy['clearing']).toBe('adaptive')
    expect(pocket().presetName).toBe('Adaptive clearing · Aluminium · flat')
    // the optimal load 0.1 D on the 6 mm tool, at most (adaptive's 50 % start in a metal lowers it)
    const ae = pocket().feeds['stepover']!
    expect(ae.source).toBe('preset')
    expect(ae.value).toBeGreaterThan(0)
    expect(ae.value).toBeLessThanOrEqual(0.6)
    // AC7: a profile's cutting pass takes the clearing strategy: the preset turns its slot adaptive
    const profile = () => listed().find((o) => o.kind === 'profile')!
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: profile().id,
      toolLibraryItemId: s.tools.flat6,
    })
    const cut = operationPasses(s.plan(planId), { id: profile().id }).find(
      (p) => p.type === 'profile',
    )!
    const onProfile = (passArgs: object[]) =>
      s.run('plan.operation.update', { planId, planOperationId: profile().id, passes: passArgs })
    expect(profile().strategy['clearing']).toBeUndefined()
    await onProfile([
      { id: cut.id, feeds: { preset: 'builtin-clear-adaptive-flatendmill-aluminum' } },
    ])
    expect(profile().strategy['clearing']).toBe('adaptive')
    expect(profile().presetName).toBe('Adaptive clearing · Aluminium · flat')
    // back to offset: the slot would be cut at the raised feed, so the preset is dropped
    expect(await onProfile([{ id: cut.id, params: { clearing: 'offset' } }])).toEqual({
      presetsDropped: [{ passId: cut.id, preset: 'Adaptive clearing · Aluminium · flat' }],
    })
  })

  it('AC6: switching the clearing back to offset drops an adaptive preset (a slot at its raised feed), reported', async () => {
    const { pocket, passes, update } = await setup()
    const clear = passes().find((p) => p.type === 'clear')!
    const adaptive = 'builtin-clear-adaptive-flatendmill-aluminum'
    const before = pocket().feeds
    await update([{ id: clear.id, feeds: { preset: adaptive } }])
    const raised = pocket().feeds['feedRate']!
    expect(raised.source).toBe('preset')
    // another edit that keeps adaptive: kept, nothing reported
    expect(await update([{ id: clear.id, params: { bothWays: 'on' } }])).toEqual({})
    expect(appliedOf(passes().find((p) => p.id === clear.id))?.id).toBe(adaptive)
    // back to offset: dropped and reported; the feeds resolve as without it
    const r = await update([{ id: clear.id, params: { clearing: 'offset' } }])
    expect(r).toEqual({
      presetsDropped: [{ passId: clear.id, preset: 'Adaptive clearing · Aluminium · flat' }],
    })
    expect(appliedOf(passes().find((p) => p.id === clear.id))).toBeUndefined()
    expect(pocket().presetName).not.toBe('Adaptive clearing · Aluminium · flat')
    // (as before the preset: the tool's own aluminium preset again)
    expect(pocket().feeds).toEqual(before)
    expect(pocket().feeds['feedRate']!.value).not.toBe(raised.value)
    // the reverse: an offset preset stays when the pass turns adaptive (the generator caps it)
    await update([{ id: clear.id, feeds: { preset: 'builtin-clear-flatendmill-aluminum' } }])
    expect(await update([{ id: clear.id, params: { clearing: 'adaptive' } }])).toEqual({})
    expect(appliedOf(passes().find((p) => p.id === clear.id))?.id).toBe(
      'builtin-clear-flatendmill-aluminum',
    )
  })

  it('auto mode, a tool preset or null clear it; a tool change clears it', async () => {
    const { s, planId, pocket, passes, update } = await setup()
    const id = passes().find((p) => p.type === 'clear')!.id
    const preset = 'builtin-clear-flatendmill-aluminum'
    const has = () => appliedOf(passes().find((x) => x.id === id)) !== undefined
    await update([{ id, feeds: { preset } }])
    await update([{ id, feeds: { auto: true } }])
    expect(has()).toBe(false)
    await update([{ id, feeds: { preset } }])
    await update([{ id, feeds: { presetName: 'Alu finish' } }])
    expect(has()).toBe(false)
    expect(pocket().presetName).toBe('Alu finish')
    await update([{ id, feeds: { preset } }])
    expect(pocket().presetName).not.toBe('Alu finish')
    await update([{ id, feeds: { preset: null } }])
    expect(has()).toBe(false)
    await update([{ id, feeds: { preset } }])
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: pocket().id,
      toolLibraryItemId: s.tools.bull6,
    })
    expect(has()).toBe(false)
  })

  it('plan.operation.feeds.get ranks presets for the cutting pass', async () => {
    const { s, planId, pocket } = await setup()
    const r = s.query('plan.operation.feeds.get', { planId, planOperationId: pocket().id }) as {
      presets: { id: string; source: string; match: { tool: string; material: string } }[]
      unreadablePresets: number
    }
    expect(r.unreadablePresets).toBe(0)
    expect(r.presets.length).toBeGreaterThan(0)
    expect(r.presets.length).toBeLessThanOrEqual(8)
    // the tool's own aluminum preset (same tool, same class) ranks first
    expect(r.presets[0]).toMatchObject({
      source: 'tool',
      match: { tool: 'same', material: 'class' },
    })
    expect(r.presets.some((p) => p.id === 'builtin-clear-flatendmill-aluminum')).toBe(true)
  })

  it('Save as preset: the values in use as ratios; applied again they give the same values', async () => {
    const { s, planId, pocket, passes, update } = await setup()
    const p = pocket()
    const clear = passes().find((x) => x.type === 'clear')!
    const values = Object.fromEntries(
      Object.entries(p.feeds).flatMap(([f, v]) => (v === null ? [] : [[f, v.value]])),
    )
    const save = presetToSave({
      plan: s.plan(planId),
      name: 'Saved clearing',
      passType: 'clear',
      toolSnapshotId: s.plan(planId).setups[0]!.operations.find((o) => o.id === p.id)!.tool,
      values,
      params: { direction: 'conventional', helixDiameter: { source: '4 mm' } },
      provenance: 'recommended',
      key: { exactTool: true, materialName: true, machine: true },
    })!
    expect(save).toMatchObject({
      passType: 'clear',
      provenance: 'recommended',
      toolType: 'flatEndMill',
      toolId: s.tools.flat6,
      diameter: '6 mm',
      materialClass: 'aluminum',
      materialName: '6061-T6',
      machineId: s.machineId,
      params: { direction: 'conventional', helixDiameter: '4 mm' },
    })
    const added = (await s.run('library.cuttingPreset.add', { values: save })) as { id: string }
    await update([{ id: clear.id, feeds: { preset: added.id } }])
    const after = pocket()
    for (const f of ['spindleSpeed', 'feedRate', 'stepdown', 'stepover'])
      expect(after.feeds[f]!.value, f).toBeCloseTo(values[f]!, 0)
    expect(after.strategy['direction']).toBe('conventional')
  })

  it('a preset saved from auto mode keeps its findings when applied: fitted to the power as auto is (PW12 follow-up)', async () => {
    // the user's report: auto mode at a power-fitted stepdown (99.9 % load, the feed at the
    // machine max) saved and applied showed "Spindle power exceeded": the copy's stepdown is
    // rounded to 0.01 mm (0.5855 → 0.59), 100.7 % load. A weak machine in softwood reproduces it.
    const s = await planSetup({
      stock: { ...testStock(), name: 'Pine', material: { name: 'Pine', class: 'softwood' } },
    })
    const { kind: _, ...m } = machineValues()
    const machine = (await s.run('library.machine.add', {
      values: libraryInput({
        ...m,
        name: 'Weak router',
        maxFeedRate: { x: feed('2000'), y: feed('2000'), z: feed('1500') },
        spindle: {
          control: 'manual',
          minSpeed: rpm('8000'),
          maxSpeed: rpm('24000'),
          power: watt('300'),
        },
      }),
    })) as { id: string }
    const planId = await s.create({ machineLibraryItemId: machine.id })
    const list = () =>
      (s.query('plan.operation.list', { planId }) as { operations: Listed[] }).operations
    const pocket = () => list().find((o) => o.kind === 'pocket')!
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: pocket().id,
      toolLibraryItemId: s.tools.flat6,
    })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket().id,
      passes: [{ id: cutPassOf(s.plan(planId), { id: pocket().id })!.id, feeds: { auto: true } }],
    })
    const findings = () =>
      (
        s.query('plan.warning.list', { planId }) as {
          warnings: { code: string; planOperationId?: string }[]
        }
      ).warnings
        .filter((w) => w.planOperationId === pocket().id && w.code !== 'feeds.feedClamped')
        .map((w) => w.code)
        .sort()
    const auto = pocket()
    expect(auto.auto).toBe('on')
    const before = findings()
    expect(before).not.toContain('feeds.powerExceeded')
    const values = Object.fromEntries(
      Object.entries(auto.feeds).flatMap(([f, v]) => (v === null ? [] : [[f, v.value]])),
    )
    // the stepdown fitted to the power lies where the copy's rounding goes up
    expect(values['stepdown']!).toBeLessThan(Math.round(values['stepdown']! * 100) / 100)
    const save = presetToSave({
      plan: s.plan(planId),
      name: 'Pine clearing',
      passType: 'clear',
      toolSnapshotId: s.plan(planId).setups[0]!.operations.find((o) => o.id === auto.id)!.tool,
      values,
      params: {},
      provenance: 'recommended',
      key: { exactTool: false, materialName: false, machine: false },
    })!
    const added = (await s.run('library.cuttingPreset.add', { values: save })) as { id: string }
    const clear = cutPassOf(s.plan(planId), { id: auto.id })!
    await s.run('plan.operation.update', {
      planId,
      planOperationId: auto.id,
      passes: [{ id: clear.id, feeds: { preset: added.id } }],
    })
    const applied = pocket()
    expect(applied.auto).toBe('off')
    expect(appliedOf(cutPassOf(s.plan(planId), { id: auto.id }))?.provenance).toBe('recommended')
    // the same findings; the stepdown lowered to fit the power, marked adapted
    expect(findings()).toEqual(before)
    expect(applied.feeds['stepdown']).toMatchObject({
      source: 'preset',
      adapted: { reason: 'power' },
    })
    expect(applied.feeds['stepdown']!.value).toBeLessThanOrEqual(values['stepdown']!)
  })
})
