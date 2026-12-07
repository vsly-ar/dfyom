// Ranking cutting presets (v0.7 PW12): hard filters, points, order, built-ins.
// Spec: docs/plans/proposal-plan-workbench.md#presets, #implementation-pw12
import { describe, expect, it } from 'vitest'
import { PASS_TYPES } from '../plan/passes/model'
import { PRESET_PASS_TYPES } from '../library/cutting-preset.dto'
import { BUILTIN_PRESETS, BUILTIN_REVISION } from './builtin'
import type { PresetCandidate } from './candidate'
import { POINTS, presetApplies, rankPresets, scorePreset, type RankContext } from './rank'

const NOW = Date.parse('2026-12-06T12:00:00Z')
const ctx: RankContext = {
  passType: 'walls',
  toolType: 'flatEndMill',
  toolId: 'tool-a',
  diameter: 6,
  fluteCount: 2,
  materialClass: 'hardwood',
  materialName: 'Oak',
  machineId: 'machine-a',
  rigidity: 'hobby',
  now: NOW,
}
const preset = (
  over: Omit<Partial<PresetCandidate>, 'key'> & { key?: Partial<PresetCandidate['key']> },
) =>
  ({
    id: over.id ?? 'p',
    source: over.source ?? 'library',
    name: over.name ?? 'P',
    provenance: over.provenance ?? 'user',
    revision: 1,
    ...(over.updatedAt === undefined ? {} : { updatedAt: over.updatedAt }),
    key: { passType: 'walls', toolType: 'flatEndMill', ...over.key },
    ratios: { vc: 200, fz: 0.01 },
  }) as PresetCandidate

describe('rank.ts', () => {
  it('filters by pass type family, tool type and tip angle', () => {
    expect(presetApplies(preset({}), ctx)).toBe(true)
    expect(presetApplies(preset({ key: { passType: 'floor' } }), ctx)).toBe(true) // same family
    expect(presetApplies(preset({ key: { passType: 'clear' } }), ctx)).toBe(false)
    expect(presetApplies(preset({ key: { toolType: 'ballEndMill' } }), ctx)).toBe(false)
    const v = {
      ...ctx,
      passType: 'chamfer' as const,
      toolType: 'chamferMill' as const,
      tipAngle: 90,
    }
    const vbit = (tipAngle: number) =>
      preset({ key: { passType: 'chamfer', toolType: 'chamferMill', tipAngle } })
    expect(presetApplies(vbit(90), v)).toBe(true)
    expect(presetApplies(vbit(60), v)).toBe(false)
    // a tool's own preset: that tool's cutting pass only
    const own: PresetCandidate = {
      ...preset({ source: 'tool' }),
      key: { toolType: 'flatEndMill', toolId: 'tool-a' },
    }
    expect(presetApplies(own, ctx)).toBe(false) // walls is not the cutting pass
    expect(presetApplies(own, { ...ctx, passType: 'clear' })).toBe(true)
    expect(presetApplies(own, { ...ctx, passType: 'clear', toolId: 'tool-b' })).toBe(false)
  })

  it('scores tool, material, machine, provenance and recency as the proposal says', () => {
    const exact = scorePreset(
      preset({
        key: {
          toolId: 'tool-a',
          materialClass: 'hardwood',
          materialName: 'Oak',
          machineId: 'machine-a',
        },
        provenance: 'proven',
        updatedAt: new Date(NOW).toISOString(),
      }),
      ctx,
    )
    expect(exact.score).toBe(40 + 25 + 15 + 10 + 5)
    expect(exact.match).toEqual({ tool: 'same', material: 'same', machine: 'same', passType: true })
    // Ø 7 of 6 is 16.7 % off: a third of the Ø points; flutes; class; rigidity; builtin
    const near = scorePreset(
      preset({
        provenance: 'builtin',
        key: { diameter: 7, fluteCount: 2, materialClass: 'hardwood', rigidity: 'hobby' },
      }),
      ctx,
    )
    expect(near.score).toBeCloseTo(25 * (1 - 1 / 6 / 0.25) + 5 + 15 + 8 + 4, 1)
    expect(near.match).toMatchObject({ tool: 'similar', material: 'class', machine: 'rigidity' })
    expect(scorePreset(preset({ key: { diameter: 12 } }), ctx).match.tool).toBe('other')
    expect(scorePreset(preset({ key: { materialClass: 'softwood' } }), ctx).match.material).toBe(
      'neighbour',
    )
    expect(scorePreset(preset({ key: { materialClass: 'aluminum' } }), ctx).match.material).toBe(
      'other',
    )
    // recency halves every 90 days
    const old = scorePreset(
      preset({ updatedAt: new Date(NOW - 90 * 86_400_000).toISOString() }),
      ctx,
    )
    expect(old.score).toBeCloseTo(POINTS.provenance.user + POINTS.recency / 2, 2)
  })

  it('orders best first, then this pass type, then name', () => {
    const ranked = rankPresets(
      [
        preset({ id: 'b', name: 'B', key: { passType: 'floor' } }),
        preset({ id: 'a', name: 'A' }),
        preset({ id: 'c', name: 'C', key: { toolId: 'tool-a' } }),
        preset({ id: 'x', name: 'X', key: { toolType: 'drill' } }),
      ],
      ctx,
    )
    expect(ranked.map((r) => r.candidate.id)).toEqual(['c', 'a', 'b'])
  })

  it('has conservative built-ins with fixed ids for every pass type, richest for finishing', () => {
    expect([...PRESET_PASS_TYPES].sort()).toEqual(PASS_TYPES.filter((t) => t !== 'mark').sort())
    const ids = BUILTIN_PRESETS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('builtin-walls-flatendmill-hardwood')
    for (const t of PRESET_PASS_TYPES)
      expect(
        BUILTIN_PRESETS.some((p) => p.key.passType === t),
        t,
      ).toBe(true)
    const count = (t: string) => BUILTIN_PRESETS.filter((p) => p.key.passType === t).length
    expect(count('walls')).toBeGreaterThanOrEqual(count('clear'))
    for (const p of BUILTIN_PRESETS) {
      expect(p.revision).toBe(BUILTIN_REVISION)
      expect(p.provenance).toBe('builtin')
      if (p.key.passType === 'walls') expect(p.params?.['finishAllowance']).toMatch(/mm$/)
    }
    // a hardwood walls pass of a 6 mm flat end mill finds its built-in first among built-ins
    const top = rankPresets(BUILTIN_PRESETS, ctx)[0]!
    expect(top.candidate.id).toBe('builtin-walls-flatendmill-hardwood')
  })
})
