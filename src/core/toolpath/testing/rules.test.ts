// Spec: docs/modes/plan-v0.1.md#toolpath-generators-task-210 (common rules: vertical speed),
// docs/modes/plan-v0.1.md#move-roles (the role oracle)
import { describe, expect, it } from 'vitest'
import type { Move, Toolpath } from '../model'
import { renderRoles } from './oracles'
import { roleViolations, violations, type PathRules } from './rules'

const rules: PathRules = {
  feedRate: 1200,
  plungeRate: 300,
  rampAngle: 3,
  retractZ: 2,
  clearanceZ: 10,
  targetZ: -2,
  contains: () => true,
}

function path(moves: Move[]): Toolpath {
  return {
    planOperationId: 'op',
    tool: 'tool',
    spindleSpeed: 10000,
    passes: [{ kind: 'rough', moves }],
    stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0 },
  } as unknown as Toolpath
}

const down: Move[] = [
  { kind: 'rapid', to: [0, 0, 10], role: 'traverse' },
  { kind: 'rapid', to: [0, 0, 2], role: 'approach' },
  { kind: 'line', to: [0, 0, -2], feed: 300, role: 'plunge' },
]

describe('violations: vertical speed of upward feed moves', () => {
  it('flags a steep upward feed move whose Z speed exceeds the plunge rate', () => {
    // 4 mm up over 1 mm XY at 1200: Z speed ≈ 1164 mm/min
    const tp = path([
      ...down,
      { kind: 'line', to: [1, 0, 2], feed: 1200, role: 'cut' },
      { kind: 'rapid', to: [1, 0, 10], role: 'retract' },
    ])
    expect(
      violations(tp, rules).some((v) => v.startsWith('rises faster than the plunge rate')),
    ).toBe(true)
  })

  it('accepts a shallow upward feed move and a vertical lift at the plunge rate', () => {
    const tp = path([
      ...down,
      { kind: 'line', to: [0, 0, -1], feed: 300, role: 'cut' },
      // 1 mm up over 20 mm XY at 1200: Z speed ≈ 60 mm/min
      { kind: 'line', to: [20, 0, 0], feed: 1200, role: 'cut' },
      { kind: 'rapid', to: [20, 0, 10], role: 'retract' },
    ])
    expect(violations(tp, rules)).toEqual([])
  })
})

describe('roleViolations: each role matches its move (DF225 R1)', () => {
  const ok: Move[] = [
    ...down,
    { kind: 'line', to: [5, 0, -2], feed: 1200, role: 'cut' },
    { kind: 'rapid', to: [5, 0, 2], role: 'retract' },
    { kind: 'rapid', to: [9, 0, 2], role: 'traverse' },
    { kind: 'line', to: [9, 0, 0], feed: 300, role: 'approach' },
    { kind: 'line', to: [19, 0, -0.5], feed: 1200, role: 'ramp' },
    { kind: 'line', to: [19, 2, -0.5], feed: 1200, role: 'link' },
    { kind: 'arc', to: [19, 6, -0.5], center: [19, 4], cw: false, feed: 1200, role: 'leadIn' },
    { kind: 'line', to: [15, 6, -0.5], feed: 1200, role: 'leadOut' },
    {
      kind: 'drill',
      at: [15, 6],
      top: 0,
      bottom: -3,
      cycle: 'peck',
      peck: 1,
      retract: -0.5,
      feed: 100,
    },
    { kind: 'rapid', to: [15, 6, 10], role: 'retract' },
  ]

  it('accepts roles that match their moves, and prints them one per move', () => {
    expect(roleViolations(path(ok))).toEqual([])
    expect(renderRoles(path(ok)).split('\n').slice(0, 5)).toEqual([
      'roles op',
      'pass rough',
      '  rapid traverse',
      '  rapid approach',
      '  line plunge',
    ])
  })

  it.each([
    ['a plunge with XY motion', 4, { kind: 'line', to: [5, 0, -3], feed: 300, role: 'plunge' }],
    ['a retract that moves sideways', 4, { kind: 'rapid', to: [6, 0, 2], role: 'retract' }],
    ['a traverse that descends', 5, { kind: 'rapid', to: [9, 0, 1], role: 'traverse' }],
    ['an approach that rises', 6, { kind: 'line', to: [9, 0, 3], feed: 300, role: 'approach' }],
    ['a ramp without XY motion', 7, { kind: 'line', to: [9, 0, -0.5], feed: 300, role: 'ramp' }],
    ['a drill role outside a cycle', 3, { kind: 'line', to: [5, 0, -2], feed: 300, role: 'drill' }],
  ] as const)('flags %s', (_, at, move) => {
    const moves = [...ok]
    moves[at] = move as Move
    expect(roleViolations(path(moves))).toEqual([expect.stringMatching(/^role does not match/)])
  })

  it('flags a move without a role', () => {
    const moves = [...ok]
    moves[3] = { kind: 'line', to: [5, 0, -2], feed: 1200 } as unknown as Move
    expect(roleViolations(path(moves))).toEqual([expect.stringMatching(/^no role/)])
  })
})
