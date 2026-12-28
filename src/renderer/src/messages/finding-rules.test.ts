// UX audit 2026-12-08 #2 (hardening DF298): every rule the plan checks emit has its own finding
// title, so no check falls back to a code's generic title ("Tool check failed" for a missing slope
// pass). Read off the core's source: the files whose checks become `plan.check` and
// `plan.machine` findings. A rule a check emits under a code of its own (one title per code) is
// listed in `OWN_CODE`.
// Doc: docs/conventions/ui.md#labels-not-sentences-df228
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { FINDING_TITLES } from './plan'

const PLAN = join(dirname(fileURLToPath(import.meta.url)), '../../../core/plan')

/** The core files whose checks are `plan.check` / `plan.machine` findings. */
const SOURCES = [
  'evaluate.ts',
  'checks.ts',
  'strategy.ts',
  'shape-checks.ts',
  'passes/decor.ts',
  'passes/slope.ts',
  'passes/roughing.ts',
  'passes/slope-pair.ts',
  'holder-stock.ts',
  'module-clearance.ts',
  'material-check.ts',
  'standing-material.ts',
  'setup-links.ts',
  'placement.ts',
  'z-headroom.ts',
  'pin-holes.ts',
  'raw-top.ts',
  'plane-neighbours.ts',
  'face-neighbours.ts',
]

/** Rules these files emit under a code with one title (the code's default names them). */
const OWN_CODE: Readonly<Record<string, string>> = {
  roughingWallThin: 'plan.roughingWallThin',
  roughingNoTool: 'plan.roughingNoTool',
  roughingNoGain: 'plan.roughingNoGain',
  pointedVBit: 'plan.aid',
  engagement: 'plan.travel.engagement',
  clampHeightUnknown: 'plan.links.clampHeightUnknown',
  holderStock: 'plan.workholding.collision',
  shankTooLarge: 'plan.holder.shankTooLarge',
  travelIntoMaterial: 'plan.travel',
  // DF1331: the same over an uneven raw top
  travelOverRawTop: 'plan.travel',
  // DF1388: and at the tool's edge
  rapidIntoRim: 'plan.travel',
  // a refused placement command (plan.tiling), not a finding
  tiled: 'plan.tiling',
  // DF630: a 2D-library trap's finding (`trapFinding`)
  trap: 'plan.trap',
}

/** Every rule literal of the sources (`rule: 'x'`, `bad('key', 'x'`, `add('field', 'x'`, `a ? 'x' : 'y'`). */
function emittedRules(): Map<string, string> {
  const pats = [
    /rule:\s*'([a-zA-Z]+)'/g,
    /bad\(\s*'[a-zA-Z.]+',\s*'([a-zA-Z]+)'/g,
    /add\(\s*'[a-zA-Z.]+',\s*'([a-zA-Z]+)'/g,
    /rule:\s*[^,\n]+\?\s*'([a-zA-Z]+)'\s*:\s*'([a-zA-Z]+)'/g,
  ]
  const out = new Map<string, string>()
  for (const f of SOURCES) {
    const text = readFileSync(join(PLAN, f), 'utf8')
    for (const p of pats)
      for (const m of text.matchAll(p))
        for (const g of m.slice(1)) if (g !== undefined && !out.has(g)) out.set(g, f)
  }
  return out
}

describe('plan finding rules', () => {
  it('reads the rules off the core sources', () => {
    expect(emittedRules().size).toBeGreaterThan(40)
  })

  it('gives every emitted rule its own title', () => {
    const titled = new Set(Object.values(FINDING_TITLES).flatMap((t) => Object.keys(t.rules ?? {})))
    const missing = [...emittedRules()]
      .filter(([rule]) => !titled.has(rule) && OWN_CODE[rule] === undefined)
      .map(([rule, file]) => `${rule} (${file})`)
    expect(missing).toEqual([])
  })

  it('names codes that exist for the rules under a code of their own', () => {
    for (const code of Object.values(OWN_CODE)) expect(Object.keys(FINDING_TITLES)).toContain(code)
  })
})
