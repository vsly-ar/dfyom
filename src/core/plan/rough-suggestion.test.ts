// @module-tag heavy
// FR3 (docs/modes/rough-suggestion.md): a roughing pass suggested by the time of a generated
// trial. The measured case of proposal-fits-and-repeats.md § 2 (the typical-parts research of
// 2026-12-14): a 92 × 62 × 21 mm ABS cavity with R 2 corners on the 3020 router, the research's
// library; the Flat 1/8 long alone took about 3494 s (4550 s since DF945, 3627 s since DF1426), a 1/4" roughing pass brings it under
// 950 s. Each case generates the plan's toolpaths in process (about 1–3 s).
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { designSetup } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { feed, len, libraryInput, machineValues, num, rpm, watt } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { machiningDTO } from './passes/roughing'
import type { PlanDTO } from './plan.dto'
import { SUGGEST_MIN_SAVED, SUGGEST_MIN_SHARE, TOOL_CHANGE_SECONDS } from './rough-suggestion'

const region2d = nodeRegion2d()
const ui = uiSource()

const flat = (name: string, d: string, flute: string, oal: string, presets: object[] = []) => ({
  name,
  type: 'flatEndMill' as const,
  diameter: len(d),
  fluteLength: len(flute),
  overallLength: len(oal),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets,
})
/** The research library's flat end mills (2026-12-14 § Setup used). */
const QUARTER = flat('Flat 1/4', '6.35', '25', '60')
const EIGHTH = flat('Flat 1/8', '3.175', '12', '38')
const EIGHTH_LONG = flat('Flat 1/8 long', '3.175', '22', '50')
const SMALL = [flat('Flat 2', '2', '8', '38'), flat('Flat 1', '1', '3', '38')]
/**
 * The user's shop limit: an extra-long 1/4" at 500 mm/min, its preset's feed and (DF860) its max
 * feed, which feed by engagement never passes.
 */
const QUARTER_CAPPED = {
  ...flat('Flat 1/4 XL', '6.35', '32', '75', [
    {
      name: 'ABS capped',
      materialClass: 'plastic',
      spindleSpeed: rpm('18000'),
      feedRate: feed('500'),
      plungeRate: feed('200'),
      stepdown: len('3'),
      stepover: len('2.5'),
    },
  ]),
  maxFeedRate: feed('500'),
}

type Pocket = { length: string; width: string; depth: string; cornerRadius: string }
const CAVITY: Pocket = { length: '92', width: '62', depth: '21', cornerRadius: '2' }

async function cavity(tools: readonly object[], pockets: readonly Pocket[] = [CAVITY]) {
  const services = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await designSetup({
    services,
    stock: {
      name: 'ABS',
      shape: 'block',
      length: '124',
      width: '70',
      thickness: '25',
      material: { name: 'ABS', class: 'plastic' },
    },
  })
  const ids: string[] = []
  for (const t of tools)
    ids.push(((await s.run('library.tool.add', { values: libraryInput(t) })) as { id: string }).id)
  const { kind: _, ...m } = machineValues()
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({
      ...m,
      name: 'Router 3020',
      travel: { x: len('300'), y: len('200'), z: len('80') },
      rigidity: 'extrusion',
      maxFeedRate: { x: feed('3000'), y: feed('3000'), z: feed('1000') },
      spindle: {
        control: 'manual',
        minSpeed: rpm('6200'),
        maxSpeed: rpm('24000'),
        power: watt('800'),
      },
    }),
  })) as { id: string }
  // side by side along X when there are two (the second a small one)
  const centres =
    pockets.length === 1
      ? [['62', '35']]
      : [
          ['50', '35'],
          ['112', '35'],
        ]
  for (const [i, { depth, ...size }] of pockets.entries())
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: centres[i], ...size },
      depth,
    })
  await s.run('project.apply', {})
  const planId = (
    (await s.run('plan.create', { partId: s.partId, machineLibraryItemId: machine.id })) as {
      planId: string
    }
  ).planId
  const plan = () => s.d.doc.plans[planId]! as PlanDTO
  const query = <T>(name: string, args: object) => expectOk(s.d.query(name, args, ui)).value as T
  const generate = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  }
  /** Seconds and tool name per plan operation of the machining view (current toolpaths only). */
  const times = () => {
    const p = machiningDTO(plan())
    return Object.fromEntries(
      p.setups
        .flatMap((x) => x.operations)
        .map((o) => {
          const got = query<{ toolpath: Toolpath | null; stale: boolean }>('plan.toolpath.get', {
            planId,
            planOperationId: o.id,
          })
          const tool = p.snapshots.find((x) => x.id === o.tool)?.values as { name: string }
          return [
            o.id,
            {
              tool: tool.name,
              seconds: got.stale ? NaN : got.toolpath!.stats.estimatedSeconds,
              toolpath: got.toolpath,
            },
          ]
        }),
    )
  }
  const suggestions = () =>
    query<{ warnings: PlanWarning[] }>('plan.warning.list', { planId }).warnings.filter(
      (w) => w.code === 'plan.roughSuggestion',
    )
  const total = () => Object.values(times()).reduce((a, t) => a + t.seconds, 0)
  return { s, planId, plan, ids, generate, times, total, suggestions }
}

describe('roughing suggestion (FR3)', () => {
  it('the measured cavity: 3627 s with the Flat 1/8 long, at most 950 s after one click', async () => {
    const c = await cavity([QUARTER, EIGHTH, EIGHTH_LONG, ...SMALL])
    // nothing is suggested before a toolpath exists
    expect(c.suggestions()).toEqual([])
    await c.generate()
    const before = c.times()
    const [opId] = Object.keys(before)
    expect(before[opId!]!.tool).toBe('Flat 1/8 long')
    // the research's 3494 s on app 0.5.448; 4550 s since DF945: at its 26 mm stickout (8.2 × D)
    // the long-stickout derate makes its levels shallower; 3627 s since DF1426 (rings 0.5 D apart)
    expect(before[opId!]!.seconds).toBeGreaterThan(3540)
    expect(before[opId!]!.seconds).toBeLessThan(3710)
    const [w, ...more] = c.suggestions()
    expect(more).toEqual([])
    expect(w).toMatchObject({
      severity: 'info',
      planOperationId: opId,
      field: 'passes.rough',
      rule: 'faster',
      params: {
        tool: c.ids[0],
        toolName: 'Flat 1/4',
        diameter: 6.35,
        toolChange: TOOL_CHANGE_SECONDS,
      },
    })
    const p = w!.params as Record<string, number>
    expect(p['seconds']).toBeCloseTo(before[opId!]!.seconds, 0)
    expect(p['suggestedSeconds']).toBeLessThanOrEqual(950)
    expect(p['suggestedSeconds']).toBeCloseTo(p['roughSeconds']! + p['restSeconds']!, 0)
    expect(p['saved']).toBeCloseTo(p['seconds']! - p['suggestedSeconds']! - TOOL_CHANGE_SECONDS, 0)
    expect(w!.message).toContain(
      `plan.operation.update passes [{ type: 'rough', tool: '${c.ids[0]}' }]`,
    )
    // the one click: Add roughing sends the finding's arguments
    await c.s.run('plan.operation.update', {
      planId: c.planId,
      planOperationId: opId,
      passes: [{ type: 'rough', tool: p['tool'] }],
    })
    // the plan's own suggestion is gone (it has a roughing pass now)
    await c.generate()
    expect(c.suggestions()).toEqual([])
    const after = c.times()
    expect(Object.values(after).map((t) => t.tool)).toEqual(['Flat 1/4', 'Flat 1/8 long'])
    // the generated time the note showed is the plan's after the click
    expect(c.total()).toBeLessThanOrEqual(950)
    expect(c.total()).toBeCloseTo(p['suggestedSeconds']!, 0)
  })

  it('a 1/4" with a 500 mm/min max feed is timed and cut at its feeds (DF860)', async () => {
    const free = await cavity([QUARTER, EIGHTH_LONG])
    await free.generate()
    const capped = await cavity([QUARTER_CAPPED, EIGHTH_LONG])
    await capped.generate()
    const [a] = free.suggestions()
    const [b] = capped.suggestions()
    expect(b?.params['toolName']).toBe('Flat 1/4 XL')
    // slower than the free 1/4", and still worth it here
    expect(b!.params['roughSeconds']).toBeGreaterThan(a!.params['roughSeconds'] as number)
    await capped.s.run('plan.operation.update', {
      planId: capped.planId,
      planOperationId: b!.planOperationId,
      passes: [{ type: 'rough', tool: b!.params['tool'] }],
    })
    await capped.generate()
    const rough = Object.values(capped.times())[0]!
    expect(rough.tool).toBe('Flat 1/4 XL')
    const feeds = rough.toolpath!.passes.flatMap((x) =>
      x.moves.flatMap((mv) => ('feed' in mv && mv.kind !== 'drill' ? [mv.feed] : [])),
    )
    // DF860: the tool's max feed holds where feed by engagement (DF165) would raise light
    // stretches up to × 1.5 (before DF860 they ran at 750 mm/min); the trial time is at it too
    expect(feeds).toContain(500)
    expect(Math.max(...feeds)).toBeLessThanOrEqual(500)
    expect(capped.total()).toBeCloseTo(b!.params['suggestedSeconds'] as number, 0)
  })

  it('a tool the setup already uses costs no tool change', async () => {
    // a second pocket with R 4 corners takes the 1/4" itself
    const c = await cavity(
      [QUARTER, EIGHTH_LONG],
      [
        { length: '80', width: '50', depth: '21', cornerRadius: '2' },
        { length: '20', width: '30', depth: '5', cornerRadius: '4' },
      ],
    )
    await c.generate()
    const tools = Object.values(c.times()).map((t) => t.tool)
    expect(tools).toContain('Flat 1/4')
    const [w] = c.suggestions()
    expect(w?.params['toolChange']).toBe(0)
  })

  it('nothing with only 1/8" tools, or under 3 minutes', async () => {
    const eighths = await cavity([EIGHTH, EIGHTH_LONG, ...SMALL])
    await eighths.generate()
    expect(Object.values(eighths.times())[0]!.seconds).toBeGreaterThan(3400)
    expect(eighths.suggestions()).toEqual([])
    const short = await cavity(
      [QUARTER, EIGHTH_LONG],
      [{ length: '30', width: '20', depth: '3', cornerRadius: '2' }],
    )
    await short.generate()
    expect(Object.values(short.times())[0]!.seconds).toBeLessThan(180)
    expect(short.suggestions()).toEqual([])
  })

  it('a changed plan shows no note until its toolpaths are generated again', async () => {
    const c = await cavity([QUARTER, EIGHTH_LONG])
    await c.generate()
    expect(c.suggestions()).toHaveLength(1)
    const opId = Object.keys(c.times())[0]!
    await c.s.run('plan.operation.update', {
      planId: c.planId,
      planOperationId: opId,
      passes: [{ type: 'walls', params: { finishAllowance: '0.3' } }],
    })
    expect(c.suggestions()).toEqual([])
    await c.generate()
    expect(c.suggestions()).toHaveLength(1)
  })

  it('the threshold: 60 s and 20 %', () => {
    expect(SUGGEST_MIN_SAVED).toBe(60)
    expect(SUGGEST_MIN_SHARE).toBe(0.2)
  })
})
