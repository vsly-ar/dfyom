/**
 * 2D affine transforms shared by the drawing importers (SVG `transform`, DXF block inserts and
 * OCS). Matrices are SVG's `[a, b, c, d, e, f]`: `x' = a·x + c·y + e`, `y' = b·x + d·y + f`.
 * Doc: docs/architecture/shapes.md#svg-import, docs/modes/import.md#dxf-import
 */
export type Affine = readonly [number, number, number, number, number, number]

import type { Pt } from '../../geometry/2d/curves'

export type { Pt }

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0]

/** `m ∘ n`: apply `n` first, then `m`. */
export function compose(m: Affine, n: Affine): Affine {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ]
}

export const apply = (m: Affine, p: Pt): Pt => ({
  x: m[0] * p.x + m[2] * p.y + m[4],
  y: m[1] * p.x + m[3] * p.y + m[5],
})

/** The linear part only (for direction vectors). */
export const applyLinear = (m: Affine, v: Pt): Pt => ({
  x: m[0] * v.x + m[2] * v.y,
  y: m[1] * v.x + m[3] * v.y,
})

export const determinant = (m: Affine): number => m[0] * m[3] - m[1] * m[2]
