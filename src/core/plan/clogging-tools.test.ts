// Alpha stage 1d, TP4/SF10: the app gave a roughing pass in aluminium the six-flute finishing mill,
// then warned that it clogs. Choice and warning now ask one rule (`clogsInClosedCut`).
// Doc: docs/architecture/feeds-speeds.md#hobby-metal-cutting-hardening-df131
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { feed, len, libraryInput, machineValues, num, rpm, watt } from '../library/library.fixture'
import type { PlanWarning } from './checks'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

const flat = (name: string, d: string, flutes: string, presets: object[] = []) => ({
  name,
  type: 'flatEndMill' as const,
  diameter: len(d),
  fluteLength: len('20'),
  overallLength: len('50'),
  fluteCount: num(flutes),
  toolMaterial: 'carbide' as const,
  presets,
})
const aluminumPreset = {
  name: 'Finishing',
  materialClass: 'aluminum',
  spindleSpeed: rpm('18000'),
  feedRate: feed('600'),
  plungeRate: feed('100'),
  stepdown: len('0.3'),
}
const SMALL = flat('Flat 3 1F', '3', '1')
const ONE = flat('Flat 6 1F', '6', '1')
const SIX = flat('Finisher 8 6F', '8', '6')
const SIX_PRESET = flat('Finisher 8 6F', '8', '6', [aluminumPreset])

type Suggested = { name: string; reasons: string[] }

/** A 40 × 30 × 6 pocket in `material` with `tools` in the library, planned on a router or a mill. */
async function job(
  material: 'aluminum' | 'brass' | 'softwood',
  tools: readonly object[],
  o: { own?: string; rigidity?: 'hobby' | 'benchMill' } = {},
) {
  const s = await planSetup({
    part: false,
    services: { region2d },
    stock: {
      name: 'Block',
      shape: 'block',
      length: '80',
      width: '60',
      thickness: '15',
      material: { name: material, class: material },
    },
  })
  // only this job's tools: the fixture's own go
  for (const id of Object.values(s.tools))
    await s.run('library.tool.remove', { id, confirm: true, revision: 1 })
  const ids: Record<string, string> = {}
  for (const t of tools as { name: string }[])
    ids[t.name] = (
      (await s.run('library.tool.add', { values: libraryInput(t) })) as { id: string }
    ).id
  const { kind: _, ...m } = machineValues()
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({
      ...m,
      name: 'Machine',
      maxFeedRate: { x: feed('3000'), y: feed('3000'), z: feed('1000') },
      spindle: {
        control: 'gcode',
        minSpeed: rpm('6200'),
        maxSpeed: rpm('29300'),
        power: watt('700'),
      },
      rigidity: o.rigidity ?? 'hobby',
    }),
  })) as { id: string }
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '30'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '6',
    ...(o.own === undefined ? {} : { tool: { kind: 'specific', toolLibraryItemId: ids[o.own] } }),
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const op = s.plan(planId).setups[0]!.operations[0]!
  const nameOf = (id: string | undefined) =>
    s.plan(planId).snapshots.find((x) => x.id === id)?.values.name
  const suggest = (planOperationId = op.id) =>
    (s.query('plan.tool.suggest', { planId, planOperationId }) as { tools: Suggested[] }).tools
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  /** Adds a roughing pass; its tool's name. */
  const rough = async () => {
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [{ type: 'rough' }],
    })
    return nameOf(s.plan(planId).setups[0]!.passes.find((p) => p.type === 'rough')?.tool)
  }
  return { opId: op.id, tool: nameOf(op.tool), suggest, warnings, rough }
}

describe('tools that clog in aluminium (TP4, SF10)', () => {
  it.each([
    ['no preset', SIX],
    ['an aluminium preset', SIX_PRESET],
  ])('a roughing pass gets the one-flute mill, not the six-flute (%s)', async (_, six) => {
    const j = await job('aluminum', [SMALL, ONE, six], { own: 'Flat 3 1F' })
    expect(await j.rough()).toBe('Flat 6 1F')
    expect(j.warnings().filter((w) => w.code === 'feeds.manyFlutes')).toEqual([])
    // the user may still choose it: last, with the reason
    const list = j.suggest(`${j.opId}_rough`)
    expect(list.map((t) => t.name).at(-1)).toBe('Finisher 8 6F')
    expect(list.at(-1)!.reasons).toContain('its flutes clog with aluminium chips here')
  })

  it('only a clogging mill left: the pass waits for a tool', async () => {
    const j = await job('aluminum', [flat('Flat 4 4F', '4', '4'), SIX], { own: 'Flat 4 4F' })
    expect(await j.rough()).toBeUndefined()
    expect(j.warnings().map((w) => w.code)).toContain('plan.roughingNoTool')
  })

  it('an operation that roughs itself: Design and Plan take the one-flute mill', async () => {
    const j = await job('aluminum', [SIX, ONE])
    expect(j.tool).toBe('Flat 6 1F')
    expect(j.suggest().map((t) => t.name)).toEqual(['Flat 6 1F', 'Finisher 8 6F'])
  })

  it('a preset does not hide the warning', async () => {
    const j = await job('aluminum', [SIX_PRESET])
    expect(j.tool).toBe('Finisher 8 6F')
    expect(j.warnings().map((w) => w.code)).toContain('feeds.manyFlutes')
  })

  it('other materials and a rigid mill keep the largest', async () => {
    for (const j of [
      await job('softwood', [SMALL, ONE, SIX], { own: 'Flat 3 1F' }),
      await job('brass', [SMALL, ONE, SIX], { own: 'Flat 3 1F' }),
      await job('aluminum', [SMALL, ONE, SIX], { own: 'Flat 3 1F', rigidity: 'benchMill' }),
    ])
      expect(await j.rough()).toBe('Finisher 8 6F')
  })
})
