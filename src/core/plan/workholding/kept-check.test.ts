// The kept move check equals a fresh one whichever part of its input differs, and is made once for
// the same input (DF1258). Spec: docs/architecture/commands.md#kept-by-content
import { describe, expect, it } from 'vitest'
import type { Move, Toolpath } from '../../toolpath/model'
import { turnToolpath } from '../../toolpath/wcs'
import { checkWorkholding, type CheckInput, type CheckOperation } from './check'
import { keptMoveCheck, moveChecks, movesInSetup } from './kept-check'
import type { Prism } from './obstacles'
import { clampTerms } from './stickout'

const path = (y: number): Move[] => [
  { kind: 'rapid', to: [0, y, 20], role: 'traverse' },
  { kind: 'rapid', to: [60, y, 20], role: 'traverse' },
  { kind: 'rapid', to: [60, y, 6], role: 'traverse' },
  { kind: 'line', to: [60, y, -14], feed: 200, role: 'cut' },
  { kind: 'line', to: [0, y, -14], feed: 600, role: 'cut' },
]
const op = (id: string, y: number, tool: Partial<CheckOperation['tool']> = {}): CheckOperation => ({
  planOperationId: id,
  tool: {
    diameter: 6,
    stickout: 20,
    holder: { nutDiameter: 32, nutLength: 25, bodyDiameter: 65 },
    ...tool,
  },
  moves: path(y),
})
const prism = (itemId: string, x: number, zMax: number, zMin = 0): Prism => ({
  itemId,
  footprint: { kind: 'circle', center: [x, 0], radius: 8 },
  zMin,
  zMax,
})

describe('keptMoveCheck', () => {
  const a = op('a', 10)
  const b = op('b', 40)
  const base: CheckInput = {
    operations: [a, b],
    prisms: [prism('i', 60, 12)],
    margin: 2,
    clearanceZ: 20,
  }
  const inputs: CheckInput[] = [
    base,
    { ...base, operations: [b, a] },
    { ...base, operations: [a] },
    { ...base, operations: [{ ...a, moves: path(24) }, b] },
    { ...base, operations: [{ ...a, planOperationId: 'c' }, b] },
    { ...base, operations: [{ ...a, tool: { ...a.tool, diameter: 3 } }, b] },
    { ...base, operations: [a, { ...b, tool: { ...b.tool, shankDiameter: 62 } }] },
    { ...base, operations: [a, { ...b, tool: { ...b.tool, stickout: 2 } }] },
    { ...base, operations: [a, { ...b, tool: { diameter: 6 } }] },
    { ...base, prisms: [prism('i', 90, 12)] },
    { ...base, prisms: [prism('i', 60, 5)] },
    { ...base, prisms: [prism('j', 60, 12)] },
    { ...base, prisms: [prism('i', 60, 12), prism('j', 0, 9, -Infinity)] },
    { ...base, margin: 6 },
    { ...base, clearanceZ: 5 },
    { ...base, fixturePlate: { itemId: 'plate', stockBottom: -12 } },
    { ...base, fixturePlate: { itemId: 'plate', stockBottom: -15 } },
  ]

  it('equals a fresh one, whichever input differs, and is made once', () => {
    const answers: string[] = []
    for (const input of inputs) {
      const fresh = { check: checkWorkholding(input), terms: clampTerms(input) }
      expect(keptMoveCheck(input)).toEqual(fresh)
      answers.push(JSON.stringify([fresh.check, [...fresh.terms]]))
    }
    // each input matters: every answer differs from the first (the last plate is not reached)
    expect(answers.slice(1, -1)).not.toContain(answers[0])
    const before = moveChecks()
    for (const input of inputs) keptMoveCheck({ ...input, operations: [...input.operations] })
    expect(moveChecks()).toBe(before)
  })
})

describe('movesInSetup', () => {
  it('is the same list for the same toolpath and zero, the turned moves for another', () => {
    const tp = {
      passes: [{ moves: path(1) }, { moves: path(2) }],
    } as unknown as Toolpath
    const at = (x: number, y: number) => movesInSetup(tp, [x, y])
    const fresh = (x: number, y: number) =>
      turnToolpath(tp, { rotation: 0, size: [0, 0], zero: [-x, -y] }).passes.flatMap((p) => p.moves)
    expect(at(0, 0)).toBe(at(0, 0))
    expect(at(0, 0)).toEqual([...path(1), ...path(2)])
    for (const [x, y] of [
      [5, 0],
      [5, 7],
      [0, 7],
      [0, 0],
    ] as const) {
      expect(at(x, y)).toEqual(fresh(x, y))
      expect(at(x, y)).toBe(at(x, y))
    }
  })
})
