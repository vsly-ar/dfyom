// A tilted setup's fixture in the plan and run scenes (stock model SM-10e): a glyph of what holds
// the stock at its plane's angle, in the part frame (the scenes' world). The machine's vertical is
// the plane's normal, so the fixture is a prism under the stock face opposite the base face: its
// top is that face, its foot a plane parallel to the user plane `height` below the stock's lowest
// corner (the fixture height, else a nominal one). SM-10f: a glyph per fixture type: a wedge is
// that prism; an angle plate a top plate, a base plate and the upright under the high edge; a
// sine vise the two plates, the gauge-block stack under the high edge and the roll under the low
// one. SM-10g: the plates a little inside the stock face, thin; the base plate the top plate's
// footprint straight under it (not the whole face's). Pure.
// Doc: docs/architecture/stock-model.md#sm-10e-implemented, #sm-10f-implemented
import type { UserPlaneDTO } from '../../../../core/design/part.dto'
import { DIRECTION, type StockSize } from '../../../../core/geometry/face'
import type { Vec3 } from '../../../../core/geometry/model'
import { planeFrame } from '../../../../core/geometry/plane'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import type { FixtureView } from '../../viewport'
import { planeGeometryOf } from '../design/plane-view'
import { quantityOf } from '../design/model'

const dot = (a: readonly number[], b: readonly number[]) =>
  a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k]
const unit = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(...a) || 1))

/** Triangles and edge segments of the glyph's solids. */
class Glyph {
  readonly tri: number[] = []
  readonly edges: number[] = []
  private quad(p: Vec3, q: Vec3, r: Vec3, s: Vec3): void {
    this.tri.push(...p, ...q, ...r, ...p, ...r, ...s)
  }
  /** A solid between two loops of four (top, bottom), with its twelve edges. */
  prism(top: readonly Vec3[], bottom: readonly Vec3[]): void {
    this.quad(top[0]!, top[1]!, top[2]!, top[3]!)
    this.quad(bottom[0]!, bottom[3]!, bottom[2]!, bottom[1]!)
    this.tube(top, bottom, true)
  }
  /**
   * The sides between two loops, with the loops as edges; `sharp`: the side edges too (a prism,
   * capped by the caller), else the ends capped (a round solid).
   */
  tube(a: readonly Vec3[], b: readonly Vec3[], sharp = false): void {
    const n = a.length
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n
      this.quad(a[k]!, b[k]!, b[j]!, a[j]!)
      this.edges.push(...a[k]!, ...a[j]!, ...b[k]!, ...b[j]!)
      if (sharp) this.edges.push(...a[k]!, ...b[k]!)
    }
    if (!sharp)
      for (let k = 1; k + 1 < n; k++)
        this.tri.push(...a[0]!, ...a[k]!, ...a[k + 1]!, ...b[0]!, ...b[k + 1]!, ...b[k]!)
  }
}

/** The foot below the lowest corner when the fixture height is unknown (mm). */
export const nominalFixtureFoot = (stock: StockSize): number =>
  Math.max(3, 0.08 * Math.min(stock.length, stock.width))

/** The fixture glyph of a tilted setup; undefined for an axis setup or a plane that does not read. */
export function fixtureGlyph(
  setup: Pick<SetupDTO, 'plane' | 'fixture' | 'fixtureHeight'>,
  planes: readonly UserPlaneDTO[] | undefined,
  stock: StockSize,
): FixtureView | undefined {
  const dto = setup.plane === undefined ? undefined : planes?.find((p) => p.id === setup.plane)
  if (dto === undefined) return undefined
  const g = planeGeometryOf(dto)
  if (!Number.isFinite(g.angle)) return undefined
  const up = planeFrame(g, stock).n
  const d = DIRECTION[dto.face].n
  // the stock face opposite the base face: its four corners, in a loop
  const box: Vec3[] = []
  for (let i = 0; i < 8; i++)
    box.push([i & 1 ? stock.length : 0, i & 2 ? stock.width : 0, i & 4 ? 0 : -stock.thickness])
  const low = Math.min(...box.map((c) => dot(c, d)))
  const face = box.filter((c) => Math.abs(dot(c, d) - low) < 1e-9)
  const centre = face.reduce<Vec3>(
    (a, c) => [a[0] + c[0] / 4, a[1] + c[1] / 4, a[2] + c[2] / 4],
    [0, 0, 0],
  )
  // order the corners around the face's centre
  const a0 = face[0]!.map((x, k) => x - centre[k]!) as unknown as Vec3
  const b0: Vec3 = [
    d[1] * a0[2] - d[2] * a0[1],
    d[2] * a0[0] - d[0] * a0[2],
    d[0] * a0[1] - d[1] * a0[0],
  ]
  const top = [...face].sort((p, q) => {
    const ang = (c: Vec3) => {
      const r = c.map((x, k) => x - centre[k]!)
      return Math.atan2(dot(r, b0), dot(r, a0))
    }
    return ang(p) - ang(q)
  })
  const height =
    setup.fixtureHeight === undefined ? undefined : quantityOf(setup.fixtureHeight)?.canonical
  const foot = height !== undefined && height > 0 ? height : nominalFixtureFoot(stock)
  const floor = Math.min(...box.map((c) => dot(c, up))) - foot
  const glyph = new Glyph()
  const type = setup.fixture ?? 'wedge'
  if (type === 'wedge')
    glyph.prism(
      top,
      top.map((c) => sub(c, scale(up, dot(c, up) - floor))),
    )
  else {
    // SM-10f: a sine vise or angle plate: a top plate under the stock, a base plate on the
    // table, and what holds the angle between them
    const h = (c: Vec3) => dot(c, up) - floor
    const side = Math.min(stock.length, stock.width)
    const plate = Math.max(0.5, Math.min(0.2 * foot, 0.03 * side, 6))
    // the top plate a little inside the stock face (its edges read), the stock on it
    const inset = Math.min(0.06 * side, 6)
    const e1 = unit(sub(top[1]!, top[0]!))
    const e2 = unit(sub(top[3]!, top[0]!))
    const toward = (c: Vec3, e: Vec3) => scale(e, Math.sign(dot(sub(centre, c), e)) * inset)
    const plateTop = top.map((c) => add(c, add(toward(c, e1), toward(c, e2))))
    const under = plateTop.map((c) => sub(c, scale(d, plate)))
    glyph.prism(plateTop, under)
    // the base plate: the top plate's footprint on the table, straight under it
    const floorOf = (c: Vec3) => sub(c, scale(up, h(c)))
    const foot0 = under.map(floorOf)
    glyph.prism(
      foot0.map((c) => add(c, scale(up, plate))),
      foot0,
    )
    // the low and high edges of the top plate's underside; `w` runs along the plate from the
    // low edge to the high one
    const order = [0, 1, 2, 3].sort((p, q) => h(under[p]!) - h(under[q]!))
    const low: [Vec3, Vec3] = [under[order[0]!]!, under[order[1]!]!]
    const high: [Vec3, Vec3] = [under[order[2]!]!, under[order[3]!]!]
    const mid = (e: [Vec3, Vec3]) => scale(add(e[0], e[1]), 0.5)
    const w = unit(sub(mid(high), mid(low)))
    const toBase = (c: Vec3) => sub(c, scale(up, h(c) - plate))
    /** A column from the plate's underside (from `a` to `b`, `depth` back along w) to the base. */
    const column = (a: Vec3, b: Vec3, depth: number) => {
      const loop = [a, b, sub(b, scale(w, depth)), sub(a, scale(w, depth))]
      glyph.prism(loop, loop.map(toBase))
    }
    if (type === 'anglePlate') column(high[0], high[1], plate)
    else {
      // sineVise: a roll under each end of the top plate; the hinge under the low one, the
      // gauge-block stack under the high one
      const r = plate
      const roll = (e: [Vec3, Vec3], toward: Vec3) => {
        const ring = (c: Vec3) => {
          const o = sub(add(c, scale(toward, r)), scale(d, r))
          return Array.from({ length: 12 }, (_, k) => {
            const t = (k / 12) * 2 * Math.PI
            return add(o, add(scale(d, r * Math.cos(t)), scale(toward, r * Math.sin(t))))
          })
        }
        glyph.tube(ring(e[0]), ring(e[1]))
      }
      roll(low, w)
      roll(high, scale(w, -1))
      const span = (e: [Vec3, Vec3], at: number) => add(e[0], scale(sub(e[1], e[0]), at))
      // under a roll: its lowest line, `off` along w
      const below = (c: Vec3, off: number) => add(sub(c, scale(d, 2 * r)), scale(w, off))
      const hinge = [span(low, 0.2), span(low, 0.8)].map((c) => below(c, 1.5 * r))
      if (h(hinge[0]!) > plate + 0.05) column(hinge[0]!, hinge[1]!, r)
      const stack = [span(high, 0.3), span(high, 0.7)].map((c) => below(c, -0.5 * r))
      column(stack[0]!, stack[1]!, r)
    }
  }
  return {
    triangles: Float32Array.from(glyph.tri),
    edges: Float32Array.from(glyph.edges),
    known: height !== undefined,
  }
}
