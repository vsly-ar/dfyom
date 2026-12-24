// Row icons of operations and features, shared by the design navigator and the plan list (one
// icon per meaning, DF44): an operation's kind icon, except a hole's owned operations, which take
// the hole type icon of their role (drill: simple hole, counterbore, countersink), and a Clones
// instance, which takes its source operation's icon. A facing's icon turns to the stock face it
// cuts (DF99): bottom upside down, the right and left sides a quarter turn; top, front and back
// as drawn. DF240 CU1: a Clones row shows its source's icon (`clonesSourceIcon`) with a badge.
// Doc: docs/conventions/ui.md#icons-v04, #feature-rows-and-add
import { sourceItems, type ClonesSource } from '../../../../core/design/clones/clones'
import { stepOf } from '../../../../core/design/feature'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { OperationDTO, PartDTO } from '../../../../core/design/part.dto'
import type { IconName, IconRotation } from '../../ui'

const ICON: Record<OperationDTO['kind'], IconName> = {
  facing: 'facing',
  pocket: 'pocket',
  drilling: 'drilling',
  profile: 'profile',
  chamfer: 'chamfer',
  line: 'groove',
  // DF234 LZ7: the laser's line (an outline) or fill
  mark: 'pass-laserLine',
  // DF1359: perlage; a brushed one below
  surfaceFinish: 'pass-perlee',
}

/** A profile cut on its line is a groove (B22-5: the bent slot); EB7: a fillet's round. */
export function operationIcon(
  op: Pick<OperationDTO, 'kind'> & {
    side?: unknown
    radius?: unknown
    fill?: unknown
    finish?: unknown
  },
): IconName {
  if (op.kind === 'chamfer' && op.radius !== undefined) return 'edge-fillet'
  if (op.kind === 'mark' && op.fill === true) return 'pass-laserFill'
  if (
    op.kind === 'surfaceFinish' &&
    (op.finish as { kind?: string } | undefined)?.kind === 'brushed'
  )
    return 'pass-brush'
  return op.kind === 'profile' && op.side === 'on' ? 'groove' : ICON[op.kind]
}

/**
 * DF99: how far a facing's icon turns (clockwise) to show the face it cuts. The icon is a front
 * view with the passes on top, so the bottom turns it over and the right (`stock.side[1]`, +X) and
 * left (`stock.side[3]`, −X) sides a quarter turn; the front and back, seen face-on in a front
 * view, keep it as drawn, like the top.
 */
export function facingIconRotation(on: string | undefined): IconRotation {
  return on === 'stock.bottom'
    ? 180
    : on === 'stock.side[1]'
      ? 90
      : on === 'stock.side[3]'
        ? 270
        : 0
}

/** A feature's icon (L1, ui.md § Icons (v0.4)): the hole type, Clones, a pattern, an engraving, a text or a layer joint. */
export function featureIcon(feature: Pick<FeatureDTO, 'kind'> & Record<string, unknown>): IconName {
  if (feature.kind === 'clones') return 'clones'
  if (feature.kind === 'pattern') return 'pattern'
  if (feature.kind === 'engraving') return 'engraving'
  if (feature.kind === 'text') return 'text'
  if (feature.kind === 'joint') return 'layer-joint'
  if (feature.kind === 'edgeBreak') return feature['form'] === 'fillet' ? 'edge-fillet' : 'chamfer'
  if (feature.kind !== 'hole') return 'design'
  return feature['type'] === 'counterbore'
    ? 'hole-counterbore'
    : feature['type'] === 'countersink'
      ? 'hole-countersink'
      : feature['type'] === 'recessedCountersink'
        ? 'hole-recessed-countersink'
        : feature['type'] === 'hexRecess'
          ? 'hole-hex-recess'
          : 'hole-simple'
}

const HOLE_ROLE_ICON: Record<string, IconName> = {
  drill: 'hole-simple',
  counterbore: 'hole-counterbore',
  countersink: 'hole-countersink',
  hex: 'hole-hex-recess',
  hex_roughing: 'hole-hex-recess',
}

/**
 * The icon of a part's operation in a list (DF44): a hole's owned operation shows the hole type
 * of its role, so a countersink never reads as a facing or a counterbore as a pocket; a Clones
 * instance shows its source operation's; any other operation its kind's.
 */
export function partOperationIcon(
  part: Pick<PartDTO, 'operations' | 'features'>,
  op: OperationDTO,
): IconName {
  return partOperationIconProps(part, op).name
}

/** The icon of a part's operation in a list with its turn (`<Icon {...props} />`, DF99). */
export function partOperationIconProps(
  part: Pick<PartDTO, 'operations' | 'features'>,
  op: OperationDTO,
): { name: IconName; rotate: IconRotation } {
  const source = iconSource(part, op)
  const hole = part.features?.find((f) => f.id === source.featureId)
  if (hole?.kind === 'hole' && source.featureRole !== undefined) {
    const icon = HOLE_ROLE_ICON[source.featureRole]
    if (icon !== undefined) return { name: icon, rotate: 0 }
  }
  return {
    name: operationIcon(source),
    rotate: source.kind === 'facing' ? facingIconRotation(source.on) : 0,
  }
}

/** The operation whose icon a row shows: a Clones instance's source step, else the operation. */
function iconSource(
  part: Pick<PartDTO, 'operations' | 'features'>,
  op: OperationDTO,
): OperationDTO {
  let source = op
  const owner = part.features?.find((f) => f.id === op.featureId)
  if (owner?.kind === 'clones' && op.featureRole !== undefined) {
    const step = stepOf(op.featureRole)
    source = part.operations.find((o) => o.id === step) ?? op
  }
  return source
}

/**
 * DF240 CU1/CU2 (docs/modes/features.md#clones-ux-hardening-df240): a Clones feature's top-level
 * source items in design order (a member Clones once), with their names.
 */
export function clonesItems(
  part: Pick<PartDTO, 'operations' | 'features'>,
  clones: FeatureDTO,
): { readonly id: string; readonly name: string; readonly feature: boolean }[] {
  const features = (part.features ?? []).map((feature) => ({ feature }))
  return sourceItems(clones['source'] as ClonesSource, features, part.operations)
}

/**
 * DF240 CU1: the icon a Clones row draws under its badge: its first source item's (an
 * operation's as its own row shows it, a feature's; a member Clones' own source icon); the Clones
 * icon when the source is unknown.
 */
export function clonesSourceIcon(
  part: Pick<PartDTO, 'operations' | 'features'>,
  clones: FeatureDTO,
  depth = 0,
): { name: IconName; rotate: IconRotation } {
  const first = clonesItems(part, clones)[0]
  if (first !== undefined && first.feature) {
    const f = part.features?.find((x) => x.id === first.id)
    if (f?.kind === 'clones' && depth < 3) return clonesSourceIcon(part, f, depth + 1)
    if (f !== undefined && f.kind !== 'clones') return { name: featureIcon(f), rotate: 0 }
  } else if (first !== undefined) {
    const op = part.operations.find((o) => o.id === first.id)
    if (op !== undefined) return partOperationIconProps(part, op)
  }
  return { name: 'clones', rotate: 0 }
}
