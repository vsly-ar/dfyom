// Spec: docs/architecture/grbl.md#export-checks (UXP2: Plan's findings from the moves)
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { Machine } from '../library/machine'
import { feed, machineValues } from '../library/library.fixture'
import type { Move, Toolpath } from '../toolpath/model'
import { headroomTools, lowestZ, moveFeedFindings } from './program-checks'

const machine = expectOk(
  Machine.fromDTO({
    ...machineValues(),
    maxFeedRate: { x: feed('2000'), y: feed('2000'), z: feed('500') },
  } as never),
)
const path = (moves: Move[]) =>
  ({ planOperationId: 'a', passes: [{ kind: 'rough', moves }] }) as unknown as Toolpath
const line = (x: number, z: number, feed: number): Move => ({
  kind: 'line',
  to: [x, 0, z],
  feed,
  role: 'cut',
})

describe('findings from a program’s moves (UXP2)', () => {
  it('a move faster along an axis than the machine goes, once per operation', () => {
    // 3-4-5: 1000 mm/min along it is 800 along Z
    const steep = path([line(0, 0, 100), line(3, 4, 1000), line(6, 8, 700)])
    expect(moveFeedFindings([steep], machine)).toMatchObject([
      { rule: 'maxFeedRate', planOperationId: 'a', params: { axis: 'z', speed: 800, max: 500 } },
    ])
    expect(moveFeedFindings([path([line(0, 0, 100), line(3, 4, 600)])], machine)).toEqual([])
  })

  it('the lowest Z per tool and stickout', () => {
    expect(lowestZ(path([line(0, 0, 1), line(1, -4, 1), line(2, -1, 1)]))).toBe(-4)
    const t = { planOperationId: 'a', toolName: 'T', stickout: 20 }
    expect(
      headroomTools([
        { ...t, zMin: -2 },
        { ...t, planOperationId: 'b', zMin: -5 },
        { ...t, stickout: 25, zMin: -1 },
      ]),
    ).toEqual([
      { ...t, zMin: -5 },
      { ...t, stickout: 25, zMin: -1 },
    ])
  })
})
