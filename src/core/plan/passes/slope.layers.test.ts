// @module-tag heavy
// DF904: a slope finish takes the clearing's steps in layers before its finishing rows. A 90° V-bit
// (Ø12, a 6 mm cone) on a 45° slope behind a clearing with an entered 4 mm stepdown: each level
// leaves a step 4.28 mm over the slope, more than a row of the V-bit meets under its cone. Over the
// truth before it the pass runs its own rows lifted (in equal bites, each at most what the cone takes; DF983: only where the material stands higher
// than the layer, so none cuts air), then
// its finishing rows as without layers; the material check finds nothing; without the layers it
// is refused. The entered stepdown stays.
// Spec: docs/modes/sloped-floor.md#taking-the-steps-df904
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { materialCheck, materialField } from '../../toolpath/material-check'
import type { Toolpath, ToolpathTool, Vec3 } from '../../toolpath/model'
import { generateRequest, type GeneratorRequest } from '../../toolpath/request'
import { layerDepth } from '../../toolpath/slope-finish'
import { toolProfile } from '../../toolpath/tool-profile'
import { Ok } from '../../../shared/result'
import { decorPlanOperationId } from './roughing'
import { Field, port, sloped, vbit } from './slope.fixture'

/** The cuts' ends, in order. */
const cuts = (tp: Toolpath): Vec3[] =>
  tp.passes
    .flatMap((p) => p.moves)
    .flatMap((m) => (m.kind === 'line' && m.role === 'cut' ? [m.to] : []))

/** The most material (mm) over the tool's own surface on the straight way `a` → `b`. */
function stands(f: Field, a: Vec3, b: Vec3, tool: ToolpathTool): number {
  const p = toolProfile(tool)
  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / f.cell)
  let most = 0
  for (let k = 0; k <= n; k++) {
    const [x, y, z] = [0, 1, 2].map((i) => a[i]! + ((b[i]! - a[i]!) * k) / n) as [
      number,
      number,
      number,
    ]
    for (let v = y - p.radius; v <= y + p.radius; v += f.cell)
      for (let u = x - p.radius; u <= x + p.radius; u += f.cell) {
        const i = Math.floor(u / f.cell)
        const j = Math.floor(v / f.cell)
        if (i < 0 || j < 0 || i >= f.n[0] || j >= f.n[1]) continue
        const r = Math.hypot((i + 0.5) * f.cell - x, (j + 0.5) * f.cell - y)
        if (r < p.radius) most = Math.max(most, f.z[j * f.n[0] + i]! - z - p.surface(r))
      }
  }
  return most
}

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
    // highest first, in equal bites of at most half a millimetre, none above the cone
    const lifts = layers.map((l) => l.lift)
    const bite = lifts.at(-1)!
    expect(bite).toBeLessThanOrEqual(0.5 + 1e-9)
    lifts.forEach((l, i) => expect(l).toBeCloseTo((lifts.length - i) * bite, 9))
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
  // DF983: a slope alone (its rows whole), and one whose left half an earlier, deeper pocket already
  // took: nothing stands there, so the layers run over the rest of the rows only
  it.each([{ name: 'alone' }, { name: 'half of it cut away before', first: true }])(
    'a slope $name: every layer row cuts, none more than one layer may take',
    async ({ first }) => {
      const { ops, update, feeds, chain } = await sloped(
        [
          ...(first === true
            ? [{ center: ['26', '25'] as [string, string], length: '24', width: '24', depth: '19' }]
            : []),
          { center: ['40', '25'], length: '40', width: '16', depth: '1', angle: '45°' },
        ],
        [vbit('12', '90°')],
      )
      const pocket = ops().at(-1)!
      await update(pocket.id, { passes: [{ type: 'slope', feeds }] })
      const all = chain(true)
      const slope = all.find((o) => o.id === decorPlanOperationId(pocket.id, 'slope'))!
      const c = layerDepth(slope.cutter, 1)
      const f = new Field(0.2, [80, 50])
      for (const o of all.slice(0, all.indexOf(slope))) f.sweep(o.tp, o.cutter)
      const whole = new Field(0.2, [80, 50])
      whole.z.set(f.z)
      expect(whole.sweep(slope.tp, slope.cutter), 'a rapid in material').toBeLessThanOrEqual(1e-6)

      let from: Vec3 = [0, 0, 50]
      let air = 0
      const lengths: number[] = []
      for (const pass of slope.tp.passes)
        for (const m of pass.moves) {
          if (m.kind === 'drill') continue
          if (m.role === 'cut') {
            const length = Math.hypot(m.to[0] - from[0], m.to[1] - from[1])
            lengths.push(length)
            // what stands over the tool's surface on the way, the row's plunge included
            expect(stands(f, from, m.to, slope.cutter)).toBeLessThanOrEqual(c + 0.02)
            const before = f.air
            const start = { kind: 'rapid', to: from, role: 'traverse' }
            f.sweep(
              { ...slope.tp, passes: [{ ...pass, moves: [start, m] }] } as Toolpath,
              slope.cutter,
            )
            // (a run no longer than its two leads, 1 mm each, may be all lead: DF1110)
            if (length > 2)
              expect(f.air - before, `a row in air at ${from.join(' ')}`).toBeLessThan(length / 2)
            air += f.air - before
          }
          from = m.to
        }
      expect(slope.tp.slopeLayers).toBeGreaterThan(0)
      // whole rows none; a run's lead past what it cuts is 1 mm an end, plus the truth's cells
      expect(air).toBeLessThanOrEqual(first === true ? lengths.length * 3 : 0)
      // the rows over what is already gone are cut short, else whole
      const longest = Math.max(...lengths)
      if (first === true) expect(Math.min(...lengths)).toBeLessThan(longest - 3)
      const field = materialField(
        [80, 50],
        [0, 0],
        all.map((o) => o.tp),
        6,
      )
      const programs = all.map((o) => ({ tool: o.cutter, toolpath: o.tp }))
      expect(expectOk(materialCheck(field, programs)).hits).toEqual([])
    },
    180_000,
  )
})
