// Spec: FR4 of docs/plans/proposal-fits-and-repeats.md#slot-of-a-new-outline and
// docs/modes/design-v0.2.md#tool-choice-fixes: a new through outside profile takes the width of the
// fastest library flat end mill up to 1/4" (6.35 mm) instead of 6 mm, unless the wider slot leaves
// the stock, touches another operation or does not pass an inside corner. A typed slot width and an
// existing profile never change. The lid's times are the generated toolpath's.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { designSetup, type DesignSetup } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { feed, len, libraryInput, machineValues, num, rpm, watt } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanDTO } from './plan.dto'

const ui = uiSource()
const region2d = nodeRegion2d()

const flat = (name: string, d: string, lcf: string, oal: string, presets: object[] = []) => ({
  name,
  type: 'flatEndMill' as const,
  diameter: len(d),
  fluteLength: len(lcf),
  overallLength: len(oal),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets,
})

/** The typical-parts library (2026-12-14): flat 1/4, 1/8, 1/8 long, 2, 1; no presets. */
const QUARTER = flat('Flat 1/4', '1/4"', '1"', '2 1/2"')
const EIGHTH = flat('Flat 1/8', '1/8"', '1/2"', '1 1/2"')
const EIGHTH_LONG = flat('Flat 1/8 long', '1/8"', '1"', '2"')
const SMALL = [flat('Flat 2', '2', '8', '38'), flat('Flat 1', '1', '3', '38')]
const LIBRARY = [QUARTER, EIGHTH, EIGHTH_LONG, ...SMALL]

/** The user's router (z-headroom / user-alu-pocket facts): 3000 mm/min, 800 W, 6200–24000 rpm. */
function router() {
  const { kind: _, ...m } = machineValues()
  return {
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
  }
}

/** A 140 × 100 lid blank (15 mm hardwood) with `tools` and the router in the library. */
async function lid(
  tools: readonly object[] = LIBRARY,
  units: 'mm' | 'inch' = 'mm',
  stock: { readonly thickness: string; readonly class: string } = {
    thickness: '15',
    class: 'hardwood',
  },
): Promise<{ s: DesignSetup; machineId: string }> {
  const s = await designSetup({
    units,
    services: {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    },
    stock: {
      name: 'Lid',
      shape: 'block',
      length: '140',
      width: '100',
      thickness: stock.thickness,
      material: { name: stock.class, class: stock.class },
    },
  })
  for (const t of tools) await s.run('library.tool.add', { values: libraryInput(t) })
  const machine = (await s.run('library.machine.add', { values: libraryInput(router()) })) as {
    id: string
  }
  return { s, machineId: machine.id }
}

/** The lid's outline: 120 × 80, corners R6, through, outside. */
const outline = (s: DesignSetup, extra: object = {}, size = ['120', '80']) =>
  s.run('design.profile.add', {
    partId: s.partId,
    side: 'outside',
    shape: {
      kind: 'rectangle',
      center: ['70', '50'],
      length: size[0],
      width: size[1],
      cornerRadius: '6',
    },
    ...extra,
  }) as Promise<{ operationId: string }>

const slot = (s: DesignSetup, id = 'profile1') =>
  (s.op(id) as unknown as { slotWidth: { source: string } }).slotWidth.source

/** The outline's plan operation: its generated time and its tool's Ø. */
async function cut(
  s: DesignSetup,
  machineId: string,
): Promise<{ seconds: number; d: number; fastest: number }> {
  await s.run('project.apply', {})
  const { planId } = (await s.run('plan.create', {
    partId: s.partId,
    machineLibraryItemId: machineId,
  })) as { planId: string }
  const plan = (): PlanDTO => s.d.doc.plans[planId]!
  const op = plan().setups[0]!.operations.find((o) => o.designOperationIds.includes('profile1'))!
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const q = (name: string, args: object) => expectOk(s.d.query(name, args, ui)).value
  const tp = (q('plan.toolpath.get', { planId, planOperationId: op.id }) as { toolpath: Toolpath })
    .toolpath
  const feeds = q('plan.operation.feeds.get', { planId, planOperationId: op.id }) as {
    inputs: { diameter: number }
  }
  const fastest = Math.max(
    ...tp.passes.flatMap((p) => p.moves.map((m) => ('feed' in m ? (m.feed as number) : 0))),
  )
  return { seconds: tp.stats.estimatedSeconds, d: feeds.inputs.diameter, fastest }
}

describe('slot of a new outline by time (FR4 acceptance)', () => {
  it('a new lid outline takes the 1/4" slot and at most 130 s, no field touched', async () => {
    const { s, machineId } = await lid()
    await outline(s)
    expect(slot(s)).toBe('6.35 mm')
    const { seconds, d } = await cut(s, machineId)
    expect(d).toBeCloseTo(6.35, 6)
    // 113.5 s at 0.5.481
    expect(seconds).toBeLessThanOrEqual(130)
  }, 60_000)

  it('today: the 6 mm slot typed takes the 1/8" long tool and over 500 s', async () => {
    const { s, machineId } = await lid()
    await outline(s, { slotWidth: '6' })
    expect(slot(s)).toBe('6')
    const { seconds, d } = await cut(s, machineId)
    expect(d).toBeCloseTo(3.175, 6)
    // 754 s since DF945 derates its 26.4 mm stickout (549.5 s at 0.5.481)
    expect(seconds).toBeGreaterThan(500)
  }, 60_000)
})

describe('a text inside the outline', () => {
  it.each(['5', '8', 'i'])('%s does not narrow the slot (TP2)', async (text) => {
    const { s } = await lid()
    await s.run('design.text.set', { partId: s.partId, text })
    await outline(s)
    expect(slot(s)).toBe('6.35 mm')
  })
})

describe('when the slot stays 6 mm', () => {
  it('a library with only 1/8" end mills gives today’s result', async () => {
    const { s } = await lid([EIGHTH, EIGHTH_LONG])
    await outline(s)
    expect(slot(s)).toBe('6 mm')
  })

  it('a 1/4" held at 250 mm/min by its preset is slower than the 1/8": no wider slot', async () => {
    // the user's extra-long 1/4" compression bit: its preset caps the feed the plan would use
    const capped = flat('Compression 1/4 XL', '1/4"', '1 1/4"', '3"', [
      {
        name: 'Hardwood',
        materialClass: 'hardwood',
        spindleSpeed: rpm('18000'),
        // DF945: at 500 it beats the 1/8", whose 26.4 mm stickout (8.3 × D) now limits its depth
        feedRate: feed('250'),
        plungeRate: feed('200'),
        stepdown: len('1.5'),
      },
    ])
    const { s } = await lid([capped, EIGHTH, EIGHTH_LONG])
    await outline(s)
    expect(slot(s)).toBe('6 mm')
  })

  it('the auto choice in the wider slot would still take the 1/8" (its preset ranks first)', async () => {
    const preset = {
      name: 'Hardwood',
      materialClass: 'hardwood',
      spindleSpeed: rpm('18000'),
      feedRate: feed('1000'),
      plungeRate: feed('300'),
      stepdown: len('1'),
    }
    const { s } = await lid([QUARTER, flat('Flat 1/8 long', '1/8"', '1"', '2"', [preset])])
    await outline(s)
    expect(slot(s)).toBe('6 mm')
  })

  it('the wider slot would leave the stock', async () => {
    const { s } = await lid()
    // 6.2 mm of margin round the outline: 6 mm stays inside, 6.35 runs out
    await outline(s, {}, ['127.6', '87.6'])
    expect(slot(s)).toBe('6 mm')
  })

  it('the wider slot would touch another operation', async () => {
    const { s } = await lid()
    // a Ø 4 hole in the offcut 6.2 mm from the outline's right edge (x 130)
    await s.run('design.drilling.add', { partId: s.partId, center: ['138.2', '50'], diameter: '4' })
    await outline(s)
    expect(slot(s)).toBe('6 mm')
  })

  it('the wider tool does not pass an inside corner of the outline', async () => {
    const { s } = await lid()
    // a notch R 3.1 in the outline's edge: the 1/8" passes it, the 1/4" (R 3.175) does not
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [
        { kind: 'rectangle', center: ['0', '0'], length: '120', width: '80', cornerRadius: '6' },
        { kind: 'circle', center: ['0', '40'], diameter: '6.2', op: 'subtract' },
      ],
    })
    await s.run('design.profile.add', {
      partId: s.partId,
      side: 'outside',
      shape: { kind: 'named', shapeId: 'shape1', center: ['70', '50'] },
    })
    expect(slot(s)).toBe('6 mm')
  })

  it('a typed slot width is never changed, nor an existing profile', async () => {
    const { s } = await lid()
    await outline(s, { slotWidth: '6 mm' })
    expect(slot(s)).toBe('6 mm')
    await s.run('design.profile.update', {
      partId: s.partId,
      operationId: 'profile1',
      shape: { kind: 'rectangle', center: ['70', '50'], length: '118', width: '78' },
    })
    expect(slot(s)).toBe('6 mm')
  })

  it('an inside profile or a step keeps the default', async () => {
    const { s } = await lid()
    await s.run('design.profile.add', {
      partId: s.partId,
      side: 'inside',
      shape: { kind: 'rectangle', center: ['70', '50'], length: '60', width: '40' },
    })
    await outline(s, { depth: '5' })
    expect(slot(s, 'profile1')).toBe('6 mm')
    expect(slot(s, 'profile2')).toBe('6 mm')
  })

  it('an inch project keeps 1/4"', async () => {
    const { s } = await lid(LIBRARY, 'inch')
    await outline(s)
    expect(slot(s)).toBe('1/4"')
  })
})

describe('a tool max feed (DF860) in the timing', () => {
  // the user's extra-long 1/4" compression bit, capped at 500 mm/min, no preset (calculator)
  const capped = { ...flat('Compression 1/4 XL', '1/4"', '1 1/4"', '3"'), maxFeedRate: feed('500') }

  it('times the capped bit at its cap and cuts it there', async () => {
    const { s, machineId } = await lid([capped, EIGHTH, EIGHTH_LONG])
    await outline(s)
    // DF876: the cap does not deepen the cut. DF945: the 1/8" long reaches 26.4 mm out (8.3 × D)
    // and cuts shallower for it, so the capped 1/4" is the faster one
    expect(slot(s)).toBe('6.35 mm')
    const wide = await cut(s, machineId)
    expect(wide.d).toBeCloseTo(6.35, 6)
    expect(wide.fastest).toBeLessThanOrEqual(500 + 1e-9)
    const typed = await lid([capped, EIGHTH, EIGHTH_LONG])
    await outline(typed.s, { slotWidth: '6' })
    const narrow = await cut(typed.s, typed.machineId)
    expect(narrow.d).toBeCloseTo(3.175, 6)
    // 599 s against 754 s
    expect(wide.seconds).toBeLessThan(narrow.seconds)
  }, 60_000)

  it('a lower cap makes it slower than the 1/8": the slot stays 6 mm', async () => {
    const { s } = await lid([{ ...capped, maxFeedRate: feed('400') }, EIGHTH, EIGHTH_LONG])
    await outline(s)
    expect(slot(s)).toBe('6 mm')
  })
})

describe('each slot with the tool that is cut in it (alpha TP3)', () => {
  const quarter = (name: string, d: string, lcf: string, oal: string, flutes: string) => ({
    ...flat(name, d, lcf, oal),
    fluteCount: num(flutes),
  })
  // two 1/4" end mills as measured, the long one a little wider
  const SHORT = quarter('1/4 1F', '6.22', '20', '50', '1')
  const XL = quarter('1/4 XL', '6.31', '32', '75', '2')
  const sheet = (tools: readonly object[]) =>
    lid(tools, 'mm', { thickness: '3', class: 'aluminum' })

  it('a thin aluminium outline takes the 1/4" in a slot of its own width', async () => {
    const { s, machineId } = await sheet([SHORT, XL, quarter('1/8 4F', '1/8"', '12', '38', '4')])
    await outline(s)
    // before: the XL's 6.31 mm slot was timed with the shorter 1/4", which cuts it in two laps
    expect(slot(s)).toBe('6.22 mm')
    const wide = await cut(s, machineId)
    expect(wide.d).toBeCloseTo(6.22, 6)
    const typed = await sheet([SHORT, XL, quarter('1/8 4F', '1/8"', '12', '38', '4')])
    await outline(typed.s, { slotWidth: '6' })
    // 825 s against 2075 s
    expect(wide.seconds).toBeLessThan(0.5 * (await cut(typed.s, typed.machineId)).seconds)
  }, 60_000)

  it('also where the wider slot was already faster than the default', async () => {
    const { s } = await sheet([SHORT, XL, quarter('1/8 1F', '1/8"', '12', '38', '1')])
    await outline(s)
    expect(slot(s)).toBe('6.22 mm')
  })

  it('a 1/4" the plan would warn about makes no slot wider', async () => {
    const { s } = await sheet([
      quarter('1/4 3F', '1/4"', '19', '50', '3'),
      quarter('1/8 2F', '1/8"', '12', '38', '2'),
    ])
    await outline(s)
    expect(slot(s)).toBe('6 mm')
  })
})
