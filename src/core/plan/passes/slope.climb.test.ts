// @module-tag heavy
// DF982: a slope finish cuts every row one way, in climb milling. The direction is checked on the
// stock, not on the code's own vectors: M3 turns the cutter clockwise seen from above, so it climbs
// when the material it removes lies on the right of its way. Each row is swept onto a height field
// behind the roughing and the volume it takes right and left of its line is compared. Between
// rows the tool goes by rapids over the material; nothing is fed but a row and its plunge.
// Spec: docs/modes/sloped-floor.md#one-way-climb-df982
import { describe, expect, it } from 'vitest'
import type { Toolpath, ToolpathTool } from '../../toolpath/model'
import { decorPlanOperationId } from './roughing'
import { ball, Field, sloped, vbit } from './slope.fixture'

/** Per cut of `tp`: its direction and the volume (mm³) it removes right and left of its way. */
function sides(f: Field, tp: Toolpath, tool: ToolpathTool) {
  const out: { way: [number, number]; right: number; left: number }[] = []
  let from: readonly number[] = [0, 0, 50]
  for (const pass of tp.passes)
    for (const m of pass.moves) {
      if (m.kind === 'drill') continue
      const before = m.role === 'cut' ? f.z.slice() : undefined
      const start = { kind: 'rapid', to: from, role: 'traverse' }
      f.sweep({ ...tp, passes: [{ ...pass, moves: [start, m] }] } as Toolpath, tool)
      if (before !== undefined) {
        const l = Math.hypot(m.to[0] - from[0]!, m.to[1] - from[1]!)
        const way: [number, number] = [(m.to[0] - from[0]!) / l, (m.to[1] - from[1]!) / l]
        let right = 0
        let left = 0
        for (let j = 0; j < f.n[1]; j++)
          for (let i = 0; i < f.n[0]; i++) {
            const d = before[j * f.n[0] + i]! - f.z[j * f.n[0] + i]!
            if (d <= 0) continue
            const x = (i + 0.5) * f.cell - from[0]!
            const y = (j + 0.5) * f.cell - from[1]!
            if (way[0] * y - way[1] * x > 0) left += d
            else right += d
          }
        out.push({ way, right: right * f.cell ** 2, left: left * f.cell ** 2 })
      }
      from = m.to
    }
  return out
}

describe('the slope finish cuts one way, in climb (DF982)', () => {
  it.each([
    {
      name: 'a V-bit across a 45° slope',
      tool: vbit('12', '90°'),
      width: '16',
      slope: '45°',
      angle: '0°',
      way: [1, 0],
    },
    {
      name: 'a ball along a 15° slope',
      tool: ball('6'),
      width: '30',
      slope: '15°',
      angle: '90°',
      way: [0, -1],
    },
  ])(
    '$name: the material on the right of every row',
    async ({ tool, width, slope, angle, way }) => {
      const { ops, update, feeds, chain } = await sloped(
        [{ center: ['40', '25'], length: '40', width, depth: '1', angle: slope }],
        [tool],
      )
      const pocket = ops()[0]!
      await update(pocket.id, { passes: [{ type: 'slope', feeds, params: { angle } }] })
      const all = chain(true)
      const finish = all.find((o) => o.id === decorPlanOperationId(pocket.id, 'slope'))!
      const f = new Field(0.2, [80, 50])
      for (const o of all.slice(0, all.indexOf(finish))) f.sweep(o.tp, o.cutter)
      const whole = new Field(0.2, [80, 50])
      whole.z.set(f.z)
      expect(whole.sweep(finish.tp, finish.cutter), 'a rapid in material').toBeLessThanOrEqual(1e-6)
      const cuts = sides(f, finish.tp, finish.cutter)
      expect(cuts.length).toBeGreaterThan(1)
      cuts.forEach((c, i) => {
        // the hinge is the vMin edge: the floor falls to +v, so uphill is −v
        expect(c.way[0]).toBeCloseTo(way[0]!, 6)
        expect(c.way[1]).toBeCloseTo(way[1]!, 6)
        // along, the first row opens the slope on both sides of it
        if (angle === '0°' || i > 0)
          expect(c.right, JSON.stringify(c)).toBeGreaterThanOrEqual(c.left)
      })
      const roles = finish.tp.passes.flatMap((p) => p.moves).map((m) => ('role' in m ? m.role : ''))
      expect(roles).not.toContain('link')
      // DF1151: level rows go back low over the row just cut (proven above: no rapid in material);
      // rows up the fall go back at the retract height
      const across = finish.tp.passes
        .flatMap((p) => p.moves)
        .flatMap((m) => (m.kind === 'rapid' && m.role === 'traverse' ? [m.to[2]] : []))
      if (angle === '0°') expect(across.filter((z) => z < 0).length).toBeGreaterThan(cuts.length)
      else expect(Math.min(...across)).toBeGreaterThan(0)
    },
    180_000,
  )
})
