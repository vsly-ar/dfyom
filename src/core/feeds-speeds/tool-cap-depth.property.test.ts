// Spec: docs/architecture/feeds-speeds.md#a-tool-cap-never-deepens-the-cut-hardening-df876: a
// tool's max feed never raises the calculator's stepdown or stepover. Random tools, materials,
// machines, levels, engagements, stickouts and caps from a fixed seed; each capped suggestion is
// compared with the same input on the machine's own limits. Without the hold it fails (an adaptive
// load widened 0.9 → 5 mm by the feed fit, stepdowns raised where the power stopped binding).
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { feed, flatEndMillValues, len, num } from '../library/library.fixture'
import { MATERIAL_CLASSES } from '../library/item'
import { RIGIDITY_PRESETS } from '../library/machine.dto'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import { FEEDS_LEVELS } from './levels'
import {
  suggestCutting,
  withToolCaps,
  type CuttingInput,
  type Engagement,
  type MachineLimits,
} from './suggest'

/** mulberry32: a small seeded PRNG, so a failure repeats. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pickOf = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
const between = (r: () => number, lo: number, hi: number) => lo + (hi - lo) * r()

const CASES = 400

describe('a tool cap never deepens the cut (DF876)', () => {
  it('capped stepdown ≤ uncapped and capped stepover ≤ uncapped', () => {
    const r = prng(876)
    let compared = 0
    for (let k = 0; k < CASES; k++) {
      const D = pickOf(r, [1.5, 2, 3.175, 4, 6, 6.31, 6.35, 8, 10, 12])
      const type = pickOf(r, ['flatEndMill', 'ballEndMill', 'bullNoseEndMill'] as const)
      const cap = Math.round(between(r, 100, 2500))
      const values = {
        ...flatEndMillValues(),
        type,
        diameter: len(String(D)),
        fluteLength: len(String(Math.round(D * between(r, 1.5, 8)))),
        overallLength: len('120'),
        fluteCount: num(String(pickOf(r, [1, 2, 3, 4]))),
        toolMaterial: 'carbide',
        presets: [],
        ...(type === 'bullNoseEndMill' ? { cornerRadius: len(String(D / 4)) } : {}),
        maxFeedRate: feed(String(cap)),
      }
      const tool = expectOk(
        parseWith(ToolValuesDtoSchema, values, 'test').andThen((d) => Tool.fromDTO(d)),
      )
      const machine: MachineLimits = {
        minSpeed: pickOf(r, [0, 6000, 8000, 10000]),
        maxSpeed: pickOf(r, [18000, 24000, 30000]),
        maxFeedXY: pickOf(r, [1500, 3000, 5000]),
        maxFeedZ: 1000,
        power: r() < 0.3 ? None : Some(pickOf(r, [300, 500, 800, 1500, 2200])),
        rigidity: pickOf(r, RIGIDITY_PRESETS),
      }
      const engagement: Engagement = pickOf(r, [
        { kind: 'slot' },
        { kind: 'stepover', ae: D * between(r, 0.1, 0.9) },
        { kind: 'adaptive' },
      ] as const)
      const base: CuttingInput = {
        tool,
        materialClass: pickOf(r, MATERIAL_CLASSES),
        engagement,
        machine: Some(machine),
        level: pickOf(r, FEEDS_LEVELS),
        ...(r() < 0.5 ? { stickout: D * between(r, 2, 12) } : {}),
      }
      const free = suggestCutting(base)
      const capped = suggestCutting({ ...base, machine: withToolCaps(Some(machine), tool) })
      for (const f of ['stepdown', 'stepover'] as const) {
        if (free[f].isNone() || capped[f].isNone()) continue
        compared++
        const a = capped[f].unwrap().value
        const b = free[f].unwrap().value
        expect(a, `${f} case ${k}`).toBeLessThanOrEqual(b * (1 + 1e-9))
      }
    }
    // the cases compare real suggestions, not a few
    expect(compared).toBeGreaterThan(CASES / 2)
  })
})
