// PW15b: the relief client: the relief made off the caller's thread (a fake worker running the
// worker's own handler), kept by the toolpath's moves and tool (two reads of one toolpath share
// it), the same relief inline without `Worker`, and the packed moves round trip.
// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw15b
import { describe, expect, it } from 'vitest'
import { line } from '../../../../core/geometry/2d/model'
import { generateDecor, type DecorInput } from '../../../../core/toolpath/decorative'
import { decorRelief, reliefMultiply } from '../../../../core/toolpath/decor-relief'
import type { ToolpathTool } from '../../../../core/toolpath/model'
import { bullNose } from '../../../../core/toolpath/testing/fixtures'
import { createReliefClient, type ReliefWorkerLike } from './decor-relief-client'
import { handleRelief, packMoves, unpackMoves, type ReliefRequest } from './decor-relief-work'

const ball: ToolpathTool = { ...bullNose(6, 3), type: 'ballEndMill' }

function spiral() {
  const i = {
    planOperationId: 'pocket1_spiral',
    tool: ball,
    cutting: { spindleSpeed: 18000, feedRate: 1200, plungeRate: 300 },
    heights: { clearanceHeight: 10, retractHeight: 3 },
    stock: { length: 60, width: 50, thickness: 12 },
    operation: {
      id: 'pocket1',
      surface: -3,
      area: {
        pieces: [
          {
            outer: {
              elements: [
                line([13, 13], [47, 13]),
                line([47, 13], [47, 37]),
                line([47, 37], [13, 37]),
                line([13, 37], [13, 13]),
              ],
            },
            holes: [],
          },
        ],
      },
    },
    strategy: { pattern: 'spiral', depthMax: 0.3, depthMin: 1, pitch: 2, angle: 0, seed: 1 },
  } as DecorInput
  return generateDecor(i).unwrap()
}

/** A worker that answers on a later tick through the worker's own handler. */
function fakeWorker(posted: ReliefRequest[]): ReliefWorkerLike {
  const w: ReliefWorkerLike = {
    onmessage: null,
    onerror: null,
    terminate: () => {},
    postMessage(m) {
      posted.push(m)
      setTimeout(() => {
        const { transfer: _, ...reply } = handleRelief(m)
        w.onmessage?.({ data: reply })
      }, 0)
    },
  }
  return w
}

describe('relief client (PW15b)', () => {
  it('makes the relief in the worker, once per toolpath and tool', async () => {
    const posted: ReliefRequest[] = []
    const client = createReliefClient(() => fakeWorker(posted))
    const tp = spiral()
    const copy = structuredClone(tp)
    expect(client.ready(tp, ball)).toBeUndefined()
    const [a, b] = await Promise.all([client.relief(tp, ball), client.relief(copy, ball)])
    expect(posted).toHaveLength(1)
    expect(a).toBe(b)
    expect(client.ready(copy, ball)).toBe(a)
    const truth = decorRelief(tp, ball)!
    expect(a!.nu).toBe(truth.nu)
    expect(a!.multiply).toEqual(reliefMultiply(truth))
    expect(a!.ms).toBeGreaterThanOrEqual(0)
    // another tool is another relief
    await client.relief(tp, { ...ball, diameter: 4 })
    expect(posted).toHaveLength(2)
  })

  it('without a worker the same relief on this thread', async () => {
    const r = await createReliefClient(undefined).relief(spiral(), ball)
    expect(r!.multiply).toEqual(reliefMultiply(decorRelief(spiral(), ball)!))
  })

  it('the packed moves give the same relief as the toolpath', () => {
    const tp = spiral()
    const again = decorRelief(
      { passes: [{ kind: 'finish', moves: unpackMoves(packMoves(tp)) }] },
      ball,
    )!
    expect(again.depth).toEqual(decorRelief(tp, ball)!.depth)
  })
})
