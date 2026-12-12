// QoL DF367: a new pocket, drilling or profile starts from the last one of its kind in the part:
// its size, depth, corner radius, side and slot as entered, placed beside it (core
// `besideOffset`, as Duplicate); none yet (or a named shape, an outside profile, another face):
// the usual add defaults (DF309/DF350 stay). QoL Q7 (2026-12-12): a hole likewise starts from the
// last hole on that face (type, fastener, purpose, fit, depth and sizes as entered), beside it.
// Pure. Doc: docs/modes/design.md#add-from-the-last-values-df367
import { besideOffset } from '../../../../core/design/beside'
import { translatedQuantityDto } from '../../../../core/design/clones/clones'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { OperationKind } from '../../../../core/design/part.dto'
import type { OperationDTO } from '../../../../core/design/part.dto'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type { DesignPart } from './model'

const src = (q: QuantityDTO) => q.source

/** `center` moved by `d` (mm), as sources; undefined when a coordinate cannot move. */
function moved(center: readonly [QuantityDTO, QuantityDTO], d: readonly [number, number]) {
  const u = translatedQuantityDto(center[0], d[0])
  const v = translatedQuantityDto(center[1], d[1])
  return u.isOk() && v.isOk() ? [u.unwrap().source, v.unwrap().source] : undefined
}

/**
 * The add args for a new `kind` seeded from the part's last top-level operation of that kind on
 * face `on` (the add target; undefined: the top or a floor), or undefined (use the defaults).
 */
export function seededAddArgs(
  part: Pick<DesignPart, 'dto' | 'loaded' | 'units'>,
  kind: OperationKind,
  on: string | undefined,
): Record<string, unknown> | undefined {
  if (kind !== 'pocket' && kind !== 'drilling' && kind !== 'profile') return undefined
  const sameFace = (o: OperationDTO) =>
    on === undefined ? o.on === 'stock.top' || (o.on?.endsWith('.floor') ?? false) : o.on === on
  const prev = part.dto.operations.findLast(
    (o) => o.kind === kind && o.featureId === undefined && sameFace(o),
  )
  if (prev === undefined || part.loaded === undefined) return undefined
  const { part: model, stock } = part.loaded
  const d = besideOffset(model, stock, [prev.id], part.units)
  const onArg = { on: prev.on }
  if (prev.kind === 'drilling') {
    const center = moved(prev.center, d)
    if (center === undefined) return undefined
    return {
      ...onArg,
      center,
      diameter: src(prev.diameter),
      bottom: prev.bottom,
      ...(prev.depth === undefined ? {} : { depth: src(prev.depth) }),
      ...(prev.pointAngle === undefined ? {} : { pointAngle: src(prev.pointAngle) }),
    }
  }
  if (prev.kind !== 'pocket' && prev.kind !== 'profile') return undefined
  const s = prev.shape
  if (s.kind === 'named') return undefined
  const center = moved(s.center, d)
  if (center === undefined) return undefined
  const shape =
    s.kind === 'rectangle'
      ? {
          kind: 'rectangle',
          center,
          length: src(s.length),
          width: src(s.width),
          cornerRadius: src(s.cornerRadius),
          ...(s.rotation === undefined ? {} : { rotation: src(s.rotation) }),
        }
      : { kind: 'circle', center, diameter: src(s.diameter) }
  const anchor = s.anchor === undefined ? {} : { anchor: s.anchor }
  if (prev.kind === 'pocket')
    return {
      ...onArg,
      shape,
      ...anchor,
      depth: src(prev.depth),
      floorRadius: src(prev.floorRadius),
      ...(prev.through === true ? { through: true } : {}),
    }
  // an outside profile is the part's cut-out: a second one starts from the defaults
  if (prev.side === 'outside') return undefined
  return {
    ...onArg,
    shape,
    ...anchor,
    side: prev.side,
    slotWidth: src(prev.slotWidth),
    ...(prev.depth === undefined ? {} : { depth: src(prev.depth) }),
  }
}

/** The hole record's fields that are not its parameters (identity, face, position). */
const HOLE_OWN = new Set(['id', 'kind', 'name', 'on', 'center'])

/**
 * QoL Q7: the `design.hole.add` args for a new hole seeded from the part's last hole on face `on`
 * (undefined: the top or a floor): every parameter as entered (quantities by their source; no
 * fastener = `null`, no chamfer = `null`, since the add's defaults would bring one), placed beside
 * it as Duplicate places a copy; undefined without one (the add's defaults).
 */
export function seededHoleArgs(
  part: Pick<DesignPart, 'dto' | 'loaded' | 'units'>,
  on: string | undefined,
): Record<string, unknown> | undefined {
  const sameFace = (f: FeatureDTO) =>
    on === undefined ? f.on === 'stock.top' || f.on.endsWith('.floor') : f.on === on
  const prev = (part.dto.features ?? []).findLast((f) => f.kind === 'hole' && sameFace(f))
  if (prev === undefined || part.loaded === undefined) return undefined
  const { part: model, stock } = part.loaded
  const owned = model.operations.filter(
    (o) => o.owner.isSome() && o.owner.unwrap().featureId === prev.id,
  )
  const d = besideOffset(
    model,
    stock,
    owned.map((o) => o.id),
    part.units,
  )
  const center = moved(prev['center'] as [QuantityDTO, QuantityDTO], d)
  if (center === undefined) return undefined
  const args: Record<string, unknown> = { on: prev.on, center, fastener: null, chamfer: null }
  for (const [key, value] of Object.entries(prev)) {
    if (HOLE_OWN.has(key)) continue
    if (key === 'chamfer') {
      const c = value as { width: QuantityDTO; angle: QuantityDTO }
      args[key] = { width: src(c.width), angle: src(c.angle) }
    } else
      args[key] =
        value !== null && typeof value === 'object' && 'source' in value
          ? src(value as QuantityDTO)
          : value
  }
  return args
}
