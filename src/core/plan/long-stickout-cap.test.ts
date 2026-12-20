// @module-tag heavy
// Spec: docs/architecture/feeds-speeds.md#a-tool-cap-never-deepens-the-cut-hardening-df876 and
// #long-stickout-hardening-df877-df884: the user's extra-long 1/4" compression bit (Ø 6.31, 62 mm
// stickout) in hardwood on the 3020 (hobby, 6200–29,300 rpm, 700 W, 3000 mm/min X/Y) with its
// 500 mm/min max feed. Before DF876 the cap raised the stepdown 0.95 → 3.155 mm (at 500 mm/min the
// power no longer bound, so the rigidity's 0.5 D was used) and the 21 mm pocket ran with 3.3×
// deeper passes. Each case generates and exports a real plan (about 1–3 s).
import { describe, expect, it } from 'vitest'
import { Ok, type AsyncAppResult } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { designSetup } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { feed, len, libraryInput, machineValues, num, rpm, watt } from '../library/library.fixture'
import type { ExportFiles } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'

const region2d = nodeRegion2d()
const ui = uiSource()

/** The user's library tool "extralong 1/4" (compression)" (2 flutes, 50 mm flutes, OAL 102). */
const BIT = (capped: boolean) => ({
  name: 'extralong 1/4"',
  type: 'flatEndMill',
  diameter: len('6.31'),
  fluteLength: len('50'),
  overallLength: len('102'),
  maxStickout: len('62'),
  fluteCount: num('2'),
  toolMaterial: 'carbide',
  presets: [],
  ...(capped ? { maxFeedRate: feed('500') } : {}),
})

interface Run {
  readonly stepdown: number
  readonly feedRate: number
  readonly spindleSpeed: number
  readonly seconds: number
  readonly gcode: string
  readonly warnings: readonly PlanWarning[]
  readonly why: readonly { factor: string; effect: string }[]
}

/** A 92 × 62 × 21 mm pocket in hardwood with the bit, auto mode; generated and exported. */
async function run(capped: boolean): Promise<Run> {
  const written: string[] = []
  const files: ExportFiles = {
    write(target, text) {
      written.push(text)
      return Promise.resolve(Ok({ filePath: target })) as AsyncAppResult<{ filePath: string }>
    },
  }
  const s = await designSetup({
    services: {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
      exportFiles: files,
    },
    stock: {
      name: 'Oak',
      shape: 'block',
      length: '124',
      width: '90',
      thickness: '25',
      material: { name: 'Oak', class: 'hardwood' },
    },
  })
  await s.run('library.tool.add', { values: libraryInput(BIT(capped)) })
  const { kind: _, ...m } = machineValues()
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({
      ...m,
      name: '3020 Nova',
      travel: { x: len('300'), y: len('200'), z: len('80') },
      rigidity: 'hobby',
      maxFeedRate: { x: feed('3000'), y: feed('3000'), z: feed('1000') },
      spindle: {
        control: 'manual',
        minSpeed: rpm('6200'),
        maxSpeed: rpm('29300'),
        power: watt('700'),
      },
    }),
  })) as { id: string }
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['62', '45'],
      length: '92',
      width: '62',
      cornerRadius: '4',
    },
    depth: '21',
  })
  await s.run('project.apply', {})
  const { planId } = (await s.run('plan.create', {
    partId: s.partId,
    machineLibraryItemId: machine.id,
  })) as { planId: string }
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  expectOk(await s.d.dispatch('plan.export', { planId, target: '/out/p.nc' }, ui))
  const [op] = (
    s.d.query('plan.operation.list', { planId }, ui).unwrap().value as {
      operations: {
        id: string
        feeds: Record<string, { value: number } | null>
        why?: { factor: string; effect: string }[]
      }[]
    }
  ).operations
  const tp = s.d.query('plan.toolpath.get', { planId, planOperationId: op!.id }, ui).unwrap()
    .value as { toolpath: Toolpath }
  const warnings = (
    s.d.query('plan.warning.list', { planId }, ui).unwrap().value as { warnings: PlanWarning[] }
  ).warnings
  const value = (f: string) => op!.feeds[f]!.value
  return {
    stepdown: value('stepdown'),
    feedRate: value('feedRate'),
    spindleSpeed: value('spindleSpeed'),
    seconds: tp.toolpath.stats.estimatedSeconds,
    gcode: written[0]!,
    warnings,
    why: op!.why ?? [],
  }
}

/** Every F word of the program. */
const feeds = (gcode: string): number[] =>
  [...gcode.matchAll(/F(\d+(?:\.\d+)?)/g)].map((x) => Number(x[1]))

describe('the user\'s extra-long 1/4" with its 500 mm/min max feed (DF876, DF877)', () => {
  it('runs no deeper than without the cap, within its reach limit, every F ≤ 500', async () => {
    const free = await run(false)
    const capped = await run(true)
    // DF945: 62 mm is its max; the plan recommends 51 mm (50 mm flutes + 1), 8.1 × D.
    // DF884: the reach limit 6.31 × (3·D / 51)^1.5 = 1.43 mm is below the
    // rigidity's 0.5 D, the power's 0.952 mm binds; with the cap the same (the cap moves no
    // depth, DF876). Before DF884: × 0.25 → 0.789 mm.
    expect(free.stepdown).toBeCloseTo(0.952, 3)
    expect(capped.stepdown).toBeCloseTo(free.stepdown, 9)
    expect(capped.stepdown).toBeLessThanOrEqual(free.stepdown)
    expect(free).toMatchObject({ feedRate: 3000 })
    expect(capped).toMatchObject({ feedRate: 500, spindleSpeed: 6200 })
    expect(capped.why).toContainEqual({ factor: 'Long stickout', effect: 'Stepdown 1.427 mm' })
    // DF945: nothing to check about a stickout
    expect(capped.why.some((w) => w.effect.includes('check the stickout'))).toBe(false)
    // every posted F at most the cap
    const fs = feeds(capped.gcode)
    expect(fs.length).toBeGreaterThan(0)
    expect(Math.max(...fs)).toBeLessThanOrEqual(500)
    // DF877 wording: the finishing note names the tool's cap, never a machine limit to raise
    const rub = capped.warnings.find((w) => w.rule === 'finishRubbing')!
    expect(rub.message).toContain("the tool's max feed 500 mm/min stops a faster finishing feed")
    expect(rub.message).not.toContain('X/Y feed limit')
    // the honest time: 0.952 mm levels at 500 mm/min (before DF876: 3.155 mm levels, 2117 s)
    expect(capped.seconds).toBeGreaterThan(free.seconds)
  })
})
