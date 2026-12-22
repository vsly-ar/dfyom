// @module-tag heavy
// OP1 (DF1150): auto mode takes the stepdown and stepover that clear a slope soonest, its finish
// counted, only where the estimate holds; proven on the generated toolpaths. Entered values and a
// proven preset's pair stay, the preset's with a note of what would be faster.
// Spec: docs/plans/proposal-optimal-paths.md#depth-and-width-by-time-op1
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { createToolpathCache } from '../../toolpath/cache'
import { evaluateOperation } from '../evaluate'
import { loadPlanDTO } from '../plan'
import { planOperationInputs } from '../inputs'
import type { PlanDTO } from '../plan.dto'
import { machiningDTO } from './roughing'
import { slopeTrialInputs, slopeTrials } from '../slope-suggestion'
import { port, sloped, vbit } from './slope.fixture'

interface Field {
  readonly value: number
  readonly source: string
}
type Feeds = Record<'spindleSpeed' | 'feedRate' | 'plungeRate' | 'stepdown' | 'stepover', Field>

interface Case {
  readonly width: string
  readonly angle: string
  /** The V-bit that finishes it. */
  readonly bit: readonly [string, string]
  readonly material: 'aluminum' | 'hardwood'
  /** The flat pocket the slope falls into, along the stock (80 mm); absent: a wall there. */
  readonly beside?: string
  /** The slope's own length. */
  readonly length?: string
}

/** A slope falling to v = 30, cut adaptively in auto mode, with its V-bit finish. */
async function slope(c: Case, trusted: () => boolean = () => false) {
  const cache = createToolpathCache(undefined, trusted)
  const x = await sloped(
    [
      ...(c.beside === undefined
        ? []
        : [
            {
              center: ['40', '36'] as [string, string],
              length: c.beside,
              width: '12.02',
              depth: '14',
            },
          ]),
      {
        center: ['40', String(30 - Number(c.width) / 2)],
        length: c.length ?? '90',
        width: c.width,
        depth: '0.5',
        angle: c.angle,
      },
    ],
    [vbit(...c.bit)],
    undefined,
    {
      region2d: port,
      toolpaths: cache,
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
    },
    { name: 'Test', class: c.material },
  )
  const id = x.ops().at(-1)!.id
  const clear = (feeds: object) =>
    x.update(id, { passes: [{ type: 'clear', params: { clearing: 'adaptive' }, feeds }] })
  await clear({ auto: true })
  await x.update(id, { passes: [{ type: 'slope', feeds: x.feeds }] })
  const feeds = () =>
    (
      x.s.query('plan.operation.list', { planId: x.planId }) as {
        operations: { id: string; feeds: Feeds }[]
      }
    ).operations.find((o) => o.id === id)!.feeds
  const pair = () => [feeds().stepdown.value, feeds().stepover.value] as const
  /** The generated seconds of the slope's clearing and finish. */
  const seconds = () =>
    x
      .chain(true)
      .filter((t) => t.id.startsWith(id))
      .reduce((sum, t) => sum + t.tp.stats.estimatedSeconds, 0)
  const choice = (dto: PlanDTO = x.s.plan(x.planId)) => {
    const plan = expectOk(loadPlanDTO(dto, 'mm', 'test'))
    return evaluateOperation(
      plan,
      plan.operations.find((o) => o.id === id)!,
    ).feedsInput.unwrap().slopePair
  }
  const generate = async () => {
    const { jobId } = (await x.s.run('plan.toolpath.generate', { planId: x.planId })) as {
      jobId: string
    }
    expectOk(await x.s.d.job(jobId).unwrap().result)
  }
  /** DF1159: what is said of the slope's other pair. */
  const notes = () => x.warnings().filter((w) => /^slope(Faster|Slower)$/.test(w.rule ?? ''))
  /** DF1162: what is said of adaptive clearing. */
  const adaptive = () => x.warnings().filter((w) => w.rule === 'slopeAdaptive')
  return { ...x, adaptive, id, clear, feeds, pair, seconds, choice, cache, generate, notes }
}

/** The calculator's own pair here: the slope's length closed, so that nothing is chosen. */
const own = async (c: Case) => (await slope({ ...c, length: '70' })).pair()

const SLOPES: readonly Case[] = [
  { width: '4', angle: '45°', bit: ['4', '90°'], material: 'aluminum', beside: '90' },
  { width: '7', angle: '45°', bit: ['6', '90°'], material: 'hardwood', beside: '90' },
  { width: '8', angle: '20°', bit: ['6', '140°'], material: 'aluminum', beside: '90' },
  { width: '8', angle: '20°', bit: ['6', '140°'], material: 'hardwood', beside: '90' },
  { width: '6', angle: '60°', bit: ['6', '60°'], material: 'hardwood', beside: '90' },
]

describe('a slope’s pair by time (OP1)', () => {
  it('the generated clearing and finish are never slower than at the calculator’s own pair', async () => {
    let chosen = 0
    for (const c of SLOPES) {
      const x = await slope(c)
      const choice = x.choice()
      // the stored plan (its feeds shown) and the machined one (its toolpath) choose alike
      expect(x.choice(machiningDTO(x.s.plan(x.planId)))).toEqual(choice)
      const [stepdown, stepover] = await own(c)
      if (choice === undefined) {
        expect(x.pair()).toEqual([stepdown, stepover])
        continue
      }
      chosen++
      expect(x.feeds().stepdown.source).toBe('calculator')
      expect(x.pair()[0]).toBeLessThan(stepdown)
      const now = x.seconds()
      await x.clear({
        auto: true,
        overrides: { stepdown: String(stepdown), stepover: String(stepover) },
      })
      expect(now, `${c.width} mm at ${c.angle}`).toBeLessThan(x.seconds())
    }
    expect(chosen).toBe(4)
  }, 300_000)

  it('no choice where the walls’ rings run: a closed end, a wall or a short cut on the low side', async () => {
    const [first] = SLOPES
    const { beside: _, ...walled } = first!
    const pair = await own(first!)
    for (const c of [{ ...first!, length: '70' }, walled, { ...first!, beside: '60' }]) {
      const x = await slope(c)
      expect(x.choice()).toBeUndefined()
      expect(x.pair()).toEqual(pair)
    }
  }, 120_000)

  it('an entered value stays, only the other one is chosen; with a feed entered none is', async () => {
    const x = await slope(SLOPES[1]!)
    await x.clear({ auto: true, overrides: { stepover: '1.2' } })
    expect(x.feeds().stepover).toMatchObject({ value: 1.2, source: 'override' })
    expect(x.choice()).toMatchObject({ stepdown: x.pair()[0] })
    expect(x.choice()).not.toHaveProperty('stepover')
    await x.clear({ auto: true, overrides: { feedRate: '1500' } })
    expect(x.choice()).toBeUndefined()
  }, 120_000)

  it.each([
    ['proven', 4, true],
    // estimated faster, generated 182 s instead of 185 s: nothing to say (DF1159)
    ['proven', 1, false],
    ['user', 4, false],
  ] as const)(
    'a %s preset keeps its pair (slope %i); a proven one says what is 10 %% faster: %s',
    async (provenance, which, said) => {
      const x = await slope(SLOPES[which]!)
      const { id: preset } = (await x.s.run('library.cuttingPreset.add', {
        values: {
          name: 'Mine',
          passType: 'clear',
          provenance,
          toolType: 'flatEndMill',
          diameter: '6 mm',
          fluteCount: 2,
          materialClass: 'hardwood',
          vc: 300,
          fz: 0.006,
          plunge: 0.25,
          ap: 1,
          ae: 0.1,
        },
      })) as { id: string }
      await x.clear({ preset })
      expect(x.feeds().stepdown).toMatchObject({ value: 6, source: 'preset' })
      expect(x.feeds().stepover).toMatchObject({ value: 0.6, source: 'preset' })
      expect(x.choice()).toBeUndefined()
      // DF1159: nothing is said before both are generated
      expect(x.notes()).toEqual([])
      await x.generate()
      const notes = x.notes()
      if (!said) {
        expect(slopeTrials(x.s.d.doc, x.planId)).toHaveLength(provenance === 'proven' ? 1 : 0)
        expect(notes).toEqual([])
        return
      }
      expect(notes.map((w) => [w.severity, w.planOperationId])).toEqual([['info', x.id]])
      const p = notes[0]!.params as Record<string, number>
      expect(p['before']).toBe(Math.round(x.seconds()))
      expect(p['seconds']).toBeLessThanOrEqual(0.9 * p['before']! + 1)
      expect(p['stepdown']).toBeLessThan(6)
      expect(p['stepover']).toBeGreaterThan(0.6)
      expect(notes[0]!.message).toContain('not tested on this machine')
      // entered by hand, it is used and the note is gone
      await x.clear({
        overrides: Object.fromEntries(
          ['stepdown', 'stepover', 'feedRate'].map((f) => [f, String(p[f])]),
        ),
      })
      expect(x.pair()).toEqual([p['stepdown'], p['stepover']])
      // and takes the time it was offered with
      expect(Math.round(x.seconds())).toBe(p['seconds'])
      await x.generate()
      expect(x.notes()).toEqual([])
    },
    120_000,
  )

  it('DF1159: auto mode names the calculator’s own pair only when it generates 10 % quicker, in the mode it is generated in', async () => {
    let trusted = false
    const x = await slope(SLOPES[1]!, () => trusted)
    expect(x.choice()).toBeDefined()
    await x.generate()
    expect(x.notes()).toEqual([])
    const [trial] = slopeTrials(x.s.d.doc, x.planId)
    expect(trial!.rival.kind).toBe('own')
    const [clearing, finish] = expectOk(slopeTrialInputs(trial!, port))
    const own = x.cache.get(clearing!.inputHash)!
    const rest = x.cache.get(finish!.inputHash)!.stats.estimatedSeconds
    const now = x.seconds()
    /** As if the calculator's pair had taken `share` of the time in use. */
    const took = (share: number) =>
      x.cache.set(trial!.trialPlanId, x.id, clearing!.inputHash, {
        ...own,
        stats: { ...own.stats, estimatedSeconds: share * now - rest },
      })
    took(0.91)
    expect(x.notes()).toEqual([])
    took(0.89)
    const [note, ...more] = x.notes()
    expect(more).toEqual([])
    expect(note).toMatchObject({
      rule: 'slopeSlower',
      severity: 'info',
      params: { ...trial!.rival.values, before: Math.round(now) },
    })
    // the other mode has its own toolpaths: not generated yet
    trusted = true
    expect(x.notes()).toEqual([])
  }, 120_000)

  it('DF1162: offset rings name adaptive clearing when it generates 10 % quicker; set, it takes that time', async () => {
    const x = await slope(SLOPES[0]!)
    await x.update(x.id, { passes: [{ type: 'clear', params: { clearing: null } }] })
    expect(slopeTrials(x.s.d.doc, x.planId).map((t) => t.rival)).toEqual([
      { kind: 'adaptive', values: {} },
    ])
    expect(x.adaptive()).toEqual([])
    await x.generate()
    const [note, ...more] = x.adaptive()
    expect(more).toEqual([])
    const p = note!.params as Record<string, number>
    /** As generated by the job (`seconds` leaves out its trim of air, SM-13). */
    const generated = () =>
      expectOk(planOperationInputs(x.s.d.doc, x.planId, undefined, port))
        .filter((i) => i.planOperationId.startsWith(x.id))
        .reduce((sum, i) => sum + x.cache.get(i.inputHash)!.stats.estimatedSeconds, 0)
    expect(p['before']).toBe(Math.round(generated()))
    expect(p['seconds']).toBeLessThanOrEqual(0.9 * p['before']! + 1)
    await x.update(x.id, { passes: [{ type: 'clear', params: { clearing: 'adaptive' } }] })
    await x.generate()
    expect(Math.round(generated())).toBe(p['seconds'])
    expect(x.adaptive()).toEqual([])
  }, 120_000)
})
