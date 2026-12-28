// @module-tag heavy
// DF903: a sloped pocket falling to an open side whose strip between the stock edge and the slope
// gets narrower than the clearing tool (plus its allowance) further down: every level the tool
// can reach is cleared (the tool runs past the stock edge into air there), not only the ones
// whose strip fits the tool inside the region opened by R + allowance. No gouge of the slope, the
// stock outside the pocket (past its closed sides) untouched.
// One file of the slope*.test.ts family; the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/modes/sloped-floor.md#roughing-stepped-levels
import { describe, expect, it } from 'vitest'
import { Field, port, sloped, toolOf } from './slope.fixture'

describe('a sloped pocket on an open side (DF903)', () => {
  it('clears every level down to the stock edge, past the edge into air only', async () => {
    // 40 × 10 at the back edge (u 20 … 60, v 40 … 50), 1 deep at v = 40, 45° falling to the
    // back (open) side: the plane is at Z −11 on the stock edge
    const { ops, update, feeds, toolpath, request, ids } = await sloped([
      { center: ['40', '45'], length: '40', width: '10', depth: '1', angle: '45°' },
    ])
    const pocket = ops()[0]!
    // the slope finish (the ball, chosen: the floor is too narrow for an automatic one, and a pass
    // without a tool leaves no stock, DF1635): the clearing leaves its stock on the slope
    await update(pocket.id, { passes: [{ type: 'slope', tool: ids[1], feeds }] })
    const req = request(pocket.id) as unknown as {
      inputs: readonly { operation: { onZ: number; depth: number } }[]
    }
    // SE-c: an open level is two inputs, its side passes and its walls
    const floors = [...new Set(req.inputs.map((i) => i.operation.onZ - i.operation.depth))]
    // the whole region to the shallowest point + the leave, then equal steps down to the last
    // level with material at the stock edge (the next, −10.84, lies wholly past it): before DF903
    // the clearing stopped at −5.78, where the strip got narrower than the tool + allowance
    expect(floors).toHaveLength(6)
    expect(Math.min(...floors)).toBeCloseTo(-9.1547, 3)
    const rough = toolpath(pocket.id)
    const plane = (v: number) => -1 - (v - 40)
    const leave = 0.2 * Math.SQRT2
    const f = new Field(0.1, [80, 50])
    expect(f.sweep(rough, toolOf(rough))).toBeLessThanOrEqual(1e-6)
    // within the pocket (away from the closed ends, whose corners with a level's step edge a flat
    // tool cannot reach): never below the plane + the leave, at most one level step above it
    const step = Math.max(...floors.slice(1).map((z, i) => floors[i]! - z))
    let lowest = Infinity
    let highest = -Infinity
    for (let u = 30.05; u < 50; u += 0.1)
      for (let v = 40.05; v < 50; v += 0.1) {
        const d = f.at(u, v) - plane(v)
        lowest = Math.min(lowest, d)
        highest = Math.max(highest, d)
      }
    expect(lowest).toBeGreaterThanOrEqual(leave - 0.02)
    expect(highest).toBeLessThanOrEqual(step + leave + 0.15)
    // outside the pocket (past its closed sides): untouched
    let outside = -Infinity
    for (let u = 0.05; u < 80; u += 0.1)
      for (let v = 0.05; v < 50; v += 0.1)
        if (u < 19.9 || u > 60.1 || v < 39.9) outside = Math.max(outside, -f.at(u, v))
    expect(outside).toBeLessThanOrEqual(1e-9)
  }, 180_000)

  // DF1110: a strip wide enough for the tool on one half only (an outline with a step)
  it('narrower than the tool on one half: that half is cleared too', async () => {
    // u 20 … 60, v 40 … 50; from u = 40 on only v 48.5 … 50
    const to = (u: number, v: number) => ({ kind: 'line', to: [String(u), String(v)] })
    const items = [
      {
        kind: 'path',
        closed: true,
        start: ['20', '40'],
        segments: [to(40, 40), to(40, 48.5), to(60, 48.5), to(60, 50), to(20, 50)],
      },
    ]
    const { ops, update, feeds, chain } = await sloped(
      [],
      undefined,
      async (s) => {
        const partId = s.partId
        const { shapeId } = (await s.run('design.shape.add', { partId, items })) as {
          shapeId: string
        }
        await s.run('design.plane.set', { partId, hinge: 'vMin', angle: '45°' })
        await s.run('design.pocket.add', {
          partId,
          shape: { kind: 'named', shapeId, center: ['40', '45'] },
          depth: '1',
          slope: 'plane1',
        })
      },
      { region2d: port },
    )
    const pocket = ops()[0]!
    await update(pocket.id, { passes: [{ type: 'slope', feeds }] })
    // without side passes, which reach such a strip by themselves (SE-c)
    const rough = chain(false, { tiled: true })[0]!
    const f = new Field(0.1, [80, 50])
    expect(f.sweep(rough.tp, rough.cutter)).toBeLessThanOrEqual(1e-6)
    const leave = 0.2 * Math.SQRT2
    let lowest = Infinity
    let highest = -Infinity
    let outside = 0
    for (let u = 0.05; u < 80; u += 0.1)
      for (let v = 0.05; v < 50; v += 0.1) {
        const inside = v > 40 && u > 20 && u < 60 && (u < 40 || v > 48.5)
        const d = f.at(u, v) + 1 + (v - 40)
        if (!inside) outside = Math.max(outside, -f.at(u, v))
        else {
          lowest = Math.min(lowest, d)
          if (u > 44 && u < 56) highest = Math.max(highest, d)
        }
      }
    expect(outside).toBeLessThanOrEqual(0.02)
    expect(lowest).toBeGreaterThanOrEqual(leave - 0.02)
    expect(highest).toBeLessThanOrEqual(1.8 + leave + 0.15)
  }, 180_000)
})
