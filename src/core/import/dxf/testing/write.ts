/**
 * A tiny ASCII DXF writer for our own test fixtures (IM0, docs/modes/import.md#testing): R12
 * (`AC1009`, `POLYLINE`/`VERTEX`) and R2000 (`AC1015`, `LWPOLYLINE`) files with layers, the
 * entities the importer reads and a few it skips. Test-only; the committed fixtures in
 * `../__fixtures__/` are its output (`fixtures.test.ts` keeps them in step).
 */

export type Xy = readonly [number, number]

/** One entity as group-code pairs after `0 <TYPE>` (the layer is added by the writer). */
export interface RawEntity {
  readonly type: string
  readonly layer: string
  readonly pairs: readonly (readonly [number, string | number])[]
  /** `POLYLINE` only: its vertices (each with an optional bulge). */
  readonly vertices?: readonly { readonly at: Xy; readonly bulge?: number }[]
}

export interface DxfFile {
  readonly version: 'R12' | 'R2000'
  /** Header variables, e.g. `$INSUNITS: [[70, 4]]`. */
  readonly header?: Readonly<Record<string, readonly (readonly [number, string | number])[]>>
  readonly layers: readonly { readonly name: string; readonly color: number; off?: boolean }[]
  readonly blocks?: readonly {
    readonly name: string
    readonly base: Xy
    readonly entities: readonly RawEntity[]
  }[]
  readonly entities: readonly RawEntity[]
}

/** Coordinates as CAD exports write them: 4 decimals (the example job's precision). */
export const f4 = (v: number): string => (Math.abs(v) < 5e-5 ? 0 : v).toFixed(4)

const val = (v: string | number): string => (typeof v === 'number' ? f4(v) : v)

export function writeDxf(file: DxfFile): string {
  const out: string[] = []
  const p = (code: number, v: string | number) => out.push(String(code), val(v))
  const ints = new Set([62, 66, 70, 71, 72, 73, 74, 90])
  const pair = (code: number, v: string | number) =>
    ints.has(code) && typeof v === 'number' ? p(code, String(Math.round(v))) : p(code, v)
  p(0, 'SECTION')
  p(2, 'HEADER')
  p(9, '$ACADVER')
  p(1, file.version === 'R12' ? 'AC1009' : 'AC1015')
  for (const [name, pairs] of Object.entries(file.header ?? {})) {
    p(9, name)
    for (const [c, v] of pairs) pair(c, v)
  }
  p(0, 'ENDSEC')
  p(0, 'SECTION')
  p(2, 'TABLES')
  p(0, 'TABLE')
  p(2, 'LAYER')
  p(70, String(file.layers.length))
  for (const l of file.layers) {
    p(0, 'LAYER')
    p(2, l.name)
    p(70, '0')
    p(62, String(l.off ? -l.color : l.color))
    p(6, 'CONTINUOUS')
  }
  p(0, 'ENDTAB')
  p(0, 'ENDSEC')
  const entity = (e: RawEntity) => {
    p(0, e.type)
    p(8, e.layer)
    for (const [c, v] of e.pairs) pair(c, v)
    if (e.vertices) {
      for (const v of e.vertices) {
        p(0, 'VERTEX')
        p(8, e.layer)
        p(10, v.at[0])
        p(20, v.at[1])
        p(30, '0.0')
        if (v.bulge !== undefined && v.bulge !== 0) p(42, v.bulge)
      }
      p(0, 'SEQEND')
      p(8, e.layer)
    }
  }
  if (file.blocks && file.blocks.length > 0) {
    p(0, 'SECTION')
    p(2, 'BLOCKS')
    for (const b of file.blocks) {
      p(0, 'BLOCK')
      p(8, '0')
      p(2, b.name)
      p(70, '0')
      p(10, b.base[0])
      p(20, b.base[1])
      p(30, '0.0')
      b.entities.forEach(entity)
      p(0, 'ENDBLK')
      p(8, '0')
    }
    p(0, 'ENDSEC')
  }
  p(0, 'SECTION')
  p(2, 'ENTITIES')
  file.entities.forEach(entity)
  p(0, 'ENDSEC')
  p(0, 'EOF')
  return out.join('\n') + '\n'
}

// ── entities ────────────────────────────────────────────────────────────────────────────────

export const lineE = (layer: string, a: Xy, b: Xy): RawEntity => ({
  type: 'LINE',
  layer,
  pairs: [
    [10, a[0]],
    [20, a[1]],
    [30, '0.0'],
    [11, b[0]],
    [21, b[1]],
    [31, '0.0'],
  ],
})

export const circleE = (layer: string, c: Xy, r: number, mirrored = false): RawEntity => ({
  type: 'CIRCLE',
  layer,
  pairs: [[10, c[0]], [20, c[1]], [30, '0.0'], [40, r], ...extrusion(mirrored)],
})

/** An arc counter-clockwise from `start` to `end` degrees (in its OCS). */
export const arcE = (
  layer: string,
  c: Xy,
  r: number,
  start: number,
  end: number,
  mirrored = false,
): RawEntity => ({
  type: 'ARC',
  layer,
  pairs: [
    [10, c[0]],
    [20, c[1]],
    [30, '0.0'],
    [40, r],
    [50, start],
    [51, end],
    ...extrusion(mirrored),
  ],
})

const extrusion = (mirrored: boolean): [number, string | number][] =>
  mirrored
    ? [
        [210, '0.0'],
        [220, '0.0'],
        [230, '-1.0'],
      ]
    : []

/** R12 2D polyline (`66 1`, closed by flag 70 bit 1 without repeating the first vertex). */
export const polylineE = (
  layer: string,
  pts: readonly Xy[],
  closed: boolean,
  bulges: readonly number[] = [],
): RawEntity => ({
  type: 'POLYLINE',
  layer,
  pairs: [
    [66, 1],
    [10, '0.0'],
    [20, '0.0'],
    [30, '0.0'],
    [70, closed ? 1 : 0],
  ],
  vertices: pts.map((at, i) => ({ at, ...(bulges[i] ? { bulge: bulges[i] } : {}) })),
})

/** R2000 lightweight polyline with per-vertex bulges. */
export const lwpolylineE = (
  layer: string,
  pts: readonly Xy[],
  closed: boolean,
  bulges: readonly number[] = [],
): RawEntity => ({
  type: 'LWPOLYLINE',
  layer,
  pairs: [
    [90, pts.length],
    [70, closed ? 1 : 0],
    ...pts.flatMap((q, i): [number, number][] => [
      [10, q[0]],
      [20, q[1]],
      ...(bulges[i] ? ([[42, bulges[i]!]] as [number, number][]) : []),
    ]),
  ],
})

export const textE = (layer: string, at: Xy, text: string): RawEntity => ({
  type: 'TEXT',
  layer,
  pairs: [
    [10, at[0]],
    [20, at[1]],
    [30, '0.0'],
    [40, 3],
    [1, text],
  ],
})

export const ellipseE = (
  layer: string,
  c: Xy,
  major: Xy,
  ratio: number,
  t0: number,
  t1: number,
): RawEntity => ({
  type: 'ELLIPSE',
  layer,
  pairs: [
    [10, c[0]],
    [20, c[1]],
    [30, '0.0'],
    [11, major[0]],
    [21, major[1]],
    [31, '0.0'],
    [40, ratio],
    [41, t0],
    [42, t1],
  ],
})

/** A non-rational B-spline with a clamped uniform knot vector. */
export const splineE = (layer: string, degree: number, ctrl: readonly Xy[]): RawEntity => {
  const n = ctrl.length
  const inner = n - degree - 1
  const knots = [
    ...Array<number>(degree + 1).fill(0),
    ...Array.from({ length: inner }, (_, k) => (k + 1) / (inner + 1)),
    ...Array<number>(degree + 1).fill(1),
  ]
  return {
    type: 'SPLINE',
    layer,
    pairs: [
      [70, 8],
      [71, degree],
      [72, knots.length],
      [73, n],
      [74, 0],
      ...knots.map((k): [number, number] => [40, k]),
      ...ctrl.flatMap((q): [number, string | number][] => [
        [10, q[0]],
        [20, q[1]],
        [30, '0.0'],
      ]),
    ],
  }
}

export const insertE = (
  layer: string,
  block: string,
  at: Xy,
  scale: Xy = [1, 1],
  rotation = 0,
): RawEntity => ({
  type: 'INSERT',
  layer,
  pairs: [
    [2, block],
    [10, at[0]],
    [20, at[1]],
    [30, '0.0'],
    ...(scale[0] !== 1 ? ([[41, scale[0]]] as [number, number][]) : []),
    ...(scale[1] !== 1 ? ([[42, scale[1]]] as [number, number][]) : []),
    ...(rotation !== 0 ? ([[50, rotation]] as [number, number][]) : []),
  ],
})

// ── faceted curves (as CAD exports write them) ─────────────────────────────────────────────

/**
 * A rounded rectangle centred at `c` as a closed polyline: straight sides as one segment each,
 * every corner arc as `perCorner` chords (vertices on the true arc), counter-clockwise from the
 * middle of the bottom side.
 */
export function roundedRect(
  c: Xy,
  w: number,
  h: number,
  r: number,
  perCorner: number,
  corners: readonly boolean[] = [true, true, true, true],
): Xy[] {
  const hw = w / 2
  const hh = h / 2
  const out: Xy[] = [[c[0], c[1] - hh]]
  // corners: bottom-right, top-right, top-left, bottom-left
  const centres: Xy[] = [
    [c[0] + hw - r, c[1] - hh + r],
    [c[0] + hw - r, c[1] + hh - r],
    [c[0] - hw + r, c[1] + hh - r],
    [c[0] - hw + r, c[1] - hh + r],
  ]
  const sharp: Xy[] = [
    [c[0] + hw, c[1] - hh],
    [c[0] + hw, c[1] + hh],
    [c[0] - hw, c[1] + hh],
    [c[0] - hw, c[1] - hh],
  ]
  for (let k = 0; k < 4; k++) {
    if (!corners[k]) {
      out.push(sharp[k]!)
      continue
    }
    const a0 = -Math.PI / 2 + (k * Math.PI) / 2
    for (let i = 0; i <= perCorner; i++) {
      const a = a0 + ((Math.PI / 2) * i) / perCorner
      out.push([centres[k]![0] + r * Math.cos(a), centres[k]![1] + r * Math.sin(a)])
    }
  }
  return out
}

/** A circle as `n` chords (vertices on the circle), starting at angle 0. */
export const facetedCircle = (c: Xy, r: number, n: number): Xy[] =>
  Array.from({ length: n }, (_, i): Xy => {
    const a = (2 * Math.PI * i) / n
    return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]
  })
