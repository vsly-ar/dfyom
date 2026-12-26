/**
 * Held pieces and screws in the part (v0.4-llm-first W5): `plan.workholding.partLoose` (warning)
 * for a through profile that cuts a piece free in a setup whose items do not hold it, and
 * `plan.workholding.inPart` (warning) for a screw whose head meets the finished part. Static: no
 * toolpath needed. A setup without items holds nothing: what is cut free there is loose (UXP3).
 * Doc: docs/modes/workholding.md#held-pieces-and-screws-in-the-part-w5
 *
 * Pure. Positions: the items are in the setup frame, the profiles' loops in the face frame of
 * their direction; the setup's turn (never its moved work zero) maps one onto the other.
 */
import { localStock } from '../../geometry/face'
import {
  chainBounds,
  regionArea,
  reverseLoop,
  signedArea,
  type Bounds2,
  type Region,
} from '../../geometry/2d/model'
import { chainSampler, regionContains } from '../../geometry/2d/measure'
import type { Region2dPort } from '../../geometry/2d/port'
import type { OperationGeometry, PartGeometryInput, Vec2 } from '../../geometry/model'
import { profileChain, profileOutlines, tabCentres } from '../../geometry/outline'
import { cutOffPieces, polygonContains, type CutOffSide } from '../../geometry/cut-off'
import { lineProfile } from '../../geometry/line-profile'
import { resolveProfileTabs, slotReach } from '../../geometry/tab-hold'
import { isThroughGeometry, rectangle } from '../../geometry/through-depth'
import { faceWaste } from '../../geometry/waste'
import { fromWcs, toWcs, type SetupWcs } from '../../toolpath/wcs'
import type { PlanWarning } from '../checks'
import { planOpLabel } from '../labels'
import { partGeometry } from '../part-geometry'
import type { LoadedPlan } from '../plan'
import type { SetupDTO } from '../plan.dto'
import { setupDirection, setupRotation } from '../setups'
import type { ResolvedItem } from './items'
import { setupWorkholding, type SetupWorkholding } from './setup'

type Profile = Extract<OperationGeometry, { kind: 'profile' }>

/** Slack for "the loop reaches the stock edge" (mm). */
const EDGE = 1e-6

/** The plan's part as geometry input; null when it does not map. */
export const geometry = (
  plan: LoadedPlan,
  port: Region2dPort | undefined,
): PartGeometryInput | null => partGeometry(plan, port) ?? null

/** The setup's turn of its face frame (no zero: items are entered in the setup frame). */
export function turnOf(setup: SetupDTO, input: PartGeometryInput): SetupWcs {
  const face = localStock(setupDirection(setup), {
    length: input.stock.length,
    width: input.stock.width,
    thickness: input.stock.thickness,
  })
  return { rotation: setupRotation(setup), size: [face.length, face.width] }
}

/** A profile holds nothing by tabs: no tab centres, or tabs without thickness. */
const noTabs = (p: Profile): boolean =>
  !(p.tabs.thickness > 0) ||
  tabCentres(1, {
    count: p.tabs.count,
    ...(p.tabs.positions === undefined ? {} : { positions: p.tabs.positions }),
  }).length === 0

/** Face-frame bounds in the setup frame (the turn maps boxes to boxes). */
function turnedBounds(b: Bounds2, wcs: SetupWcs): Bounds2 {
  const a = toWcs(b.min, wcs)
  const c = toWcs(b.max, wcs)
  return {
    min: [Math.min(a[0], c[0]), Math.min(a[1], c[1])],
    max: [Math.max(a[0], c[0]), Math.max(a[1], c[1])],
  }
}

/** The spans overlap with positive length. */
const overlaps = (a0: number, a1: number, b0: number, b1: number): boolean =>
  Math.min(a1, b1) - Math.max(a0, b0) > EDGE

/**
 * Whether an item holds a piece cut free along `loop` (face frame; `box` its bounds in the setup
 * frame): a screw whose centre is inside the piece; a toe clamp whose grip lies on the piece where
 * the loop runs off the clamped edge; a vise whose jaws both touch the piece (the loop runs off
 * both gripped sides). Blocks, the base and a surface are not counted here (a surface holds every
 * piece and is checked first).
 */
function holds(
  item: ResolvedItem,
  piece: { readonly contains: (p: Vec2) => boolean; readonly box: Bounds2 },
  h: SetupWorkholding,
  wcs: SetupWcs,
): boolean {
  const { min, max } = piece.box
  const { length: L, width: W } = h.stock
  switch (item.kind) {
    case 'screw':
      return (
        item.center !== undefined && piece.contains(fromWcs([item.center[0], item.center[1]], wcs))
      )
    case 'toeClamp': {
      const a = item.at - item.width / 2
      const b = item.at + item.width / 2
      switch (item.edge) {
        case 'vMin':
          return min[1] <= EDGE && overlaps(a, b, min[0], max[0])
        case 'vMax':
          return max[1] >= W - EDGE && overlaps(a, b, min[0], max[0])
        case 'uMin':
          return min[0] <= EDGE && overlaps(a, b, min[1], max[1])
        case 'uMax':
          return max[0] >= L - EDGE && overlaps(a, b, min[1], max[1])
      }
      return false
    }
    case 'vise': {
      const half = item.jawLength / 2
      if (item.axis === 'u')
        return (
          min[0] <= EDGE &&
          max[0] >= L - EDGE &&
          overlaps(W / 2 - half, W / 2 + half, min[1], max[1])
        )
      return (
        min[1] <= EDGE && max[1] >= W - EDGE && overlaps(L / 2 - half, L / 2 + half, min[0], max[0])
      )
    }
    default:
      return false
  }
}

const PIECE_WORD = { outside: 'the part', inside: 'the slug', on: 'the piece inside it' } as const

/** An offcut or a slug below this area (mm²) is a crumb of the cut, not a piece. */
const CRUMB = 1

/** The tabs tried where a profile has none: whether its slot leaves stock for any to hold on to. */
const TRIAL_TABS = 4

type Face = { readonly length: number; readonly width: number }

/** The profile's tabs do not join its piece to anything, and whether tabs could. */
function tabHold(p: Profile, face: Face): { none: boolean; frame: boolean } {
  const { positions: _, ...tabs } = p.tabs
  const frame = resolveProfileTabs({ ...p, tabs: { ...tabs, count: TRIAL_TABS } }, face).anyHeld
  if (noTabs(p)) return { none: true, frame }
  const at = resolveProfileTabs(p, face)
  return { none: at.unheld.length === at.centres.length, frame }
}

const unwrapOr = <T>(r: { mapOr<U>(d: U, f: (v: T) => U): U }): T | undefined =>
  r.mapOr<T | undefined>(undefined, (v) => v)

/** The piece inside the loop survives the cut: the slot does not take all of it. */
function hasPiece(region: Region, p: Profile, port: Region2dPort | undefined): boolean {
  if (p.side === 'outside' || port === undefined) return true
  const left = unwrapOr(port.offset(region, -slotReach(p)[0]))
  return left === undefined || regionArea(left) > CRUMB
}

/**
 * The pieces an outside profile's slot cuts off the stock around the part that nothing holds: no
 * item, no tab. A piece that reaches all four stock sides is the frame, not an offcut.
 */
function looseOffcuts(
  views: readonly Profile[],
  region: Region,
  face: Face,
  port: Region2dPort | undefined,
  held: (piece: Region, box: Bounds2) => boolean,
): number {
  const first = views[0]
  if (first === undefined || first.side !== 'outside' || port === undefined) return 0
  const rest = unwrapOr(
    port
      .normalise(region.pieces.map((x) => x.outer))
      .andThen((part) => port.offset(part, -first.slotWidth))
      .andThen((cut) => port.difference(rectangle(face.length, face.width), cut)),
  )
  if (rest === undefined) return 0
  // just past the slot at each tab: the piece there is joined to the part
  const joints = views.flatMap((v) => {
    if (noTabs(v)) return []
    const { chain } = profileChain(v)
    const at = chainSampler(chain, true)
    const sign = signedArea(chain) >= 0 ? 1 : -1
    const tabs = resolveProfileTabs(v, face)
    return tabs.centres.flatMap((c, i): Vec2[] => {
      const r = tabs.unheld.includes(i) ? undefined : unwrapOr(at(c))
      if (r === undefined) return []
      const d = sign * (v.slotWidth + 0.05)
      return [[r.point[0] + d * r.tangent[1], r.point[1] - d * r.tangent[0]]]
    })
  })
  return rest.pieces.filter((x) => {
    const piece: Region = { pieces: [x] }
    const box = chainBounds(x.outer.elements)
    if (box === undefined || regionArea(piece) <= CRUMB) return false
    const slack = 1e-3
    const frame =
      box.min[0] <= slack &&
      box.min[1] <= slack &&
      box.max[0] >= face.length - slack &&
      box.max[1] >= face.width - slack
    return !frame && !joints.some((q) => regionContains(piece, q)) && !held(piece, box)
  }).length
}

/**
 * `plan.workholding.partLoose`: per setup without a `surface` hold, every through profile of a
 * closed loop whose piece (the part inside an outside profile, the slug inside an inside one, the
 * inside of a closed `on` cut or through Line) no tab, screw, toe clamp or vise holds; rule
 * `offcutsLoose` when only pieces of the stock around the part are not held. A setup without items
 * holds nothing (alpha UXP3). A skin pass with a pause is left to `plan.skinLoose`: the pause is
 * when its parts are held.
 */
function partLoose(
  plan: LoadedPlan,
  setup: SetupDTO,
  h: SetupWorkholding,
  input: PartGeometryInput,
  port: Region2dPort | undefined,
): PlanWarning[] {
  if (h.items.some((i) => i.kind === 'surface')) return []
  const out: PlanWarning[] = []
  const byId = new Map(input.operations.map((o) => [o.id, o]))
  const dto = (id: string) => plan.dto.design.part.operations.find((o) => o.id === id)
  const wcs = turnOf(setup, input)
  const face = { length: wcs.size[0], width: wcs.size[1] }
  const byItem = (region: Region, bounds: Bounds2): boolean => {
    const piece = {
      contains: (p: Vec2) => regionContains(region, p),
      box: turnedBounds(bounds, wcs),
    }
    return h.items.some((i) => holds(i, piece, h, wcs))
  }
  for (const op of setup.operations)
    for (const id of op.designOperationIds) {
      const own = byId.get(id)
      // DF1198: a through Line along closed paths cuts out pieces as an "on" profile does
      const g = own?.kind === 'line' ? lineProfile(own) : own
      if (g === undefined || g.kind !== 'profile' || !isThroughGeometry(g)) continue
      const skinned = (dto(id) as { skinOf?: string } | undefined)?.skinOf
      const skinOwner = skinned === undefined ? undefined : dto(skinned)
      if (skinOwner?.kind === 'profile' && skinOwner.skin?.pause === true) continue
      if ((g.direction ?? '+z') !== setupDirection(setup)) continue
      // FR6: every outline is a piece of its own; one loose is enough to say so
      const views = profileOutlines(g).flatMap((view) => {
        const { chain, closed } = profileChain(view)
        const bounds = chainBounds(chain.elements)
        if (!closed || bounds === undefined) return []
        // counter-clockwise, as an outer loop (`faceWaste` does the same)
        const outer = signedArea(chain) < 0 ? reverseLoop(chain) : chain
        return [{ view, bounds, piece: { outer, holes: [] } }]
      })
      if (views.length === 0) continue
      const loose = views.flatMap(({ view, bounds, piece }) => {
        const region = { pieces: [piece] }
        const tabs = tabHold(view, face)
        return tabs.none && hasPiece(region, view, port) && !byItem(region, bounds) ? [tabs] : []
      })
      const offcuts = looseOffcuts(
        views.map((v) => v.view),
        { pieces: views.map((v) => v.piece) },
        face,
        port,
        byItem,
      )
      if (loose.length === 0 && offcuts === 0) continue
      const name = planOpLabel(plan.dto.design.part, op)
      const scraps = offcuts === 1 ? 'an offcut' : `${offcuts} offcuts`
      const params = {
        setupId: setup.id,
        profile: id,
        side: g.side,
        ...(offcuts === 0 ? {} : { offcuts }),
      }
      if (loose.length === 0) {
        out.push({
          code: 'plan.workholding.partLoose',
          severity: 'warning',
          message: `${name} cuts ${scraps} free in ${setup.name} and nothing holds ${offcuts === 1 ? 'it' : 'them'}: clamp or screw the offcuts down, or use a tape, vacuum or glue hold`,
          planOperationId: op.id,
          rule: 'offcutsLoose',
          params,
        })
        continue
      }
      const noFrame = !loose.some((t) => t.frame)
      const what = `${PIECE_WORD[g.side]}${offcuts === 0 ? '' : ` and ${scraps}`}`
      const it = offcuts === 0 ? 'it' : 'them'
      out.push({
        code: 'plan.workholding.partLoose',
        severity: 'warning',
        message: noFrame
          ? `${name} cuts ${what} free in ${setup.name} and nothing holds ${it}: the slot leaves no frame for tabs, so use a tape, vacuum or glue hold, or a larger stock`
          : `${name} cuts ${what} free in ${setup.name} without tabs that hold, and nothing in the workholding holds ${it}: add tabs, a screw inside it, or a tape, vacuum or glue hold`,
        planOperationId: op.id,
        rule: 'partLoose',
        params: { ...params, ...(noFrame ? { noFrame: 1 } : {}) },
      })
    }
  return out
}

/** "left of Line 1" / "right of Line 1", or the part / the offcut when a chamfer names the side kept. */
function sideWord(side: CutOffSide, name: string, kept: CutOffSide | undefined): string {
  const where = `${side} of ${name}`
  if (kept === undefined) return `the piece ${where}`
  return side === kept ? `the part (${where})` : `the offcut (${where})`
}

/**
 * `plan.workholding.cutOffLoose` (DF147 SL3): per setup without a `surface` hold, every through
 * Line that cuts the stock in two (`cutOffPieces`) with a side that no screw, toe clamp or vise
 * holds; a setup without items holds neither side. The side kept is the one a one-sided chamfer
 * of the Line leaves (`edgeSide`, SL4), else neither is named the part.
 * Doc: docs/modes/engraved-patterns.md#cutting-the-part-out-along-a-line
 */
export function cutOffLoose(
  plan: LoadedPlan,
  setup: SetupDTO,
  input: PartGeometryInput,
): PlanWarning[] {
  const h = (setup.workholding ?? []).length > 0 ? setupWorkholding(setup, plan) : undefined
  if (h !== undefined && h.items.some((i) => i.kind === 'surface')) return []
  const out: PlanWarning[] = []
  const byId = new Map(input.operations.map((o) => [o.id, o]))
  const wcs = turnOf(setup, input)
  const face = { length: wcs.size[0], width: wcs.size[1] }
  for (const op of setup.operations)
    for (const id of op.designOperationIds) {
      const g = byId.get(id)
      if (g?.kind !== 'line' || g.through !== true) continue
      if ((g.direction ?? '+z') !== setupDirection(setup)) continue
      const pieces = cutOffPieces(g, face)
      if (pieces === undefined) continue
      const loose = pieces.filter((p) => {
        if (h === undefined) return true
        const xs = p.polygon.map((q) => q[0])
        const ys = p.polygon.map((q) => q[1])
        const piece = {
          contains: (q: Vec2) => polygonContains(p.polygon, q),
          box: turnedBounds(
            { min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] },
            wcs,
          ),
        }
        return !h.items.some((i) => holds(i, piece, h, wcs))
      })
      if (loose.length === 0) continue
      const kept = keptSide(plan, id)
      const name = planOpLabel(plan.dto.design.part, op)
      const what = loose.map((p) => sideWord(p.side, name, kept)).join(' and ')
      out.push({
        code: 'plan.workholding.cutOffLoose',
        severity: 'warning',
        message: `${name} cuts the stock in two in ${setup.name}: ${what} ${loose.length > 1 ? 'are not held and come' : 'is not held and comes'} loose on the last pass. Clamp both sides of the line (or use tape, vacuum or glue) so neither piece moves into the tool`,
        planOperationId: op.id,
        rule: 'cutOffLoose',
        params: {
          setupId: setup.id,
          line: id,
          sides: loose.map((p) => p.side).join(','),
          ...(kept === undefined ? {} : { kept }),
        },
      })
    }
  return out
}

/** The side a one-sided chamfer of the Line keeps (SL4 `edgeSide`), if one does. */
export function keptSide(plan: LoadedPlan, lineId: string): CutOffSide | undefined {
  for (const o of plan.part.operations)
    if (o.kind === 'chamfer' && o.edgeOf === lineId && o.edgeSide.isSome())
      return o.edgeSide.unwrap()
  return undefined
}

/**
 * `plan.workholding.inPart`: a screw whose head (its circle in the setup frame) is not wholly in
 * the waste of the setup's face (`faceWaste`: outside every outside through profile, inside an
 * inside one's slug) and not wholly off the stock: it would leave a hole in the part.
 */
function inPart(setup: SetupDTO, h: SetupWorkholding, input: PartGeometryInput): PlanWarning[] {
  const screws = h.items.filter((i) => i.kind === 'screw')
  if (screws.length === 0) return []
  const wcs = turnOf(setup, input)
  const waste = faceWaste(input.operations, setupDirection(setup), input.stock)
  const [L, W] = wcs.size
  const out: PlanWarning[] = []
  for (const s of screws) {
    if (s.center === undefined) continue
    const r = s.headDiameter / 2
    const c: Vec2 = fromWcs([s.center[0], s.center[1]], wcs)
    const offStock = c[0] + r <= 0 || c[1] + r <= 0 || c[0] - r >= L || c[1] - r >= W
    if (offStock || (waste !== undefined && waste.covers(c, r))) continue
    out.push({
      code: 'plan.workholding.inPart',
      severity: 'warning',
      message: `${s.name} in ${setup.name} goes through the part: it would leave a hole in it; move it into the waste`,
      rule: 'inPart',
      params: { setupId: setup.id, itemId: s.id },
    })
  }
  return out
}

/**
 * The held-piece findings of the plan (or one setup): `inPart`, `partLoose` and `cutOffLoose`.
 * Without the 2D port, a part with general shapes may not map; it then has none, and offcuts are
 * not looked for.
 */
export function heldFindings(
  plan: LoadedPlan,
  setupId?: string,
  port?: Region2dPort,
): PlanWarning[] {
  const all = plan.setups.filter((s) => setupId === undefined || s.id === setupId)
  const cutsFree = (s: SetupDTO) =>
    s.operations.some((o) =>
      o.designOperationIds.some((d) => {
        const kind = plan.part.operations.find((x) => x.id === d)?.kind
        return kind === 'profile' || kind === 'line'
      }),
    )
  const setups = all.filter((s) => (s.workholding ?? []).length > 0 || cutsFree(s))
  if (setups.length === 0) return []
  const input = geometry(plan, port)
  if (input === null) return []
  return setups.flatMap((s) => {
    const h = setupWorkholding(s, plan)
    return [
      ...inPart(s, h, input),
      ...partLoose(plan, s, h, input, port),
      ...cutOffLoose(plan, s, input),
    ]
  })
}

/** Sample spacing along a rectangle's sides for `rectInWaste` (mm). */
const SIDE_STEP = 1

/**
 * W6: whether a rectangle of the setup frame lies in the waste of the setup's face with
 * `clearance` to the part, or undefined when the face has no waste (no through outline: every
 * spot is the part, nothing to keep to). Decided on its sides, sampled every mm (the clearance
 * grown by half a step): a part piece wholly inside the rectangle is not seen (a clamp pad is far
 * smaller than a part).
 */
export function wasteTest(
  plan: LoadedPlan,
  setup: SetupDTO,
  port: Region2dPort | undefined,
  clearance: number,
): ((rect: readonly [Vec2, Vec2]) => boolean) | undefined {
  const input = geometry(plan, port)
  if (input === null) return undefined
  const waste = faceWaste(input.operations, setupDirection(setup), input.stock)
  if (waste === undefined) return undefined
  const wcs = turnOf(setup, input)
  return ([min, max]) => {
    const nx = Math.max(1, Math.ceil((max[0] - min[0]) / SIDE_STEP))
    const ny = Math.max(1, Math.ceil((max[1] - min[1]) / SIDE_STEP))
    const sx = (max[0] - min[0]) / nx
    const sy = (max[1] - min[1]) / ny
    const c = clearance + Math.max(sx, sy) / 2
    const pts: Vec2[] = []
    for (let i = 0; i <= nx; i++) pts.push([min[0] + i * sx, min[1]], [min[0] + i * sx, max[1]])
    for (let j = 1; j < ny; j++) pts.push([min[0], min[1] + j * sy], [max[0], min[1] + j * sy])
    return pts.every((p) => waste.covers(fromWcs(p, wcs), c))
  }
}
