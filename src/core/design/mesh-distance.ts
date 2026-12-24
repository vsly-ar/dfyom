/**
 * Closest-point distances to a triangle mesh (DF60 P4): a bounding volume hierarchy over the
 * triangles and the distance from a point to the nearest one, for compare's `maxDev` (the largest
 * distance of a missing or extra piece's vertices to the other surface), and the signed distance
 * of each part vertex to the reference for the compare overlay (P5): by the pseudo-normal for a
 * closed mesh, by the generalized winding number for an open one (holes in the mesh). Pure and
 * headless. Doc: docs/modes/reference-tools.md#method-rt-f
 */

/** Triangles per leaf. */
const LEAF = 8

/**
 * A static BVH over `count` triangles: corner `k` of triangle `t` is vertex `indices[3t + k]` of
 * `positions` (x, y, z per vertex), or vertex `3t + k` without `indices` (a triangle soup).
 */
export class MeshBvh {
  /** Per node: min x, y, z, max x, y, z. */
  private readonly boxes: Float64Array
  /** Per node: first child (inner) or first triangle in `order` (leaf). */
  private readonly first: Int32Array
  /** Per node: 0 for an inner node (children `first`, `first + 1`), else the leaf's triangle count. */
  private readonly count: Int32Array
  /** Triangle ids in leaf order. */
  private readonly order: Int32Array
  /** Corner coordinates per triangle (9 float64 each), in triangle order. */
  private readonly corners: Float64Array
  /**
   * Per triangle its plane: unit normal and offset, or zeros when it is too thin for a normal to
   * trust. No point of the triangle is nearer than its plane, which rules most out (DF1409).
   */
  private readonly planes: Float64Array
  /** Nodes in use; a child's index is always above its parent's. */
  private readonly nodes: number
  readonly triangles: number

  constructor(positions: ArrayLike<number>, indices?: ArrayLike<number>) {
    const n = indices === undefined ? positions.length / 9 : indices.length / 3
    this.triangles = n
    const corners = new Float64Array(n * 9)
    for (let t = 0; t < n; t++)
      for (let k = 0; k < 3; k++) {
        const v = indices === undefined ? 3 * t + k : indices[3 * t + k]!
        corners[9 * t + 3 * k] = positions[3 * v]!
        corners[9 * t + 3 * k + 1] = positions[3 * v + 1]!
        corners[9 * t + 3 * k + 2] = positions[3 * v + 2]!
      }
    this.corners = corners
    this.planes = planesOf(corners, n)
    const centre = new Float64Array(n * 3)
    for (let t = 0; t < n; t++)
      for (let a = 0; a < 3; a++)
        centre[3 * t + a] =
          (corners[9 * t + a]! + corners[9 * t + 3 + a]! + corners[9 * t + 6 + a]!) / 3
    const order = new Int32Array(n)
    for (let t = 0; t < n; t++) order[t] = t
    const maxNodes = Math.max(1, 2 * Math.ceil(n / LEAF) * 2)
    const boxes = new Float64Array(maxNodes * 6)
    const first = new Int32Array(maxNodes)
    const count = new Int32Array(maxNodes)
    let nodes = 1
    // iterative build: [node, start, end]
    const stack: number[] = [0, 0, n]
    while (stack.length > 0) {
      const end = stack.pop()!
      const start = stack.pop()!
      const node = stack.pop()!
      let lo0 = Infinity,
        lo1 = Infinity,
        lo2 = Infinity,
        hi0 = -Infinity,
        hi1 = -Infinity,
        hi2 = -Infinity
      let c0 = Infinity,
        c1 = Infinity,
        c2 = Infinity,
        d0 = -Infinity,
        d1 = -Infinity,
        d2 = -Infinity
      for (let i = start; i < end; i++) {
        const t = order[i]!
        for (let k = 0; k < 3; k++) {
          const x = corners[9 * t + 3 * k]!,
            y = corners[9 * t + 3 * k + 1]!,
            z = corners[9 * t + 3 * k + 2]!
          if (x < lo0) lo0 = x
          if (y < lo1) lo1 = y
          if (z < lo2) lo2 = z
          if (x > hi0) hi0 = x
          if (y > hi1) hi1 = y
          if (z > hi2) hi2 = z
        }
        const x = centre[3 * t]!,
          y = centre[3 * t + 1]!,
          z = centre[3 * t + 2]!
        if (x < c0) c0 = x
        if (y < c1) c1 = y
        if (z < c2) c2 = z
        if (x > d0) d0 = x
        if (y > d1) d1 = y
        if (z > d2) d2 = z
      }
      boxes.set([lo0, lo1, lo2, hi0, hi1, hi2], node * 6)
      if (end - start <= LEAF || nodes + 2 > maxNodes) {
        first[node] = start
        count[node] = end - start
        continue
      }
      // split at the median of the widest centre extent
      const ex = [d0 - c0, d1 - c1, d2 - c2]
      const axis = ex[0]! >= ex[1]! && ex[0]! >= ex[2]! ? 0 : ex[1]! >= ex[2]! ? 1 : 2
      const mid = (start + end) >> 1
      selectNth(order, start, end, mid, (t) => centre[3 * t + axis]!)
      const left = nodes
      nodes += 2
      first[node] = left
      count[node] = 0
      stack.push(left, start, mid, left + 1, mid, end)
    }
    this.boxes = boxes
    this.first = first
    this.count = count
    this.order = order
    this.nodes = nodes
  }

  /** The point of triangle `t` nearest to (x, y, z), into `out`. */
  pointOn(t: number, x: number, y: number, z: number, out: Float64Array): void {
    closestOnTriangle(this.corners, t, x, y, z, out)
  }

  /**
   * The nearest point of the mesh to `p`: its distance and the triangle; `Infinity` for an empty
   * mesh. Stops early once a triangle is closer than `stopBelow` (a caller that only needs to
   * know the distance is under a bound). `hint`, a triangle likely near (the last query's), is
   * tried first: its distance prunes the search.
   */
  closest(
    px: number,
    py: number,
    pz: number,
    stopBelow = 0,
    hint = -1,
  ): { distance: number; triangle: number } {
    let best = Infinity
    let bestT = -1
    if (this.triangles === 0) return { distance: Infinity, triangle: -1 }
    const stop2 = stopBelow * stopBelow
    // scratch reused across queries (millions per compare; P5 performance)
    const stack = this.stack
    // the box distances of the nodes on the stack
    const far = this.far
    const q = this.q
    // a nearby query's triangle bounds the search from the start (P5 performance)
    if (hint >= 0 && hint < this.triangles) {
      closestOnTriangle(this.corners, hint, px, py, pz, q)
      const dx = q[0]! - px,
        dy = q[1]! - py,
        dz = q[2]! - pz
      best = dx * dx + dy * dy + dz * dz
      bestT = hint
      if (best <= stop2) return { distance: Math.sqrt(best), triangle: bestT }
    }
    const { boxes, planes, corners, order, count, first: firsts } = this
    // how far a triangle's plane may be for the triangle to count
    let reach = Math.sqrt(best) + PLANE_SLACK
    let top = 0
    far[top] = boxDistance2(boxes, 0, px, py, pz)
    stack[top++] = 0
    while (top > 0) {
      const node = stack[--top]!
      if (far[top]! >= best) continue
      const c = count[node]!
      if (c > 0) {
        const s = firsts[node]!
        for (let i = s; i < s + c; i++) {
          const t = order[i]!
          if (planeDistance(planes, t, px, py, pz) > reach) continue
          closestOnTriangle(corners, t, px, py, pz, q)
          const dx = q[0]! - px,
            dy = q[1]! - py,
            dz = q[2]! - pz
          const d2 = dx * dx + dy * dy + dz * dz
          if (d2 < best) {
            best = d2
            bestT = t
            if (d2 <= stop2) return { distance: Math.sqrt(best), triangle: bestT }
            reach = Math.sqrt(best) + PLANE_SLACK
          }
        }
        continue
      }
      const a = firsts[node]!
      const da = boxDistance2(boxes, a, px, py, pz)
      const db = boxDistance2(boxes, a + 1, px, py, pz)
      // nearer child last, so it is popped first
      const near = da < db ? a : a + 1
      const dn = da < db ? da : db
      const df = da < db ? db : da
      if (df < best) {
        far[top] = df
        stack[top++] = 2 * a + 1 - near
      }
      if (dn < best) {
        far[top] = dn
        stack[top++] = near
      }
    }
    return { distance: Math.sqrt(best), triangle: bestT }
  }

  /**
   * A triangle within `r` of `p`, or -1 when none is: `closest` for who needs no distance, and much
   * less work where the mesh is far, as nothing beyond `r` is looked at. `hint` as there.
   */
  within(px: number, py: number, pz: number, r: number, hint = -1): number {
    if (this.triangles === 0) return -1
    if (hint >= 0 && hint < this.triangles && this.isWithin(hint, px, py, pz, r)) return hint
    const { stack, boxes, count, first: firsts, order } = this
    // a hair more: at `r` itself the triangles decide
    const most = r * r * (1 + 1e-9)
    let top = 0
    if (boxDistance2(boxes, 0, px, py, pz) <= most) stack[top++] = 0
    while (top > 0) {
      const node = stack[--top]!
      const c = count[node]!
      const first = firsts[node]!
      if (c === 0) {
        if (boxDistance2(boxes, first + 1, px, py, pz) <= most) stack[top++] = first + 1
        if (boxDistance2(boxes, first, px, py, pz) <= most) stack[top++] = first
        continue
      }
      for (let i = first; i < first + c; i++)
        if (this.isWithin(order[i]!, px, py, pz, r)) return order[i]!
    }
    return -1
  }

  /** Whether triangle `t` is within `r` of `p`. */
  isWithin(t: number, px: number, py: number, pz: number, r: number): boolean {
    if (planeDistance(this.planes, t, px, py, pz) > r + PLANE_SLACK) return false
    const q = this.q
    closestOnTriangle(this.corners, t, px, py, pz, q)
    const dx = q[0]! - px,
      dy = q[1]! - py,
      dz = q[2]! - pz
    // as `closest` has it, to the last bit: the two decide alike at `r` itself
    return Math.sqrt(dx * dx + dy * dy + dz * dz) <= r
  }

  /**
   * Whether the segment from `a` to `b` surely stays farther than `r` from the mesh: no triangle's
   * box comes within `r` of the segment's, or its plane keeps both ends further off on one side.
   * False only says that it may not.
   */
  clear(a: Point, b: Point, r: number): boolean {
    if (this.triangles === 0) return true
    const { stack, boxes, count, first: firsts, order, planes, corners } = this
    const by = r + PLANE_SLACK
    const x0 = Math.min(a[0], b[0]) - by,
      y0 = Math.min(a[1], b[1]) - by,
      z0 = Math.min(a[2], b[2]) - by
    const x1 = Math.max(a[0], b[0]) + by,
      y1 = Math.max(a[1], b[1]) + by,
      z1 = Math.max(a[2], b[2]) + by
    let top = 0
    stack[top++] = 0
    while (top > 0) {
      const node = stack[--top]!
      const o = 6 * node
      if (
        boxes[o]! > x1 ||
        boxes[o + 1]! > y1 ||
        boxes[o + 2]! > z1 ||
        boxes[o + 3]! < x0 ||
        boxes[o + 4]! < y0 ||
        boxes[o + 5]! < z0
      )
        continue
      const c = count[node]!
      const first = firsts[node]!
      if (c === 0) {
        stack[top++] = first
        stack[top++] = first + 1
        continue
      }
      for (let i = first; i < first + c; i++) {
        const t = order[i]!
        const k = 9 * t
        if (
          Math.min(corners[k]!, corners[k + 3]!, corners[k + 6]!) > x1 ||
          Math.min(corners[k + 1]!, corners[k + 4]!, corners[k + 7]!) > y1 ||
          Math.min(corners[k + 2]!, corners[k + 5]!, corners[k + 8]!) > z1 ||
          Math.max(corners[k]!, corners[k + 3]!, corners[k + 6]!) < x0 ||
          Math.max(corners[k + 1]!, corners[k + 4]!, corners[k + 7]!) < y0 ||
          Math.max(corners[k + 2]!, corners[k + 5]!, corners[k + 8]!) < z0
        )
          continue
        const da = signedPlaneDistance(planes, t, a[0], a[1], a[2])
        const db = signedPlaneDistance(planes, t, b[0], b[1], b[2])
        if (!((da > by && db > by) || (da < -by && db < -by))) return false
      }
    }
    return true
  }

  /**
   * The signed distance from `p` to the mesh (DF60 P5): negative inside a closed, outward mesh.
   * The sign is that of `p − q` along the angle-weighted pseudo-normal at the closest point `q`
   * (Bærentzen and Aanæs 2005): the face normal inside a face, the mean of the faces' normals
   * on an edge, their angle-weighted mean at a vertex, so concave and convex edges are right.
   * Triangles within a hair of the nearest distance count when their closest point is the same
   * (they share that edge or vertex); one equally near elsewhere (on the medial axis) does not.
   *
   * An `open` mesh (holes in it, DF60) is taken in the orientation of its signed volume (an
   * inside-out export reads the same). Its pseudo-normal is still exact where the closest point's
   * faces are all there; at a hole's rim (the closest point on a boundary edge or vertex) half of
   * them are missing, and the sign comes from the generalized winding number (`windingNumber`):
   * inside from ½.
   */
  signedDistance(px: number, py: number, pz: number, open = false): number {
    if (this.triangles === 0) return Infinity
    const rims = open ? this.rims() : undefined
    let rim = false
    let best = Infinity
    let nx = 0,
      ny = 0,
      nz = 0
    let qx = 0,
      qy = 0,
      qz = 0
    const stack = this.stack
    const q = this.q
    let top = 0
    stack[top++] = 0
    while (top > 0) {
      const node = stack[--top]!
      const slack = best * (1 + TIE) + TIE_ABS
      if (boxDistance2(this.boxes, node, px, py, pz) > slack) continue
      const c = this.count[node]!
      if (c > 0) {
        const s = this.first[node]!
        for (let i = s; i < s + c; i++) {
          const t = this.order[i]!
          const region = closestOnTriangle(this.corners, t, px, py, pz, q)
          const dx = q[0]! - px,
            dy = q[1]! - py,
            dz = q[2]! - pz
          const d2 = dx * dx + dy * dy + dz * dz
          if (d2 > best * (1 + TIE) + TIE_ABS) continue
          if (d2 < best * (1 - TIE) - TIE_ABS) {
            nx = ny = nz = 0
            rim = false
          } else {
            // tied: only a triangle through the same closest point shares its pseudo-normal
            const ex = q[0]! - qx,
              ey = q[1]! - qy,
              ez = q[2]! - qz
            if (ex * ex + ey * ey + ez * ez > (best + 1) * SAME_POINT2) continue
          }
          if (d2 < best) {
            best = d2
            qx = q[0]!
            qy = q[1]!
            qz = q[2]!
          }
          if (rims !== undefined && region > 0 && (rims[t]! & RIM_BIT[region]!) !== 0) rim = true
          const w = this.weight(t, region)
          const n = this.normal(t)
          nx += w * n[0]
          ny += w * n[1]
          nz += w * n[2]
        }
        continue
      }
      const a = this.first[node]!
      stack[top++] = a
      stack[top++] = a + 1
    }
    const d = Math.sqrt(best)
    if (rims !== undefined) {
      const sense = this.orientation()
      if (rim) return sense * this.windingNumber(px, py, pz) >= 0.5 ? -d : d
      const side = (px - qx) * nx + (py - qy) * ny + (pz - qz) * nz
      return sense * side < 0 ? -d : d
    }
    const side = (px - qx) * nx + (py - qy) * ny + (pz - qz) * nz
    return side < 0 ? -d : d
  }

  /**
   * Per triangle (lazily, open meshes only): which of its features lie on the mesh's boundary,
   * as `RIM_BIT` gives them per `closestOnTriangle` region. Corners are joined where their
   * coordinates are equal (a welded or an STL mesh repeats them exactly).
   */
  private rims(): Uint8Array {
    if (this.rim !== undefined) return this.rim
    const n = this.triangles
    const c = this.corners
    const ids = new Int32Array(3 * n)
    const byKey = new Map<string, number>()
    for (let i = 0; i < 3 * n; i++) {
      const key = `${c[3 * i]},${c[3 * i + 1]},${c[3 * i + 2]}`
      let id = byKey.get(key)
      if (id === undefined) {
        id = byKey.size
        byKey.set(key, id)
      }
      ids[i] = id
    }
    const vertices = byKey.size
    // undirected edges: how many triangles use each
    const uses = new Map<number, number>()
    const edgeKey = (a: number, b: number) => (a < b ? a * vertices + b : b * vertices + a)
    for (let t = 0; t < n; t++)
      for (const [a, b] of EDGES) {
        const k = edgeKey(ids[3 * t + a]!, ids[3 * t + b]!)
        uses.set(k, (uses.get(k) ?? 0) + 1)
      }
    const onRim = new Uint8Array(vertices)
    const out = new Uint8Array(n)
    for (let t = 0; t < n; t++)
      EDGES.forEach(([a, b], e) => {
        if (uses.get(edgeKey(ids[3 * t + a]!, ids[3 * t + b]!)) !== 1) return
        out[t]! |= 8 << e
        onRim[ids[3 * t + a]!] = 1
        onRim[ids[3 * t + b]!] = 1
      })
    for (let t = 0; t < n; t++)
      for (let k = 0; k < 3; k++) if (onRim[ids[3 * t + k]!] === 1) out[t]! |= 1 << k
    this.rim = out
    return out
  }

  /** +1 when the mesh's signed volume (about its box centre) is positive (outward), else −1. */
  private orientation(): number {
    if (this.sense !== undefined) return this.sense
    const c = this.corners
    const o = [0, 1, 2].map((a) => (this.boxes[a]! + this.boxes[3 + a]!) / 2)
    let v = 0
    for (let t = 0; t < this.triangles; t++) {
      const i = 9 * t
      const ax = c[i]! - o[0]!,
        ay = c[i + 1]! - o[1]!,
        az = c[i + 2]! - o[2]!
      const bx = c[i + 3]! - o[0]!,
        by = c[i + 4]! - o[1]!,
        bz = c[i + 5]! - o[2]!
      const cx = c[i + 6]! - o[0]!,
        cy = c[i + 7]! - o[1]!,
        cz = c[i + 8]! - o[2]!
      v += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
    }
    this.sense = v < 0 ? -1 : 1
    return this.sense
  }

  /**
   * The generalized winding number of the mesh at `p` (Jacobson, Kavan and Sorkine-Hornung 2013):
   * the triangles' signed solid angles over 4π, 1 inside a closed outward mesh and 0 outside; an
   * open mesh's holes are filled smoothly, so it is ½ in a hole and goes to 1 or 0 away from it.
   * Nodes far from `p` (beyond `WINDING_BETA` times their radius) count as their dipole, the
   * area vector at the area centroid (Barill et al. 2018, first order); the rest exactly.
   */
  windingNumber(px: number, py: number, pz: number): number {
    if (this.triangles === 0) return 0
    const dip = this.dipoles()
    const c = this.corners
    const stack = this.stack
    let sum = 0
    let top = 0
    stack[top++] = 0
    while (top > 0) {
      const node = stack[--top]!
      const o = 7 * node
      const dx = dip[o + 3]! - px,
        dy = dip[o + 4]! - py,
        dz = dip[o + 5]! - pz
      const r2 = dx * dx + dy * dy + dz * dz
      const far = dip[o + 6]! * WINDING_BETA
      if (r2 > far * far) {
        sum += (dip[o]! * dx + dip[o + 1]! * dy + dip[o + 2]! * dz) / (r2 * Math.sqrt(r2))
        continue
      }
      const n = this.count[node]!
      if (n === 0) {
        stack[top++] = this.first[node]!
        stack[top++] = this.first[node]! + 1
        continue
      }
      const s = this.first[node]!
      for (let i = s; i < s + n; i++) sum += solidAngle(c, this.order[i]!, px, py, pz)
    }
    return sum / (4 * Math.PI)
  }

  /**
   * Per node (lazily, open meshes only): area vector (x, y, z), area centroid (x, y, z) and the
   * radius of its box around that centroid.
   */
  private dipoles(): Float64Array {
    if (this.dipole !== undefined) return this.dipole
    const c = this.corners
    const out = new Float64Array(this.nodes * 7)
    const area = new Float64Array(this.nodes)
    // area vector and area-weighted centre sum of the node, before dividing by the area
    const acc = [0, 0, 0, 0, 0, 0]
    for (let node = this.nodes - 1; node >= 0; node--) {
      const o = 7 * node
      const n = this.count[node]!
      acc.fill(0)
      let sum = 0
      if (n === 0) {
        for (const ch of [this.first[node]!, this.first[node]! + 1]) {
          const oc = 7 * ch
          for (let a = 0; a < 3; a++) {
            acc[a] = acc[a]! + out[oc + a]!
            acc[3 + a] = acc[3 + a]! + out[oc + 3 + a]! * area[ch]!
          }
          sum += area[ch]!
        }
      } else {
        const s = this.first[node]!
        for (let i = s; i < s + n; i++) {
          const t = 9 * this.order[i]!
          const ux = c[t + 3]! - c[t]!,
            uy = c[t + 4]! - c[t + 1]!,
            uz = c[t + 5]! - c[t + 2]!
          const vx = c[t + 6]! - c[t]!,
            vy = c[t + 7]! - c[t + 1]!,
            vz = c[t + 8]! - c[t + 2]!
          const ax = (uy * vz - uz * vy) / 2,
            ay = (uz * vx - ux * vz) / 2,
            az = (ux * vy - uy * vx) / 2
          acc[0] = acc[0]! + ax
          acc[1] = acc[1]! + ay
          acc[2] = acc[2]! + az
          const w = Math.hypot(ax, ay, az)
          sum += w
          for (let a = 0; a < 3; a++)
            acc[3 + a] = acc[3 + a]! + (w * (c[t + a]! + c[t + 3 + a]! + c[t + 6 + a]!)) / 3
        }
      }
      area[node] = sum
      for (let a = 0; a < 6; a++) out[o + a] = acc[a]!
      const b = 6 * node
      if (sum > 0) for (let a = 0; a < 3; a++) out[o + 3 + a] = out[o + 3 + a]! / sum
      else
        for (let a = 0; a < 3; a++)
          out[o + 3 + a] = (this.boxes[b + a]! + this.boxes[b + 3 + a]!) / 2
      // the farthest box corner from the centroid bounds every triangle of the node
      let r2 = 0
      for (let k = 0; k < 8; k++) {
        let d2 = 0
        for (let a = 0; a < 3; a++) {
          const e = this.boxes[b + a + (k & (1 << a) ? 3 : 0)]! - out[o + 3 + a]!
          d2 += e * e
        }
        r2 = Math.max(r2, d2)
      }
      out[o + 6] = Math.sqrt(r2)
    }
    this.dipole = out
    return out
  }

  private readonly stack = new Int32Array(256)
  private readonly far = new Float64Array(256)
  private readonly q = new Float64Array(3)
  private normals: Float64Array | undefined
  private dipole: Float64Array | undefined
  private rim: Uint8Array | undefined
  private sense: number | undefined

  /** Unit normal of triangle `t` (right-handed corner order). */
  private normal(t: number): [number, number, number] {
    if (this.normals === undefined) {
      const c = this.corners
      const out = new Float64Array(this.triangles * 3)
      for (let i = 0; i < this.triangles; i++) {
        const o = 9 * i
        const ux = c[o + 3]! - c[o]!,
          uy = c[o + 4]! - c[o + 1]!,
          uz = c[o + 5]! - c[o + 2]!
        const vx = c[o + 6]! - c[o]!,
          vy = c[o + 7]! - c[o + 1]!,
          vz = c[o + 8]! - c[o + 2]!
        const x = uy * vz - uz * vy,
          y = uz * vx - ux * vz,
          z = ux * vy - uy * vx
        const l = Math.hypot(x, y, z) || 1
        out[3 * i] = x / l
        out[3 * i + 1] = y / l
        out[3 * i + 2] = z / l
      }
      this.normals = out
    }
    const n = this.normals
    return [n[3 * t]!, n[3 * t + 1]!, n[3 * t + 2]!]
  }

  /** Pseudo-normal weight of triangle `t` for a closest point in `region` (`closestOnTriangle`). */
  private weight(t: number, region: number): number {
    if (region < 1 || region > 3) return 1 // face or edge
    // a vertex: the triangle's angle there
    const c = this.corners
    const o = 9 * t
    const k = region - 1
    const a = o + 3 * k,
      b = o + 3 * ((k + 1) % 3),
      d = o + 3 * ((k + 2) % 3)
    const ux = c[b]! - c[a]!,
      uy = c[b + 1]! - c[a + 1]!,
      uz = c[b + 2]! - c[a + 2]!
    const vx = c[d]! - c[a]!,
      vy = c[d + 1]! - c[a + 1]!,
      vz = c[d + 2]! - c[a + 2]!
    const cross = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
    return Math.atan2(cross, ux * vx + uy * vy + uz * vz)
  }
}

/**
 * The signed distance of every vertex of `positions` (x, y, z each, part frame) to the mesh of
 * `bvh` (DF60 P5): positive outside it (extra material), negative inside (missing material).
 */
export function signedDistances(
  bvh: MeshBvh,
  positions: ArrayLike<number>,
  open = false,
): Float32Array {
  const n = Math.floor(positions.length / 3)
  const out = new Float32Array(n)
  for (let v = 0; v < n; v++)
    out[v] = bvh.signedDistance(
      positions[3 * v]!,
      positions[3 * v + 1]!,
      positions[3 * v + 2]!,
      open,
    )
  return out
}

/** Relative and absolute slack (squared mm) for triangles tied at the nearest distance. */
const TIE = 1e-9
const TIE_ABS = 1e-18
/** Tied triangles' closest points within this (squared, relative to the distance² + 1) are one. */
const SAME_POINT2 = 1e-16
/** A triangle's edges ab, ac, bc (regions 4–6 of `closestOnTriangle`) as corner pairs. */
const EDGES = [
  [0, 1],
  [0, 2],
  [1, 2],
] as const
/**
 * The `rims` bit of a `closestOnTriangle` region: corners a, b, c (regions 1–3) bits 0–2, edges
 * ab, ac, bc (regions 4–6) bits 3–5; a face's interior (0) is never on the boundary.
 */
const RIM_BIT = [0, 1, 2, 4, 8, 16, 32] as const
/**
 * A node counts as its dipole beyond this many times its radius (Barill et al. use 2 with second
 * order terms; first order at 4 is within 0.005 of the exact sum on the enclosure).
 */
const WINDING_BETA = 4

/**
 * The signed solid angle of triangle `t` seen from p (Van Oosterom and Strackee 1983): positive
 * when p is behind it (on the side its right-handed normal points away from).
 */
function solidAngle(c: Float64Array, t: number, px: number, py: number, pz: number): number {
  const o = 9 * t
  const ax = c[o]! - px,
    ay = c[o + 1]! - py,
    az = c[o + 2]! - pz
  const bx = c[o + 3]! - px,
    by = c[o + 4]! - py,
    bz = c[o + 5]! - pz
  const cx = c[o + 6]! - px,
    cy = c[o + 7]! - py,
    cz = c[o + 8]! - pz
  const la = Math.hypot(ax, ay, az),
    lb = Math.hypot(bx, by, bz),
    lc = Math.hypot(cx, cy, cz)
  const det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
  const den =
    la * lb * lc +
    (ax * bx + ay * by + az * bz) * lc +
    (ax * cx + ay * cy + az * cz) * lb +
    (bx * cx + by * cy + bz * cz) * la
  return 2 * Math.atan2(det, den)
}

type Point = readonly [number, number, number]

/** What rounding may take from a distance to a plane (mm; far more than it does). */
const PLANE_SLACK = 1e-6
/** Below this part of its longest edge squared, twice a triangle's area says nothing of its normal. */
const THIN = 1e-6

/** Unit normal and offset of each triangle (`MeshBvh.planes`). */
function planesOf(c: Float64Array, n: number): Float64Array {
  const out = new Float64Array(4 * n)
  for (let t = 0; t < n; t++) {
    const o = 9 * t
    const ux = c[o + 3]! - c[o]!,
      uy = c[o + 4]! - c[o + 1]!,
      uz = c[o + 5]! - c[o + 2]!
    const vx = c[o + 6]! - c[o]!,
      vy = c[o + 7]! - c[o + 1]!,
      vz = c[o + 8]! - c[o + 2]!
    const x = uy * vz - uz * vy,
      y = uz * vx - ux * vz,
      z = ux * vy - uy * vx
    const l = Math.sqrt(x * x + y * y + z * z)
    // the third edge is no longer than the other two together
    if (!(l > THIN * 4 * Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz)))
      continue
    out[4 * t] = x / l
    out[4 * t + 1] = y / l
    out[4 * t + 2] = z / l
    out[4 * t + 3] = (x * c[o]! + y * c[o + 1]! + z * c[o + 2]!) / l
  }
  return out
}

/** The distance of p to the plane of triangle `t`, positive in front (0: no plane to trust). */
function signedPlaneDistance(p: Float64Array, t: number, x: number, y: number, z: number): number {
  const o = 4 * t
  return p[o]! * x + p[o + 1]! * y + p[o + 2]! * z - p[o + 3]!
}

/** No point of triangle `t` is nearer to p than this, but for `PLANE_SLACK`. */
const planeDistance = (p: Float64Array, t: number, x: number, y: number, z: number): number =>
  Math.abs(signedPlaneDistance(p, t, x, y, z))

function boxDistance2(b: Float64Array, node: number, x: number, y: number, z: number): number {
  const o = node * 6
  const dx = x < b[o]! ? b[o]! - x : x > b[o + 3]! ? x - b[o + 3]! : 0
  const dy = y < b[o + 1]! ? b[o + 1]! - y : y > b[o + 4]! ? y - b[o + 4]! : 0
  const dz = z < b[o + 2]! ? b[o + 2]! - z : z > b[o + 5]! ? z - b[o + 5]! : 0
  return dx * dx + dy * dy + dz * dz
}

/** Quickselect: `order[start..end)` partitioned so `order[nth]` has the nth smallest key. */
function selectNth(
  order: Int32Array,
  start: number,
  end: number,
  nth: number,
  key: (t: number) => number,
): void {
  let lo = start
  let hi = end - 1
  while (hi > lo) {
    const pivot = key(order[(lo + hi) >> 1]!)
    let i = lo
    let j = hi
    while (i <= j) {
      while (key(order[i]!) < pivot) i++
      while (key(order[j]!) > pivot) j--
      if (i <= j) {
        const t = order[i]!
        order[i] = order[j]!
        order[j] = t
        i++
        j--
      }
    }
    if (nth <= j) hi = j
    else if (nth >= i) lo = i
    else return
  }
}

/**
 * The point of triangle `t` nearest to p (Ericson, Real-Time Collision Detection § 5.1.5), into
 * `out`; returns where it lies: 0 inside the face, 1–3 at corner a, b, c, 4–6 on edge ab, ac, bc.
 */
export function closestOnTriangle(
  c: Float64Array,
  t: number,
  px: number,
  py: number,
  pz: number,
  out: Float64Array,
): number {
  const o = 9 * t
  const ax = c[o]!,
    ay = c[o + 1]!,
    az = c[o + 2]!
  const abx = c[o + 3]! - ax,
    aby = c[o + 4]! - ay,
    abz = c[o + 5]! - az
  const acx = c[o + 6]! - ax,
    acy = c[o + 7]! - ay,
    acz = c[o + 8]! - az
  const apx = px - ax,
    apy = py - ay,
    apz = pz - az
  const d1 = abx * apx + aby * apy + abz * apz
  const d2 = acx * apx + acy * apy + acz * apz
  if (d1 <= 0 && d2 <= 0) return put(out, ax, ay, az, 1)
  const bpx = px - (ax + abx),
    bpy = py - (ay + aby),
    bpz = pz - (az + abz)
  const d3 = abx * bpx + aby * bpy + abz * bpz
  const d4 = acx * bpx + acy * bpy + acz * bpz
  if (d3 >= 0 && d4 <= d3) return put(out, ax + abx, ay + aby, az + abz, 2)
  const vc = d1 * d4 - d3 * d2
  // d1 = d3 when a = b (a boolean leaves such triangles): the edge ac has the answer, not 0 / 0
  if (vc <= 0 && d1 >= 0 && d3 <= 0 && d1 > d3) {
    const v = d1 / (d1 - d3)
    return put(out, ax + v * abx, ay + v * aby, az + v * abz, 4)
  }
  const cpx = px - (ax + acx),
    cpy = py - (ay + acy),
    cpz = pz - (az + acz)
  const d5 = abx * cpx + aby * cpy + abz * cpz
  const d6 = acx * cpx + acy * cpy + acz * cpz
  if (d6 >= 0 && d5 <= d6) return put(out, ax + acx, ay + acy, az + acz, 3)
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6)
    return put(out, ax + w * acx, ay + w * acy, az + w * acz, 5)
  }
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6))
    const bx = ax + abx,
      by = ay + aby,
      bz = az + abz
    return put(out, bx + w * (acx - abx), by + w * (acy - aby), bz + w * (acz - abz), 6)
  }
  const denom = 1 / (va + vb + vc)
  const v = vb * denom
  const w = vc * denom
  return put(out, ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w, 0)
}

function put(out: Float64Array, x: number, y: number, z: number, region: number): number {
  out[0] = x
  out[1] = y
  out[2] = z
  return region
}
