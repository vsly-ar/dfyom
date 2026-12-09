// QoL DF367: a new pocket, drilling or profile starts from the last one of its kind in the part:
// its size, depth, corner radius, side and slot as entered, placed beside it (core
// `besideOffset`, as Duplicate); none yet (or a named shape, an outside profile, another face):
// the usual add defaults (DF309/DF350 stay). Pure. Doc: docs/modes/design.md#add-from-the-last-values-df367
import { besideOffset } from '../../../../core/design/beside'
import { translatedQuantityDto } from '../../../../core/design/clones/clones'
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
