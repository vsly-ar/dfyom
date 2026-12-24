/** The convex hull of points in the plane. Pure and headless. */

type XY = readonly [number, number]

const cross = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

/** The convex hull (Andrew's monotone chain), counter-clockwise, without collinear vertices. */
export function convexHull(points: readonly XY[]): XY[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const uniq = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1]![0] || p[1] !== pts[i - 1]![1])
  if (uniq.length < 3) return uniq
  const half = (list: readonly XY[]): XY[] => {
    const h: XY[] = []
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2]!, h[h.length - 1]!, p) <= 1e-12) h.pop()
      h.push(p)
    }
    h.pop()
    return h
  }
  const hull = [...half(uniq), ...half([...uniq].reverse())]
  return hull.length === 0 ? [uniq[0]!] : hull
}
