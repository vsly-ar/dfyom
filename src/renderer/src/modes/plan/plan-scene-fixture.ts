// A tilted setup's fixture in the plan and run scenes (stock model SM-10e): a glyph of what holds
// the stock at its plane's angle, in the part frame (the scenes' world). The machine's vertical is
// the plane's normal, so the fixture is a prism under the stock face opposite the base face: its
// top is that face, its foot a plane parallel to the user plane `height` below the stock's lowest
// corner (the fixture height, else a nominal one). Every fixture type draws the same wedge; the
// type is the inspector's. Pure.
// Doc: docs/architecture/stock-model.md#sm-10e-implemented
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

/** The foot below the lowest corner when the fixture height is unknown (mm). */
export const nominalFixtureFoot = (stock: StockSize): number =>
  Math.max(3, 0.08 * Math.min(stock.length, stock.width))

/** The fixture glyph of a tilted setup; undefined for an axis setup or a plane that does not read. */
export function fixtureGlyph(
  setup: Pick<SetupDTO, 'plane' | 'fixtureHeight'>,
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
  const bottom = top.map((c): Vec3 => {
    const t = dot(c, up) - floor
    return [c[0] - t * up[0], c[1] - t * up[1], c[2] - t * up[2]]
  })
  const tri: number[] = []
  const quad = (p: Vec3, q: Vec3, r: Vec3, s: Vec3) => tri.push(...p, ...q, ...r, ...p, ...r, ...s)
  quad(top[0]!, top[1]!, top[2]!, top[3]!)
  quad(bottom[0]!, bottom[3]!, bottom[2]!, bottom[1]!)
  for (let k = 0; k < 4; k++) {
    const j = (k + 1) % 4
    quad(top[k]!, bottom[k]!, bottom[j]!, top[j]!)
  }
  const edges: number[] = []
  for (let k = 0; k < 4; k++) {
    const j = (k + 1) % 4
    edges.push(...top[k]!, ...top[j]!, ...bottom[k]!, ...bottom[j]!, ...top[k]!, ...bottom[k]!)
  }
  return {
    triangles: Float32Array.from(tri),
    edges: Float32Array.from(edges),
    known: height !== undefined,
  }
}
