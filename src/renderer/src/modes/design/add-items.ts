// What Design can add, in one list (hardening DF98): the navigator's Add menu, the empty
// operation list's buttons and the face inspector's buttons all come from `ADD_ITEMS`, so an
// operation or feature cannot be missing from one of them (Pattern was, from the last two).
// A surface leaves an item out only through `ADD_EXCEPTIONS`, with the reason; design add
// commands without an item are in `NOT_ADDED` (parity tests: add-items.test.ts, Design.test.tsx).
// Doc: docs/conventions/ui.md#add-lists-df98
import { defaultOutline } from '../../../../core/design/joint/joint'
import type { OperationKind } from '../../../../core/design/part.dto'
import { designMessages } from '../../messages/design'
import type { IconName } from '../../ui'
import { isPlaneFace, type SelectedFace } from './face-selection'
import type { DesignPart } from './model'
import type { AddOperation } from './useAddOperation'

const m = designMessages
const f = designMessages.features

/** An operation kind Add makes from the stock (not a chamfer: it needs an edge). */
export type AddKind = Exclude<OperationKind, 'chamfer'>
export type AddItemId =
  AddKind | 'chamfer' | 'fillet' | 'hole' | 'pattern' | 'engraving' | 'text' | 'joint' | 'plane'
/** Where Add items are offered. */
export type AddSurface = 'menu' | 'empty' | 'face'

export interface AddItem {
  readonly id: AddItemId
  readonly group: 'operations' | 'features' | 'planes'
  readonly icon: IconName
  /** The design command it sends. */
  readonly command: string
  /** DF234 LZ7: the laser does it (a Laser chip beside the item). */
  readonly laser?: true
}

/** In this order on every surface: operations, then features. */
export const ADD_ITEMS: readonly AddItem[] = [
  { id: 'facing', group: 'operations', icon: 'facing', command: 'design.facing.add' },
  { id: 'pocket', group: 'operations', icon: 'pocket', command: 'design.pocket.add' },
  { id: 'profile', group: 'operations', icon: 'profile', command: 'design.profile.add' },
  { id: 'drilling', group: 'operations', icon: 'drilling', command: 'design.drilling.add' },
  { id: 'line', group: 'operations', icon: 'groove', command: 'design.line.add' },
  // DF234 LZ7: drawn by the laser (docs/modes/design-mark.md#ui); its row and item show a Laser chip
  {
    id: 'mark',
    group: 'operations',
    icon: 'pass-laserLine',
    command: 'design.mark.add',
    laser: true,
  },
  // DF1359: a look on a face that stays (docs/modes/surface-finish.md#ui)
  {
    id: 'surfaceFinish',
    group: 'operations',
    icon: 'pass-perlee',
    command: 'design.surfaceFinish.add',
  },
  { id: 'hole', group: 'features', icon: 'hole-counterbore', command: 'design.hole.add' },
  // EB2 (proposal-edge-finishes.md § Entry points): an edge break, its edges added in its inspector
  { id: 'chamfer', group: 'features', icon: 'chamfer', command: 'design.edgeBreak.add' },
  // EB7: the same edge break as a fillet (form fillet)
  { id: 'fillet', group: 'features', icon: 'edge-fillet', command: 'design.edgeBreak.add' },
  { id: 'pattern', group: 'features', icon: 'pattern', command: 'design.pattern.add' },
  { id: 'engraving', group: 'features', icon: 'engraving', command: 'design.engraving.add' },
  // docs/modes/text.md#ui
  { id: 'text', group: 'features', icon: 'text', command: 'design.text.set' },
  // DF185 (layer-joints.md § UI): one folded tool adds it
  { id: 'joint', group: 'features', icon: 'layer-joint', command: 'design.joint.set' },
  // SM-10e (stock-model.md § UI minimum): a stock face tilted about an edge, one folded tool
  { id: 'plane', group: 'planes', icon: 'plane', command: 'design.plane.set' },
]

/** Items a surface leaves out on purpose, with the reason. */
export const ADD_EXCEPTIONS: Readonly<
  Record<AddSurface, Readonly<Partial<Record<AddItemId, string>>>>
> = {
  menu: {},
  // DF185: a layer joint runs along the cut-out profile, which an empty part does not have
  empty: {
    // EB2: a chamfer breaks edges of earlier operations
    chamfer: 'breaks edges of operations, which an empty part does not have',
    fillet: 'rounds edges of operations, which an empty part does not have',
    joint: 'needs a cut-out profile, which an empty part does not have',
  },
  // DF185: its face follows the outline (ridge) or is the opposite one (groove), not a selection
  face: { joint: "takes the outline's face or the opposite one, not the selected face" },
}

/** `design.<x>.add` commands that are not Add items, and where they are offered instead. */
export const NOT_ADDED: Readonly<Record<string, string>> = {
  'design.part.add': 'the Stock dialog and the part menu (New part…)',
  'design.shape.add': 'the Shapes dialog and the Shape Editor',
  'design.chamfer.add':
    'a single plain chamfer: Chamfer in the row menu of a Clones source; elsewhere the UI adds edge breaks (Add › Chamfer, row menu Chamfer)',
  'design.clones.add': 'repeats a selection: Make Clones ▸ in the row menu',
}

/** The items a surface shows, in `ADD_ITEMS` order. */
export function addItemsFor(surface: AddSurface): readonly AddItem[] {
  return ADD_ITEMS.filter((i) => ADD_EXCEPTIONS[surface][i.id] === undefined)
}

/** The item's label on a surface ("Pocket", "Add pocket", "Add pocket here"). */
export function addItemLabel(id: AddItemId, surface: AddSurface): string {
  if (id === 'hole')
    return surface === 'menu'
      ? f.addHole
      : surface === 'empty'
        ? m.navigator.empty.addHole
        : m.face.addHole
  if (id === 'pattern')
    return surface === 'menu'
      ? f.addPattern
      : surface === 'empty'
        ? m.navigator.empty.addPattern
        : m.face.addPattern
  if (id === 'fillet') return surface === 'face' ? m.face.addFillet : f.fillet
  if (id === 'joint') return f.addJoint
  if (id === 'plane')
    return surface === 'menu'
      ? m.planes.add
      : surface === 'empty'
        ? m.planes.addEmpty
        : m.planes.addHere
  if (id === 'engraving')
    return surface === 'menu'
      ? f.addEngraving
      : surface === 'empty'
        ? m.navigator.empty.addEngraving
        : m.face.addEngraving
  if (id === 'text')
    return surface === 'menu'
      ? f.addText
      : surface === 'empty'
        ? m.navigator.empty.addText
        : m.face.addText
  return surface === 'menu' ? m.kinds[id] : surface === 'empty' ? m.add(id) : m.face.addHere(id)
}

/** The item's one-line description (the menu's tooltip, DF18). */
export function addItemDescription(id: AddItemId): string {
  return id === 'plane' ? m.planes.describe : m.describe[id]
}

/**
 * SM-10e: why an item cannot go on the selected face because it lies on a user plane (a plane
 * takes a facing on itself, a pocket, a drilling, (DF406) a hole and (DF407) a profile; stock-model.md § Features on
 * a plane); undefined when it can.
 */
export function planeRefusal(id: AddItemId, face: SelectedFace | undefined): string | undefined {
  if (face?.plane === undefined || id === 'plane') return undefined
  if (id === 'pocket' || id === 'drilling' || id === 'hole' || id === 'profile') return undefined
  if (id === 'facing' && isPlaneFace(face)) return undefined
  return m.planes.onlyOn
}

/**
 * UXD-13: why an item cannot be added to the part as it is: a layer joint runs along the cut-out
 * profile. Undefined when it can.
 */
export function partRefusal(id: AddItemId, part: Pick<DesignPart, 'loaded'>): string | undefined {
  const ops = part.loaded?.part.operations
  return id === 'joint' && ops !== undefined && defaultOutline(ops) === undefined
    ? f.jointNeedsOutline
    : undefined
}

/** Runs the item through `useAddOperation` (on the selected face, if any). */
export function runAddItem(add: AddOperation, id: AddItemId): Promise<void> {
  if (id === 'chamfer') return add.addChamfer()
  if (id === 'fillet') return add.addChamfer('fillet')
  if (id === 'hole') return add.addHole()
  if (id === 'pattern') return add.addPattern()
  if (id === 'engraving') return add.addEngraving()
  if (id === 'text') return add.addText()
  if (id === 'joint') return add.addJoint()
  if (id === 'plane') return add.addPlane()
  return add.add(id)
}
