// Spec: docs/plans/proposal-plan-workbench.md#generation-from-a-switch-to-a-registry (PW2)
import { describe, expect, it } from 'vitest'
import type { Operation } from '../../design/operation'
import type { OperationKind } from '../../design/part.dto'
import type { PassKind, Toolpath } from '../../toolpath/model'
import type { ResolvedFeeds } from '../feeds'
import { STRATEGY_KEYS, type ResolvedStrategy } from '../strategy'
import { derivePasses } from './derive'
import { DECOR_TYPES, isLaserType, PASS_TYPES } from './model'
import { fieldsOf, generatorOf, kindsOf, PASS_REGISTRY } from './registry'
import { tagPasses } from './tag'
import { Some } from '../../../shared/result'

const KINDS = Object.keys(STRATEGY_KEYS) as OperationKind[]

/** One resolved strategy per operation kind (every `ResolvedStrategy` kind). */
const SAMPLES: Readonly<Record<OperationKind, ResolvedStrategy>> = {
  facing: { kind: 'facing', direction: 'climb', pattern: 'zigzag', axis: 'x', overshoot: 1 },
  pocket: {
    kind: 'pocket',
    direction: 'climb',
    entry: 'helix',
    helixDiameter: 4.8,
    rampAngle: 3,
    finishAllowance: 0.2,
    finishStepdown: 6,
    cornerRadius: 1.5,
    breakthrough: 0.5,
  },
  drilling: {
    kind: 'drilling',
    cycle: 'peck',
    peckDepth: 3,
    chipBreakBack: 0.5,
    helixPitch: 1,
    rampAngle: 3,
    direction: 'climb',
    breakthrough: 0.5,
  },
  profile: {
    kind: 'profile',
    direction: 'climb',
    entry: 'ramp',
    rampAngle: 3,
    breakthrough: 0.5,
    finishAllowance: 0.2,
    finishStepdown: 12,
    cornerRadius: 1.5,
  },
  chamfer: { kind: 'chamfer', entry: 'plunge', rampAngle: 3, cutDepth: 1, passDepth: 1 },
  line: { kind: 'line', entry: 'ramp', rampAngle: 10, cutDepth: 1.5, breakthrough: 0.5 },
  mark: { kind: 'mark' },
  surfaceFinish: { kind: 'surfaceFinish' },
}

/** Feeds with only a spindle speed (tagPasses reads a finishing pass's). */
const rpmFeeds = (rpm: number) =>
  ({ fields: { spindleSpeed: Some({ value: rpm }) } }) as unknown as ResolvedFeeds

const derived = (kind: OperationKind, feeds: ResolvedFeeds = rpmFeeds(1)) =>
  derivePasses({
    planOperationId: 'pop1',
    operations: [{ id: 'op1', kind } as unknown as Operation],
    strategy: SAMPLES[kind],
    toolSnapshotId: 't1',
    feeds,
    passFeeds: [],
  })

describe('pass registry', () => {
  it('has one entry per pass type', () => {
    expect(Object.keys(PASS_REGISTRY).sort()).toEqual([...PASS_TYPES].sort())
    for (const t of PASS_TYPES) expect(PASS_REGISTRY[t].type).toBe(t)
  })

  it('covers every operation kind: exactly one enabled pass generates it', () => {
    expect(KINDS.sort()).toEqual(Object.keys(SAMPLES).sort())
    for (const kind of KINDS) {
      // DF234 LZ7: a mark is drawn by its stored laser pass alone (none derived, no generator)
      // DF1359: a surface finish by its decorative pass, which carries its own params
      if (kind === 'mark' || kind === 'surfaceFinish') {
        expect(derived(kind)).toEqual([])
        continue
      }
      const passes = derived(kind)
      const generating = passes.filter((p) => p.enabled && generatorOf(p, kind) !== undefined)
      expect(generating, kind).toHaveLength(1)
      for (const p of passes) expect(kindsOf(p.type), `${p.type} in ${kind}`).toContain(kind)
    }
  })

  it('splits each kind’s strategy fields over its derived passes without loss or overlap', () => {
    const roughingProfile = derivePasses({
      planOperationId: 'pop1',
      operations: [{ id: 'op1', kind: 'profile', roughing: true } as unknown as Operation],
      strategy: SAMPLES.profile,
      toolSnapshotId: 't1',
      feeds: {} as ResolvedFeeds,
      passFeeds: [],
    })
    // PW6: a pocket's and a facing's floor allowance belongs to their optional floor pass
    const withFloor = (kind: 'pocket' | 'facing') =>
      derivePasses({
        planOperationId: 'pop1',
        operations: [{ id: 'op1', kind } as unknown as Operation],
        strategy: { ...SAMPLES[kind], floorAllowance: 0.2 } as ResolvedStrategy,
        toolSnapshotId: 't1',
        feeds: {} as ResolvedFeeds,
        passFeeds: [],
      })
    // FR2: a helical bore's lap belongs to its walls pass (docs/modes/fits.md#bores-fr2)
    const bore = derivePasses({
      planOperationId: 'pop1',
      operations: [{ id: 'op1', kind: 'drilling' } as unknown as Operation],
      strategy: {
        ...SAMPLES.drilling,
        cycle: 'helix',
        finishAllowance: 0.2,
        finishStepdown: 5,
        sizeAdjustment: 0.02,
      } as ResolvedStrategy,
      toolSnapshotId: 't1',
      feeds: {} as ResolvedFeeds,
      passFeeds: [],
    })
    const cases = [
      ...KINDS.filter((k) => k !== 'pocket' && k !== 'facing' && k !== 'drilling').map((kind) => ({
        kind,
        passes: derived(kind),
      })),
      { kind: 'profile' as const, passes: roughingProfile },
      { kind: 'pocket' as const, passes: withFloor('pocket') },
      { kind: 'facing' as const, passes: withFloor('facing') },
      { kind: 'drilling' as const, passes: bore },
    ]
    for (const { kind, passes } of cases) {
      const owned = passes.flatMap((p) => fieldsOf(p.type, kind))
      expect(new Set(owned).size, kind).toBe(owned.length)
      // PW8: a roughing pass's stock to leave belongs to the roughing pass (never derived)
      // PW14: so do a decorative pass's params (its own machining operation; PW15's too)
      // FP1: except those a covering floor pattern shares with them
      const decor = new Set(
        DECOR_TYPES.flatMap((t) => fieldsOf(t, kind)).filter((k) => !owned.includes(k)),
      )
      // DF234 LZ4, LZ6: a laser mark's, line's and fill's are their own pass's (never derived)
      const laser = new Set(
        PASS_TYPES.filter(isLaserType)
          .flatMap((t) => fieldsOf(t, kind))
          .filter((k) => !owned.includes(k)),
      )
      const own = STRATEGY_KEYS[kind].filter(
        (k) => k !== 'stockRadial' && k !== 'stockAxial' && !decor.has(k) && !laser.has(k),
      )
      expect([...owned].sort(), kind).toEqual([...own].sort())
    }
    expect(withFloor('pocket').map((p) => p.type)).toEqual(['clear', 'walls', 'floor'])
    expect(withFloor('facing').map((p) => p.type)).toEqual(['clear', 'floor'])
    expect(derived('facing').map((p) => p.type)).toEqual(['clear'])
    expect(bore.map((p) => p.type)).toEqual(['drill', 'walls'])
    expect(derived('drilling').map((p) => p.type)).toEqual(['drill'])
  })

  it('puts each derived value into the pass that owns its field', () => {
    for (const kind of KINDS)
      for (const p of derived(kind)) {
        const keys = Object.keys(p.params).filter((k) =>
          (STRATEGY_KEYS[kind] as readonly string[]).includes(k),
        )
        for (const k of keys) expect(fieldsOf(p.type, kind), `${kind}.${k}`).toContain(k)
      }
  })
})

describe('tagPasses', () => {
  const tp = (kinds: readonly PassKind[]): Toolpath =>
    ({
      planOperationId: 'pop1',
      tool: 't1',
      spindleSpeed: 1,
      passes: kinds.map((kind) => ({ kind, moves: [] })),
    }) as unknown as Toolpath

  it('tags rough passes with the generating pass and finishing passes with walls', () => {
    const t = tagPasses(tp(['rough', 'rough', 'finish']), derived('pocket'), 'pocket')
    expect(t.passes.map((p) => p.passId)).toEqual(['clear', 'clear', 'walls'])
    const profile = tagPasses(tp(['rough', 'finish']), derived('profile'), 'profile')
    expect(profile.passes.map((p) => p.passId)).toEqual(['profile', 'walls'])
    // the walls pass at the toolpath's speed: no speed of its own
    expect(t.passes.every((p) => p.spindleSpeed === undefined)).toBe(true)
  })

  it('gives a finishing pass at another speed its own (PW6)', () => {
    const passes = derived('pocket').map((p) =>
      p.type === 'walls' ? { ...p, feeds: { ...p.feeds, ...rpmFeeds(24000) } } : p,
    )
    const t = tagPasses(tp(['rough', 'finish']), passes, 'pocket')
    expect(t.passes.map((p) => p.spindleSpeed)).toEqual([undefined, 24000])
  })

  it('cuts a profile through with its walls pass, at the cutting speed (DF1213)', () => {
    const passes = derived('profile').map((p) =>
      p.type === 'walls' ? { ...p, feeds: { ...p.feeds, ...rpmFeeds(24000) } } : p,
    )
    const t = tagPasses(tp(['rough', 'finish', 'through']), passes, 'profile')
    // the setup's order may put the walls after other operations: the cut through goes with them
    expect(t.passes.map((p) => p.passId)).toEqual(['profile', 'walls', 'walls'])
    expect(t.passes.map((p) => p.spindleSpeed)).toEqual([undefined, 24000, undefined])
  })

  it('tags a chamfer’s ring and a drilling’s holes with their only pass', () => {
    expect(tagPasses(tp(['finish']), derived('chamfer'), 'chamfer').passes[0]!.passId).toBe(
      'chamfer',
    )
    expect(tagPasses(tp(['drill']), derived('drilling'), 'drilling').passes[0]!.passId).toBe(
      'drill',
    )
  })

  it('tags finishing as the generating pass when walls is disabled', () => {
    const passes = derivePasses({
      planOperationId: 'pop1',
      operations: [{ id: 'op1', kind: 'pocket' } as unknown as Operation],
      strategy: { ...SAMPLES.pocket, finishAllowance: 0 } as ResolvedStrategy,
      toolSnapshotId: 't1',
      feeds: {} as ResolvedFeeds,
      passFeeds: [],
    })
    expect(tagPasses(tp(['finish']), passes, 'pocket').passes[0]!.passId).toBe('clear')
  })
})
