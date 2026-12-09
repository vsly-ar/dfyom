/**
 * Fold (hardening DF274) for patterns and engraved patterns: the planes a feature folds over,
 * checked against the part (the `on` stock face, the plane hinged on its edge, faced first) and
 * developed into the `on` face frame (geometry/fold.ts), and the fold records of its portions.
 * Doc: docs/modes/patterns.md#model-fold, docs/modes/engraved-patterns.md#fold
 */
import type { Issue } from '../../shared/errors/app-error'
import { fail, Ok, type AppResult } from '../../shared/result'
import { stockFaceDirection } from '../geometry/face'
import { develop, type Development } from '../geometry/fold'
import type { Stock } from '../library/stock'
import type { ExpansionContext } from './feature'
import type { Operation } from './operation'
import { planeGeometry, type UserPlane } from './plane'
import type { FoldRecord } from './shape.dto'

/** A plane a feature folds over, developed into its `on` face frame. */
export interface FoldPlane {
  readonly planeId: string
  readonly development: Development
}

const refuse = (rule: string, message: string, params?: Record<string, unknown>) => {
  const issue: Issue = { path: ['fold'], rule, message, ...(params ? { params } : {}) }
  return fail('model.invariant', `fold: ${message}`, { issues: [issue], where: 'fold' })
}

const stockSize = (stock: Stock) => ({
  length: stock.length.canonical,
  width: stock.width.canonical,
  thickness: stock.thickness.canonical,
})

/** Whether a whole-plane facing on `planeId` comes before (the plane is the surface). */
export const planeFaced = (planeId: string, before: readonly Operation[]): boolean =>
  before.some((o) => o.kind === 'facing' && o.on === planeId && o.region === undefined)

/**
 * The fold planes of a feature on `on`, developed; refused (`model.invariant` at `fold`) when
 * `on` is not a stock face (`foldOn`), a plane does not exist (`unknownPlane`), is not hinged on
 * an edge of `on` beyond it (`foldHinge`) or is not faced before the feature (`foldUnfaced`).
 */
export function foldPlanes(
  on: string,
  planes: readonly string[],
  ctx: Pick<ExpansionContext, 'before' | 'planes' | 'stock'>,
): AppResult<FoldPlane[]> {
  if (planes.length === 0) return Ok([])
  const direction = stockFaceDirection(on)
  if (direction === undefined)
    return refuse('foldOn', 'a fold needs the pattern on a stock face (not a floor or a plane)')
  const out: FoldPlane[] = []
  for (const planeId of planes) {
    const plane = ctx.planes?.find((p) => p.id === planeId)
    if (plane === undefined)
      return refuse('unknownPlane', `no plane ${planeId}; design_plane_set adds one`, {
        plane: planeId,
      })
    const d = develop(direction, planeGeometry(plane), stockSize(ctx.stock))
    if (d === 'foldHinge')
      return refuse('foldHinge', `${planeId} is not hinged on an edge of ${on}`, {
        plane: planeId,
      })
    if (!planeFaced(planeId, ctx.before))
      return refuse(
        'foldUnfaced',
        `face ${planeId} first (a facing on the whole plane before this feature)`,
        { plane: planeId },
      )
    out.push({ planeId, development: d })
  }
  return Ok(out)
}

/** The fold record of the `on` face's portion (developed = its own frame). */
export const homeFold = (d: Development): FoldRecord => ({
  area: { min: [...d.area.min], max: [...d.area.max] },
  home: { min: [...d.home.min], max: [...d.home.max] },
  portion: { min: [...d.home.min], max: [...d.home.max] },
})

/** The fold record of a plane's portion: the developed plane, mapped back into its frame. */
export const planeFold = (d: Development): FoldRecord => ({
  area: { min: [...d.area.min], max: [...d.area.max] },
  home: { min: [...d.home.min], max: [...d.home.max] },
  portion: { min: [...d.flap.min], max: [...d.flap.max] },
  back: { rotation: d.back.rotation, offset: [...d.back.offset] },
})

/** The owned role of a plane's portion: `plane1Pocket`, `plane1Line`. */
export const foldRole = (planeId: string, what: 'Pocket' | 'Line'): string => `${planeId}${what}`

/**
 * DF352: the words a fold portion's operation adds to its feature's name, with the plane's own
 * name ("Pattern 1 · Front bevel pocket"); none when the plane is not at hand (`roleName` then
 * says "Plane 1 pocket").
 */
export function foldWords(
  planeId: string,
  what: 'pocket' | 'line',
  ctx: Pick<ExpansionContext, 'planes'>,
): { words: string } | Record<string, never> {
  const name = ctx.planes?.find((p) => p.id === planeId)?.name
  return name === undefined ? {} : { words: `${name} ${what}` }
}

/** The plane of a fold role (`plane1Pocket` → `plane1`), else undefined. */
export function foldRolePlane(role: string): string | undefined {
  const m = /^(plane[1-9]\d*)(Pocket|Line)$/.exec(role)
  return m?.[1]
}

/** The planes that fold over `on` (hinged on one of its edges, beyond it): the inspector's list. */
export function foldablePlanes(
  on: string,
  planes: readonly UserPlane[] | undefined,
  stock: Stock,
): UserPlane[] {
  const direction = stockFaceDirection(on)
  if (direction === undefined) return []
  return (planes ?? []).filter(
    (p) => develop(direction, planeGeometry(p), stockSize(stock)) !== 'foldHinge',
  )
}
