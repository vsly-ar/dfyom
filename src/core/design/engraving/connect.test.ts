// DF274 Connect: open lines whose ends lie within the tolerance are joined into one groove (a
// straight bridge, its level linear between the ends), loops never; greedy by the nearest end.
// Through the commands: the Waves preset tiled with a 0.4 mm gap is one line per tile, Connect
// 0.5 makes one per row (lifts saved = joins); stored on the feature and record, off with null,
// refused over 5 mm.
// Spec: docs/modes/engraved-patterns.md#connect
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { line } from '../../geometry/2d/model'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { lineChains, profileAt, type RawLine } from '../../geometry/line'
import { connectLines } from '../../geometry/line-connect'
import type { LineGeometry } from '../../geometry/model'
import { designSetup, type DesignSetup } from '../design.fixture'
import { partGeometryInput } from '../load'
import { engravingResolved } from './engraving'

const region2d = nodeRegion2d()
const LID = {
  name: 'Lid',
  shape: 'block',
  length: '150',
  width: '100',
  thickness: '6',
  material: { name: 'Birch plywood', class: 'sheetGood' },
}
const setup = () => designSetup({ services: { region2d }, stock: LID })

const raw = (a: [number, number], b: [number, number], d = 1): RawLine => {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1])
  return { elements: [line(a, b)], closed: false, profile: { s: [0, L], d: [d, d] } }
}

describe('connectLines', () => {
  it('joins ends within the tolerance by a bridge, depth linear across it', () => {
    const c = connectLines([raw([0, 0], [10, 0], 1), raw([10.4, 0], [20, 0], 0.5)], 0.5)
    expect(c.joined).toBe(1)
    expect(c.lines).toHaveLength(1)
    const l = c.lines[0]!
    expect(l.elements).toHaveLength(3)
    expect(l.elements[1]).toEqual(line([10, 0], [10.4, 0]))
    expect(profileAt(l.profile, 10.2)).toBeCloseTo(0.75, 9)
    expect(l.profile.s.at(-1)).toBeCloseTo(20, 9)
  })

  it('keeps ends beyond the tolerance apart, and never joins loops', () => {
    const loop: RawLine = {
      elements: [line([0, 0], [5, 0]), line([5, 0], [5, 5]), line([5, 5], [0, 0])],
      closed: true,
      profile: { s: [0, 1], d: [1, 1] },
    }
    const c = connectLines([raw([0, 0], [10, 0]), raw([10.6, 0], [20, 0]), loop], 0.5)
    expect(c.joined).toBe(0)
    expect(c.lines).toHaveLength(3)
    expect(c.lines.at(-1)).toBe(loop)
  })

  it('takes the nearest end, reversing a line as needed, and grows at the start too', () => {
    // b is reversed (its end is near a's end); c is nearer than d at a's start
    const a = raw([0, 0], [10, 0])
    const b = raw([20, 0], [10.3, 0])
    const c = raw([-5, 0], [-0.1, 0])
    const d = raw([-5, 1], [-0.2, 0.3])
    const r = connectLines([a, b, c, d], 0.5)
    expect(r.joined).toBe(2)
    const first = r.lines[0]!
    expect(first.elements[0]!.a).toEqual([-5, 0])
    expect(first.elements.at(-1)!.b).toEqual([20, 0])
    expect(r.lines).toHaveLength(2)
  })
})

interface Result {
  featureId: string
  lines?: number
  joined?: number
  warnings: { code: string }[]
}
const add = async (s: DesignSetup, args: object = {}) =>
  (await s.run('design.engraving.add', { partId: s.partId, ...args })) as Result
const update = async (s: DesignSetup, args: object) =>
  (await s.run('design.engraving.update', {
    partId: s.partId,
    featureId: 'engraving1',
    ...args,
  })) as Result

function lineOf(s: DesignSetup): LineGeometry {
  const g = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
  const op = g.operations.find((o) => o.id === 'engraving1_line')
  if (op?.kind !== 'line') throw new Error('no line')
  return op
}

describe('design.engraving Connect (DF274)', () => {
  const waves = {
    motif: { preset: 'waves' },
    layout: { lattice: 'square', spacing: { gap: '0.4' } },
  }

  it('joins the Waves tiles of a row into one groove: lifts saved = joins', async () => {
    const s = await setup()
    await add(s, waves)
    const before = engravingResolved('engraving1', s.part().shapes ?? [], region2d)!
    const plunges0 = lineChains(lineOf(s)).lines.length
    const r = await update(s, { connect: '0.5' })
    expect(s.part().features?.[0]).toMatchObject({ connect: { source: '0.5' } })
    expect(s.part().shapes?.find((x) => x.id === 'engraving1_lines')?.engraving?.connect).toBe(0.5)
    const after = engravingResolved('engraving1', s.part().shapes ?? [], region2d)!
    const plunges1 = lineChains(lineOf(s)).lines.length
    expect(after.facts.joined).toBeGreaterThan(0)
    expect(r.joined).toBe(after.facts.joined)
    expect(plunges0 - plunges1).toBe(after.facts.joined)
    expect(after.facts.lines).toBe(before.facts.lines - after.facts.joined!)
    // the bridges add the gaps only
    expect(after.facts.length - before.facts.length).toBeCloseTo(after.facts.joined! * 0.4, 6)
    // numbers for the doc
    console.log(
      `Connect waves gap 0.4 on 150 × 100: ${plunges0} → ${plunges1} entries (${after.facts.joined} joins)`,
    )
  })

  it('null turns it off; over 5 mm is refused at connect', async () => {
    const s = await setup()
    await add(s, { ...waves, connect: '0.5' })
    await update(s, { connect: null })
    expect(s.part().features?.[0]).not.toHaveProperty('connect')
    expect(engravingResolved('engraving1', s.part().shapes ?? [], region2d)!.facts.joined).toBe(
      undefined,
    )
    const e = await s.fail(
      'design.engraving.update',
      { partId: s.partId, featureId: 'engraving1', connect: '6' },
      'model.invariant',
    )
    expect(e.issues.map((i) => [i.path.join('.'), i.rule])).toEqual([['connect', 'connectRange']])
  })
})
