// Adding an operation or a hole (the navigator's Add and the face inspector's buttons): values that
// fit the stock, or, with a face selected, `on` that face and values that fit its rectangle and the
// material below it (DF22); the new item is selected. DF1191: always the default values, at a place
// clear of the face's other cuts (`add-place.ts`); Duplicate copies an item. Doc: docs/modes/design.md#design-ui-task-36,
// docs/conventions/ui.md#selection-and-picking
import { fieldWords } from '../../../../core/design/issue-text'
import type { OperationKind } from '../../../../core/design/part.dto'
import { engravingAddArgs, patternAddArgs } from '../../../../core/design/pattern/add-defaults'
import { frameRectOf } from '../../../../core/design/shared-stock'
import { STOCK_TOP } from '../../../../core/design/surfaces'
import { STOCK_FACE } from '../../../../core/geometry/face'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { ERROR_CODES } from '../../../../shared/errors/codes'
import { useRegion2d, useSettings, useShell, useUi } from '../../shell/ShellContext'
import { chamferMessages } from '../../messages/chamfer'
import { designMessages } from '../../messages/design'
import { textMessages } from '../../messages/text'
import { addItemLabel, type AddItemId } from './add-items'
import {
  addTarget,
  faceOf,
  faceSelectionId,
  selectedFace,
  type SelectedFace,
} from './face-selection'
import { facingDepthSuggestion } from './facing-depth'
import {
  addPlace,
  borderTaken,
  placedAddArgs,
  placedLine,
  seenFloor,
  textCentre,
  type AddKind,
} from './add-place'
import { ownerFeature } from './feature-view'
import { roundLength, type DesignPart } from './model'
import {
  useCommand,
  useDesignEvaluation,
  useDesignReferences,
  useDesignSelection,
} from './useDesign'

const f = designMessages.features

/**
 * The room (mm) new operations are placed in: the part (PF5, PFQ5: its frame on a framed part,
 * the stock when it has none); a default block without a stock.
 */
export function stockDims(part: DesignPart): { length: number; width: number; thickness: number } {
  const s = part.loaded?.stock
  if (s === undefined) return { length: 100, width: 60, thickness: 20 }
  const r = frameRectOf(part.dto, s)
  return { length: r.length, width: r.width, thickness: s.thickness.canonical }
}

/**
 * PFQ5 (stock and part PF5): a new Profile on a framed part is an outside profile on the part's
 * border (the frame's rectangle, part coordinates), which cuts it free; none on a part without a
 * frame (the inset default).
 */
export function borderProfileArgs(part: DesignPart): Record<string, unknown> | undefined {
  if (part.dto.frame === undefined || part.loaded === undefined) return undefined
  const { length, width } = frameRectOf(part.dto, part.loaded.stock)
  // the frame's own numbers, in the project's unit (no rounding: it is the border)
  const lengthSource = (mm: number, units: DesignPart['units']) =>
    units === 'mm' ? `${+mm.toFixed(4)} mm` : `${+(mm / 25.4).toFixed(5)}"`
  return {
    shape: {
      kind: 'rectangle',
      center: [lengthSource(length / 2, part.units), lengthSource(width / 2, part.units)],
      length: lengthSource(length, part.units),
      width: lengthSource(width, part.units),
      // the part's corners are sharp until the user rounds them (UXD-10)
      cornerRadius: '0',
    },
    side: 'outside',
  }
}

/**
 * Why an Add (or a Duplicate) was refused, in words: its first issue, without the path of the item
 * that was not made ("outline: no cut-out profile …"), else the code's sentence.
 */
export function addRefusalText(error: AppErrorData): string {
  const issue = error.issues?.[0]
  if (issue === undefined) return ERROR_CODES[error.code]?.userMessage ?? error.message
  const [head] = issue.path
  const own = head === 'operations' || head === 'features' || head === 'planes'
  // the command's own `id` only names the item
  const field = fieldWords(own ? issue.path.slice(2) : head === 'id' ? [] : issue.path)
  return field === '' ? issue.message : `${field}: ${issue.message}`
}

/**
 * UXD-05: the shape that puts the outline `operationId` on the part's border, its corners kept;
 * none when a feature owns it, it lies on another face or its shape is a named one.
 */
export function matchedOutline(
  part: DesignPart,
  operationId: string,
): Record<string, unknown> | undefined {
  const op = part.dto.operations.find((o) => o.id === operationId)
  const border = borderProfileArgs(part)
  if (border === undefined || op?.kind !== 'profile' || op.shape.kind !== 'rectangle')
    return undefined
  if ((op.on ?? STOCK_TOP) !== STOCK_TOP || ownerFeature(part.dto, op) !== undefined)
    return undefined
  // an update keeps the anchor: `center` is that point of the border
  const s = border['shape'] as { center: [string, string]; length: string; width: string }
  const at = (p: 'min' | 'centre' | 'max' | undefined, size: string, middle: string) =>
    p === 'min' ? '0' : p === 'max' ? size : middle
  const anchor = op.shape.anchor
  return {
    ...s,
    center: [at(anchor?.u, s.length, s.center[0]), at(anchor?.v, s.width, s.center[1])],
    cornerRadius: op.shape.round === true ? 'round' : op.shape.cornerRadius.source,
  }
}

export interface AddOperation {
  /** The selected face Add puts operations on, if any. */
  readonly face: SelectedFace | undefined
  add(kind: OperationKind): Promise<void>
  addHole(): Promise<void>
  /** EB2: an edge break without edges on the selected face, else the top; selected, picking (EB3). */
  /** EB7: `form` fillet adds a fillet ("Fillet 1"). */
  addChamfer(form?: 'chamfer' | 'fillet'): Promise<void>
  /** A pattern with the core defaults on the selected face (patterns P1). */
  addPattern(): Promise<void>
  /** A text on the selected face, else the top (docs/modes/text.md#ui). */
  addText(): Promise<void>
  /** An engraved pattern (engraved-patterns.md E3) on the selected face, else the top. */
  addEngraving(): Promise<void>
  /** DF185: a ridge along the cut-out profile (layer-joints.md § UI). */
  addJoint(): Promise<void>
  /** SM-10e: a plane tilted from the selected face's direction (else the top); selected. */
  addPlane(): Promise<void>
}

export function useAddOperation(part: DesignPart): AddOperation {
  const send = useCommand()
  const setToast = useUi((s) => s.setRemovedToast)
  // UXD-13: a refused Add says so; the menu that started it is closed by then
  const call = async (item: AddItemId, name: string, args: Record<string, unknown>) => {
    const r = await send(name, args)
    if (!r.ok)
      setToast(f.notAdded(addItemLabel(item, 'menu'), addRefusalText(r.error)), { refusal: true })
    return r
  }
  const [selected, select] = useDesignSelection()
  // the default-anchor setting places new pockets and profiles (design-v0.2.md#placement-anchors)
  const defaultAnchor = useSettings((s) => s.settings.defaultAnchor)
  const updateSettings = useSettings((s) => s.update)
  // a new facing faces down to the reference model when there is one (DF4)
  const references = useDesignReferences(part)
  const face = selectedFace(part, selected)
  const setPick = useUi((s) => s.setPick)
  const evaluation = useDesignEvaluation(part)
  const region2d = useRegion2d()

  const { ui } = useShell()
  // DF1607: with nothing selected and the view from below, the bottom: the face one sees
  const seenBottom = (): SelectedFace | undefined =>
    ui.getState().seenFromBelow ? faceOf(part, STOCK_FACE['-z']) : undefined
  // DF1594: with nothing selected and the top face taken, the floor seen in its middle
  const faceFor = (kind: AddKind): SelectedFace | undefined => {
    if (face !== undefined) return face
    const bottom = seenBottom()
    if (bottom !== undefined) return bottom
    const floor = seenFloor(part, kind, stockDims(part), region2d)
    return floor === undefined ? undefined : faceOf(part, floor)
  }

  const add = async (kind: OperationKind) => {
    const onFace =
      kind === 'pocket' || kind === 'drilling' || kind === 'mark'
        ? faceFor(kind)
        : // a cut-out goes through: from the top, as ever
          (face ?? (kind === 'profile' ? undefined : seenBottom()))
    const target = onFace === undefined ? undefined : addTarget(onFace, kind, stockDims(part))
    const onTop = target === undefined || target.on === STOCK_TOP
    const facingDepth =
      kind === 'facing' && onTop ? facingDepthSuggestion(part, references) : undefined
    const room = target?.room ?? stockDims(part)
    const place = addPlace(part, target?.on ?? STOCK_TOP, room, region2d)
    // a Line opens in Straight mode across the face's middle (DF147 SL2, engraved-patterns.md
    // § Simple Line); Shape mode is one switch away
    const paths = kind === 'line' ? { paths: [placedLine(room, part.units, place)] } : {}
    // a second cut-out starts inside the first, not on it
    const border =
      kind === 'profile' && onTop && !borderTaken(place, [room.length, room.width])
        ? borderProfileArgs(part)
        : undefined
    const r = await call(kind, `design.${kind}.add`, {
      partId: part.dto.id,
      ...(border ?? placedAddArgs(kind, room, part.units, defaultAnchor, place)),
      ...paths,
      ...(target !== undefined ? { on: target.on } : {}),
      ...(facingDepth !== undefined ? { depth: facingDepth.source } : {}),
    })
    if (r.ok) select((r.value as { operationId: string }).operationId)
  }
  // a hole with the core defaults (simple, 6 mm / 1/4" through) where a new drilling goes; the
  // feature is selected so its inspector is what the user sees next (ui.md § Feature rows).
  const addHole = async () => {
    const onFace = faceFor('drilling')
    const target = onFace === undefined ? undefined : addTarget(onFace, 'hole', stockDims(part))
    const room = target?.room ?? stockDims(part)
    const place = addPlace(part, target?.on ?? STOCK_TOP, room, region2d)
    const { center } = placedAddArgs('drilling', room, part.units, undefined, place)
    const r = await call('hole', 'design.hole.add', {
      partId: part.dto.id,
      center,
      ...(target !== undefined ? { on: target.on } : {}),
    })
    if (r.ok) select((r.value as { featureId: string }).featureId)
  }
  // EB2: an edge break with no edges yet, on the selected face, else the core's default; EB3:
  // selected with Pick edges on, so the next clicks in the 3D view pick its edges
  const addChamfer = async (form: 'chamfer' | 'fillet' = 'chamfer') => {
    const r = await call(form, 'design.edgeBreak.add', {
      partId: part.dto.id,
      ...(form === 'fillet' ? { form } : {}),
      targets: [],
      ...(face !== undefined ? { on: face.id } : {}),
    })
    if (!r.ok) return
    const id = (r.value as { featureId: string }).featureId
    select(id)
    setPick({
      owner: `${id}:targets`,
      field: chamferMessages.edgeBreak.groups.edges,
      eligible: new Set(evaluation?.mesh?.surfaces ?? []),
      edgeBreak: id,
      onPick: () => {},
    })
  }
  // a pattern on the selected face (else the top); selected. DF309: a modest start, the face's
  // middle half and at most PATTERN_ADD_CELLS cells (patterns.md § Add defaults)
  const addPattern = async () => {
    const onFace = faceFor('fill')
    const room =
      onFace === undefined ? stockDims(part) : addTarget(onFace, 'pocket', stockDims(part)).room
    const r = await call('pattern', 'design.pattern.add', {
      partId: part.dto.id,
      ...(onFace !== undefined ? { on: onFace.id } : {}),
      ...patternAddArgs([room.length, room.width], part.units),
    })
    if (r.ok) select((r.value as { featureId: string }).featureId)
  }
  // DF350: as a pattern's, a modest start: a quarter of the face's shorter side as the margin
  // (engraved-patterns.md § Add defaults)
  const addEngraving = async () => {
    const onFace = faceFor('fill')
    const room =
      onFace === undefined ? stockDims(part) : addTarget(onFace, 'pocket', stockDims(part)).room
    const r = await call('engraving', 'design.engraving.add', {
      partId: part.dto.id,
      ...(onFace !== undefined ? { on: onFace.id } : {}),
      ...engravingAddArgs([room.length, room.width], part.units),
    })
    if (r.ok) select((r.value as { featureId: string }).featureId)
  }
  // a text to type over, in the middle of the selected face (docs/modes/text.md#ui)
  const addText = async () => {
    const onFace = faceFor('text')
    const room =
      onFace === undefined ? stockDims(part) : addTarget(onFace, 'pocket', stockDims(part)).room
    const at = textCentre(room, part.units, addPlace(part, onFace?.id ?? STOCK_TOP, room, region2d))
    const r = await call('text', 'design.text.set', {
      partId: part.dto.id,
      ...(onFace !== undefined ? { on: onFace.id } : {}),
      text: textMessages.text,
      ...(at === undefined ? {} : { center: at.map((v) => roundLength(v, part.units)) }),
    })
    if (r.ok) select((r.value as { featureId: string }).featureId)
  }
  // DF185: a ridge on the cut-out profile's face; core picks the outline and the face
  const addJoint = async () => {
    const r = await call('joint', 'design.joint.set', { partId: part.dto.id, side: 'ridge' })
    if (r.ok) select((r.value as { featureId: string }).featureId)
  }
  // SM-10e: a plane on the selected face's direction (the defaults: 15° about its front edge)
  const addPlane = async () => {
    const r = await call('plane', 'design.plane.set', {
      partId: part.dto.id,
      ...(face !== undefined ? { face: face.direction } : {}),
    })
    if (!r.ok) return
    // a new plane is never made hidden (DF1189)
    updateSettings({ showPlanes: true })
    select(faceSelectionId((r.value as { planeId: string }).planeId))
  }
  return { face, add, addHole, addChamfer, addPattern, addEngraving, addText, addJoint, addPlane }
}
