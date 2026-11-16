// Pure 2D helpers (no environment imports). Units: mm, float64.

export type V2 = [number, number];

/** A closed CCW polygon whose edges remember which analytic segment they came from. */
export interface Contour {
  pts: V2[];
  /** seg[j] = analytic segment index of edge pts[j] -> pts[j+1]. */
  seg: number[];
}

/** Number of chords for an arc so that the chord sagitta stays <= tol. */
export function arcSegments(radius: number, sweepRad: number, tol: number): number {
  if (tol >= radius) return Math.max(1, Math.ceil(sweepRad / (Math.PI / 2)));
  const maxStep = 2 * Math.acos(1 - tol / radius);
  return Math.max(1, Math.ceil(sweepRad / maxStep));
}

/** Full-circle segment count, rounded up to a multiple of 4 (keeps axis-aligned extremes). */
export function circleSegments(radius: number, tol: number): number {
  const n = arcSegments(radius, 2 * Math.PI, tol);
  return Math.max(8, Math.ceil(n / 4) * 4);
}

/**
 * Rounded rectangle centred at (cx, cy), CCW. Segment ids:
 * 0 bottom wall, 1 BR corner, 2 right wall, 3 TR corner, 4 top wall, 5 TL corner, 6 left wall, 7 BL corner.
 * Arc vertices lie ON the arc (inscribed polygon => removal never exceeds the analytic boundary).
 */
export function roundedRect(cx: number, cy: number, w: number, h: number, r: number, tol: number): Contour {
  const n = arcSegments(r, Math.PI / 2, tol);
  const hx = w / 2 - r;
  const hy = h / 2 - r;
  const corners: { c: V2; a0: number }[] = [
    { c: [cx + hx, cy - hy], a0: -Math.PI / 2 },
    { c: [cx + hx, cy + hy], a0: 0 },
    { c: [cx - hx, cy + hy], a0: Math.PI / 2 },
    { c: [cx - hx, cy - hy], a0: Math.PI },
  ];
  const wallStarts: V2[] = [
    [cx - hx, cy - h / 2],
    [cx + w / 2, cy - hy],
    [cx + hx, cy + h / 2],
    [cx - w / 2, cy + hy],
  ];
  const pts: V2[] = [];
  const seg: number[] = [];
  for (let i = 0; i < 4; i++) {
    pts.push(wallStarts[i]!);
    seg.push(2 * i);
    const { c, a0 } = corners[i]!;
    for (let k = 0; k < n; k++) {
      const a = a0 + (k * (Math.PI / 2)) / n;
      pts.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
      seg.push(2 * i + 1);
    }
  }
  return { pts, seg };
}

/** Exact polygon offset with miter joins (outward for CCW, d > 0). Keeps vertex correspondence. */
export function miterOffset(pts: V2[], d: number): V2[] {
  const n = pts.length;
  const out: V2[] = new Array(n);
  for (let j = 0; j < n; j++) {
    const p = pts[(j - 1 + n) % n]!;
    const c = pts[j]!;
    const q = pts[(j + 1) % n]!;
    let e1x = c[0] - p[0], e1y = c[1] - p[1];
    let l = Math.hypot(e1x, e1y); e1x /= l; e1y /= l;
    let e2x = q[0] - c[0], e2y = q[1] - c[1];
    l = Math.hypot(e2x, e2y); e2x /= l; e2y /= l;
    const n1x = e1y, n1y = -e1x;
    const n2x = e2y, n2y = -e2x;
    let bx = n1x + n2x, by = n1y + n2y;
    l = Math.hypot(bx, by); bx /= l; by /= l;
    const s = d / (bx * n1x + by * n1y);
    out[j] = [c[0] + bx * s, c[1] + by * s];
  }
  return out;
}

export function polygonArea(pts: V2[]): number {
  let a = 0;
  for (let j = 0, n = pts.length; j < n; j++) {
    const p = pts[j]!, q = pts[(j + 1) % n]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}
