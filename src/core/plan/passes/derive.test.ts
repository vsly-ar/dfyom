// Spec: docs/plans/proposal-plan-workbench.md#pass-model-core-headless (PW2)
import { describe, expect, it } from 'vitest'
import type { Operation } from '../../design/operation'
import type { PassFeeds, ResolvedFeeds } from '../feeds'
import type { ResolvedStrategy } from '../strategy'
import { derivePasses, type DeriveInput } from './derive'
import { PASS_TYPES, type DerivedPass } from './model'

const feeds = {} as ResolvedFeeds
/** Per-pass feeds (PW3) by pass id: what the evaluation resolves for each pass. */
const passFeeds = PASS_TYPES.map((t): PassFeeds => ({ ...feeds, pass: t, why: [] }))
const op = (id: string, kind: string, extra: object = {}) =>
  ({ id, kind, ...extra }) as unknown as Operation

const input = (
  strategy: ResolvedStrategy,
  operations: readonly Operation[],
  extra: Partial<DeriveInput> = {},
): DeriveInput => ({
  planOperationId: 'pop1',
  operations,
  strategy,
  toolSnapshotId: 'tool-1',
  feeds,
  passFeeds,
  ...extra,
})

const shape = (passes: readonly DerivedPass[]) =>
  passes.map((p) => ({ id: p.id, type: p.type, enabled: p.enabled }))

const pocket = (finishAllowance: number): ResolvedStrategy => ({
  kind: 'pocket',
  direction: 'climb',
  entry: 'helix',
  helixDiameter: 4.8,
  rampAngle: 3,
  finishAllowance,
  finishStepdown: 6,
  cornerRadius: 1.5,
})

const profile: ResolvedStrategy = {
  kind: 'profile',
  direction: 'climb',
  entry: 'ramp',
  rampAngle: 3,
  breakthrough: 0.5,
  finishAllowance: 0.2,
  finishStepdown: 12,
  cornerRadius: 1.5,
}

describe('derivePasses', () => {
  it('a pocket: rough + walls; the finishing values move to walls, the rest to rough', () => {
    const passes = derivePasses(input(pocket(0.2), [op('pocket1', 'pocket')]))
    expect(shape(passes)).toEqual([
      { id: 'clear', type: 'clear', enabled: true },
      { id: 'walls', type: 'walls', enabled: true },
    ])
    expect(passes[0]!.params).toEqual({
      kind: 'pocket',
      direction: 'climb',
      entry: 'helix',
      helixDiameter: 4.8,
      rampAngle: 3,
      cornerRadius: 1.5,
    })
    expect(passes[1]!.params).toEqual({ finishAllowance: 0.2, finishStepdown: 6 })
    for (const p of passes) {
      expect(p.targets).toEqual([{ kind: 'operation', id: 'pocket1' }])
      expect(p.tool).toBe('tool-1')
      // PW3: each pass carries its own resolved feeds
      expect(p.feeds).toBe(passFeeds.find((f) => f.pass === p.id))
    }
  })

  it('a pass without resolved feeds of its own keeps the operation’s (PW3)', () => {
    const passes = derivePasses(input(pocket(0.2), [op('pocket1', 'pocket')], { passFeeds: [] }))
    for (const p of passes) expect(p.feeds).toEqual({ ...feeds, pass: p.id, why: [] })
  })

  it('a pocket without a finishing allowance: walls disabled, its finish stepdown kept', () => {
    const passes = derivePasses(input(pocket(0), [op('pocket1', 'pocket')]))
    expect(shape(passes)[1]).toEqual({ id: 'walls', type: 'walls', enabled: false })
    expect(passes[1]!.params).toEqual({ finishAllowance: 0, finishStepdown: 6 })
  })

  it('a profile: profile + walls; an owned roughing profile (DF122 R4): rough + walls', () => {
    expect(shape(derivePasses(input(profile, [op('profile1', 'profile')])))).toEqual([
      { id: 'profile', type: 'profile', enabled: true },
      { id: 'walls', type: 'walls', enabled: true },
    ])
    const roughing = op('profile1_roughing', 'profile', { roughing: true })
    expect(shape(derivePasses(input(profile, [roughing])))).toEqual([
      { id: 'clear', type: 'clear', enabled: true },
      { id: 'walls', type: 'walls', enabled: true },
    ])
  })

  it('an owned roughing pocket is its own plan operation’s rough pass (folded into its owner in PW7)', () => {
    const roughing = op('pocket1_roughing', 'pocket', { roughing: true, roughingOf: 'pocket1' })
    const passes = derivePasses(input(pocket(0.5), [roughing]))
    expect(passes.map((p) => p.type)).toEqual(['clear', 'walls'])
    expect(passes[0]!.targets).toEqual([{ kind: 'operation', id: 'pocket1_roughing' }])
  })

  it('a facing: one rough pass with all its values', () => {
    const s: ResolvedStrategy = {
      kind: 'facing',
      direction: 'climb',
      pattern: 'zigzag',
      axis: 'x',
      overshoot: 1,
    }
    const passes = derivePasses(input(s, [op('facing1', 'facing')]))
    expect(shape(passes)).toEqual([{ id: 'clear', type: 'clear', enabled: true }])
    expect(passes[0]!.params).toBe(s)
  })

  it('grouped drillings: one drill pass targeting every hole, in plan order', () => {
    const s: ResolvedStrategy = {
      kind: 'drilling',
      cycle: 'peck',
      peckDepth: 3,
      chipBreakBack: 0.5,
      helixPitch: 1,
      rampAngle: 3,
      direction: 'climb',
      breakthrough: 0.5,
    }
    const passes = derivePasses(input(s, [op('d1', 'drilling'), op('d2', 'drilling')]))
    expect(shape(passes)).toEqual([{ id: 'drill', type: 'drill', enabled: true }])
    expect(passes[0]!.targets.map((t) => t.id)).toEqual(['d1', 'd2'])
    expect(passes[0]!.params).toBe(s)
  })

  it('a chamfer: one chamfer pass; a Line: one engrave pass', () => {
    const chamfer: ResolvedStrategy = {
      kind: 'chamfer',
      entry: 'plunge',
      rampAngle: 3,
      cutDepth: 1,
      passDepth: 1,
    }
    expect(shape(derivePasses(input(chamfer, [op('c1', 'chamfer')])))).toEqual([
      { id: 'chamfer', type: 'chamfer', enabled: true },
    ])
    const line: ResolvedStrategy = { kind: 'line', entry: 'ramp', rampAngle: 10, cutDepth: 1.5 }
    const passes = derivePasses(input(line, [op('l1', 'line')]))
    expect(shape(passes)).toEqual([{ id: 'engrave', type: 'engrave', enabled: true }])
    expect(passes[0]!.params).toBe(line)
  })

  it('alignment aids target the aid: a registration hole drills, a witness mark marks', () => {
    const drilling: ResolvedStrategy = {
      kind: 'drilling',
      cycle: 'simple',
      peckDepth: 3,
      chipBreakBack: 0.5,
      helixPitch: 1,
      rampAngle: 3,
      direction: 'climb',
      breakthrough: 0.5,
    }
    const hole = derivePasses(
      input(drilling, [], { aid: { kind: 'hole', center: [5, 5], diameter: 6 } }),
    )
    expect(shape(hole)).toEqual([{ id: 'drill', type: 'drill', enabled: true }])
    expect(hole[0]!.targets).toEqual([{ kind: 'aid', id: 'pop1' }])
    const chamfer: ResolvedStrategy = {
      kind: 'chamfer',
      entry: 'plunge',
      rampAngle: 3,
      cutDepth: 0.3,
      passDepth: 0.3,
    }
    const mark = derivePasses(
      input(chamfer, [], { aid: { kind: 'mark', from: [0, 0], to: [10, 0], depth: 0.3 } }),
    )
    expect(shape(mark)).toEqual([{ id: 'mark', type: 'mark', enabled: true }])
    expect(mark[0]!.targets).toEqual([{ kind: 'aid', id: 'pop1' }])
  })
})
