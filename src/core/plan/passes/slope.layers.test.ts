// @module-tag heavy
// DF904: a slope finish takes the clearing's steps in layers before its finishing rows. A 90° V-bit
// (Ø12, a 6 mm cone) on a 45° slope behind a clearing with an entered 4 mm stepdown: each level
// leaves a step 4.28 mm over the slope, more than a row of the V-bit meets under its cone. Over the
// truth before it the pass runs its own rows lifted (each layer at most what the cone takes), then
// its finishing rows as without layers; the material check finds nothing; without the layers it
// is refused. The entered stepdown stays.
// Spec: docs/modes/sloped-floor.md#taking-the-steps-df904
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { materialCheck, materialField } from '../../toolpath/material-check'
import type { Toolpath, Vec3 } from '../../toolpath/model'
import { generateRequest, type GeneratorRequest } from '../../toolpath/request'
import { layerDepth } from '../../toolpath/slope-finish'
import { Ok } from '../../../shared/result'
import { decorPlanOperationId } from './roughing'
import { port, sloped, vbit } from './slope.fixture'

/** The cuts' ends, in order. */
const cuts = (tp: Toolpath): Vec3[] =>
  tp.passes
    .flatMap((p) => p.moves)
    .flatMap((m) => (m.kind === 'line' && m.role === 'cut' ? [m.to] : []))

describe('the slope finish takes the clearing’s steps (DF904)', () => {
  it('a V-bit behind a 4 mm stepdown: layers, then the same finish; nothing over the cone', async () => {
    const { ops, update, feeds, chain, s, planId } = await sloped(
      [{ center: ['40', '25'], length: '40', width: '16', depth: '1', angle: '45°' }],
      [vbit('12', '90°')],
    )
    const pocket = ops()[0]!
    await update(pocket.id, {
      passes: [
        { type: 'clear', feeds: { overrides: { stepdown: '4' } } },
        { type: 'slope', feeds },
      ],
    })
    const all = chain(true)
    const slope = all.find((o) => o.id === decorPlanOperationId(pocket.id, 'slope'))!
    // one layer takes at most the cone (6 mm) less its height 1 mm inside the rim (5 mm on 45°)
    // less half a cell up the slope
    expect(layerDepth(slope.cutter, 1)).toBeCloseTo(0.5, 9)
    const layers = (
      slope.request as GeneratorRequest & {
        inputs: readonly { operation: { layers?: readonly { lift: number }[] } }[]
      }
    ).inputs[0]!.operation.layers!
    expect(layers.length).toBeGreaterThan(0)
    expect(slope.tp.slopeLayers).toBe(layers.length)
    // highest first, half a millimetre apart, none above the cone
    const lifts = layers.map((l) => l.lift)
    expect(lifts).toEqual([...lifts].sort((a, b) => b - a))
    expect(lifts.at(-1)).toBeCloseTo(0.5, 9)
    expect(lifts[0]).toBeLessThanOrEqual(6 + 1e-9)

    // the finishing rows as without layers
    const plain = { ...slope.request } as GeneratorRequest & { inputs: readonly object[] }
    const first = plain.inputs[0] as { operation: { layers?: unknown } }
    const { layers: _, ...operation } = first.operation
    const without = expectOk(
      generateRequest({ ...plain, inputs: [{ ...first, operation }] } as never, undefined, () =>
        Ok(port),
      ),
    )
    const finish = cuts(without)
    expect(cuts(slope.tp).slice(-finish.length)).toEqual(finish)
    expect(cuts(slope.tp).length).toBeGreaterThan(finish.length)

    // the material check over the program: nothing under material above the cone with the
    // layers, refused without them
    const check = (tp: Toolpath) => {
      const tps = all.map((o) => (o === slope ? tp : o.tp))
      const field = materialField([80, 50], [0, 0], tps, 6)
      return expectOk(
        materialCheck(
          field,
          all.map((o, i) => ({ tool: o.cutter, toolpath: tps[i]! })),
        ),
      ).hits.filter((h) => h.kind === 'cut')
    }
    expect(check(slope.tp)).toEqual([])
    expect(check(without).map((h) => h.index)).toEqual([all.indexOf(slope)])

    // the entered stepdown stays
    const f = s.query('plan.operation.feeds.get', { planId, planOperationId: pocket.id }) as {
      fields: { stepdown: { value: number; source: string } }
    }
    expect(f.fields.stepdown).toMatchObject({ value: 4, source: 'override' })
  }, 180_000)
})
