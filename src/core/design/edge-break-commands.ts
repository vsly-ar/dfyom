/**
 * `design.edgeBreak.add` / `.update` (proposal-edge-finishes.md § Agent API, EB1) and the document
 * hook `design.edgeBreakFollow`. A new or changed target is refused when it cannot be broken: no
 * earlier operation, no chamfer edge, the groove side, the face (rule `edgeBreakFace`, EB-C) or an
 * edge another chamfer already breaks (rule `edgeFinished`). EB3b: a stock face (`stock.top`,
 * `stock.bottom`) is a target too, its outline whole or single `sides`. The feature sits after its last
 * target; a new one at the end. `on` defaults to the first target's edge face; DF669: a target
 * whose edge lies on another face is cut from that face (its `on`, filled in by `withFaces`).
 * Doc: docs/plans/proposal-edge-finishes.md#the-edge-break-feature
 */
import type { Draft } from 'immer'
import { z } from 'zod'
import type { Issue } from '../../shared/errors/app-error'
import { Err, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import type { DocumentHook } from '../commands/define'
import { listedAs } from '../commands/json-schema'
import type { CommandContext } from '../commands/context'
import type { ProjectDoc } from '../project/document'
import type { Quantity } from '../quantity/quantity'
import type { EdgeRunAt } from '../geometry/model'
import type { Stock } from '../library/stock'
import {
  chamferParams,
  chamferWidthOfDepth,
  invalid,
  keptSideFloor,
  settle,
  shapeEnv,
  writeOperations,
} from './commands'
import { cloneCopies } from './clones/copies'
import {
  copyFace,
  CornersSchema,
  EDGE_BREAK_FORMS,
  STOCK_CORNER_NAMES,
  EdgeOfSchema,
  edgeBreakSpec,
  SideCountSchema,
  SidesSchema,
  stockFaceName,
  targetFace,
  type EdgeBreak,
  type EdgeBreakForm,
  type EdgeBreakTarget,
  runAt,
} from './edge-break'
import { followEdgeBreaks } from './edge-break-follow'
import { featureBlock, ownerOf, spanUnits, type LoadedFeature } from './feature'
import { featureKindCommands, type FeatureCommandSpec } from './feature-commands'
import { baseOf, isFrozenRecord } from './frozen-memo'
import { loadPart } from './load'
import {
  chamferEdgeKind,
  filletEdge,
  isStockEdgeId,
  type Chamfer,
  type EdgeSide,
  type Operation,
  type PartFrame,
} from './operation'
import { EdgeRunAtSchema, SurfaceIdSchema } from './part.dto'
import { chamferFaces, edgeBreakFaces } from './validate'

// The descriptions are the chamfer's (design.chamfer.update lists them once, here: llm-api.md)
const params = {
  form: z.enum(EDGE_BREAK_FORMS).describe('Default chamfer; fillet: a round-over of radius'),
  radius: chamferParams.depth.describe('Fillet only; default 1 mm'),
  width: chamferParams.width,
  depth: chamferParams.depth,
  angle: chamferParams.angle,
  cornerLift: chamferParams.cornerLift,
  targets: z
    .array(
      z.object({
        edgeOf: EdgeOfSchema.describe('Drilling, pocket, profile, Line or stock.top/bottom'),
        loops: chamferParams.loops.optional(),
        edgeSide: chamferParams.edgeSide.optional(),
        sides: SidesSchema.optional().describe(
          'Stock: 0-3 front, right, back, left; a loop: element indices',
        ),
        sideCount: SideCountSchema.optional().describe("The loop's element count"),
        corners: CornersSchema.optional().describe(
          'stock.top: vertical 0-3 FL, FR, BR, BL; no sides',
        ),
        on: SurfaceIdSchema.optional().describe('If not on'),
        at: EdgeRunAtSchema.optional().describe('Only one run'),
      }),
    )
    .max(500)
    .describe('Replaces the list'),
  levelFrom: SurfaceIdSchema.nullable()
    .optional()
    .describe('Only edges on this surface; null clears'),
}

type Args = Partial<z.output<z.ZodObject<typeof params>>>
type TargetArg = NonNullable<Args['targets']>[number]

const sideOf = (s: EdgeSide | null | undefined): Option<EdgeSide> =>
  s === undefined || s === null ? None : Some(s)

const sameSide = (a: Option<EdgeSide>, b: Option<EdgeSide>): boolean =>
  a.isSome() === b.isSome() && (a.isNone() || a.unwrap() === b.unwrap())

const sameLoops = (a: Option<readonly number[]>, b: Option<readonly number[]>): boolean =>
  a.isSome() === b.isSome() && (a.isNone() || a.unwrap().join(',') === b.unwrap().join(','))

/** Two targets of one edge can share a run (RE3): not where each names another face or end. */
const sharesRun = (a: EdgeRunAt | undefined, b: EdgeRunAt | undefined): boolean =>
  a === undefined ||
  b === undefined ||
  (a.face === b.face &&
    (a.ends === undefined ||
      b.ends === undefined ||
      [...a.ends].sort().join(' ') === [...b.ends].sort().join(' ')))

const sameRun = (a: EdgeRunAt | undefined, b: EdgeRunAt | undefined): boolean =>
  (a === undefined) === (b === undefined) && sharesRun(a, b)

/** Two loop choices share a loop (None = every loop). */
const overlap = (a: Option<readonly number[]>, b: Option<readonly number[]>): boolean =>
  a.isNone() || b.isNone() || a.unwrap().some((i) => b.unwrap().includes(i))

/**
 * The targets from args: a target on the same edge (operation and side; EB3d: the same loop of
 * single sides first) as one before keeps its number `n`, so its owned chamfer keeps its id, tool
 * and plan record; others get new numbers. EB3d: a cut loop's sides name their loop (loop 0 when
 * none is given) and the loop's element count: the arg's, else the earlier target's on that loop
 * (an edit since keeps it stale), else the loop's count now (`counts`).
 */
function targetsOf(
  args: readonly TargetArg[] | undefined,
  prev: readonly EdgeBreakTarget[],
  counts: (edgeOf: string) => readonly number[] | undefined = () => undefined,
): readonly EdgeBreakTarget[] {
  if (args === undefined) return prev
  let next = prev.reduce((m, t) => Math.max(m, t.n), 0) + 1
  const used = new Set<number>()
  return args.map((a) => {
    const edgeSide = sideOf(a.edgeSide)
    const stock = isStockEdgeId(a.edgeOf)
    // EB3b: a stock outline's sides, each once, ascending; all four = the whole outline
    const picked = a.sides === undefined ? [] : [...new Set(a.sides)].sort((x, y) => x - y)
    const cut = !stock && picked.length > 0
    const sides: Option<readonly number[]> =
      picked.length === 0 || (stock && picked.length === 4) ? None : Some(picked)
    const given =
      a.loops === undefined || a.loops === null ? [] : [...new Set(a.loops)].sort((x, y) => x - y)
    // EB3d: single sides of loop 0 unless a loop is given
    const loops: Option<readonly number[]> = given.length > 0 ? Some(given) : cut ? Some([0]) : None
    // EB3c: vertical corners, each once, ascending
    const corners: Option<readonly number[]> =
      a.corners === undefined ? None : Some([...new Set(a.corners)].sort((x, y) => x - y))
    const sameLoop = (p: EdgeBreakTarget) =>
      p.sides.isSome() === cut && (!cut || sameLoops(p.loops, loops))
    const match = (p: EdgeBreakTarget) =>
      !used.has(p.n) &&
      p.edgeOf === a.edgeOf &&
      sameSide(p.edgeSide, edgeSide) &&
      p.corners.isSome() === corners.isSome()
    const at = a.at === undefined ? undefined : runAt(a.at)
    const same =
      prev.find((p) => match(p) && sameLoop(p) && sameRun(p.at, at)) ??
      prev.find((p) => match(p) && sameLoop(p)) ??
      prev.find(match)
    const n = same?.n ?? next++
    used.add(n)
    const loop = loops.unwrapOr([0])[0] ?? 0
    const now = counts(a.edgeOf)?.[loop]
    const sideCount: Option<number> = !cut
      ? None
      : a.sideCount !== undefined
        ? Some(a.sideCount)
        : same !== undefined && same.sideCount.isSome() && sameLoops(same.loops, loops)
          ? same.sideCount
          : now === undefined
            ? None
            : Some(now)
    const on: Option<string> = a.on === undefined ? None : Some(a.on)
    return {
      ...{ n, edgeOf: a.edgeOf, loops, edgeSide, sides, sideCount, corners, on },
      ...(at === undefined ? {} : { at }),
    }
  })
}

/**
 * DF669: each target's face: one given stays; else none while the edge lies on the edge break's
 * face `on`, else the edge's own face (`edgeFace`), so an edge on another face (a bottom edge, a
 * floor) is cut from there and not refused.
 */
function withFaces(
  targets: readonly EdgeBreakTarget[],
  on: string,
  ops: readonly Operation[],
  stock: Stock | undefined,
  frame: PartFrame | undefined,
): readonly EdgeBreakTarget[] {
  return targets.map((t) => {
    const edge = ops.find((o) => o.id === t.edgeOf)
    // DF1271: a far edge that is no sure exit keeps its face named, or it would be the near one
    const far = edge !== undefined && !chamferFaces(edge, ops).includes(on)
    if (t.on.isSome()) return t.on.unwrap() === on && !far ? { ...t, on: None } : t
    if (isStockEdgeId(t.edgeOf)) return t.edgeOf === on ? t : { ...t, on: Some(t.edgeOf) }
    if (edge === undefined || chamferFaces(edge, ops).includes(on)) return t
    const face = stock === undefined ? edge.on : edgeFace(t, ops, stock, frame)
    return face === undefined || face === on ? t : { ...t, on: Some(face) }
  })
}

/**
 * The face of a target's edge (`on` default): a one-sided chamfer of a straight top-face Line on
 * the facing floor that holds its kept side (DF155), else the edge's own face.
 */
function edgeFace(
  t: TargetArg | EdgeBreakTarget | undefined,
  ops: readonly Operation[],
  stock: Parameters<NonNullable<FeatureCommandSpec<typeof params, EdgeBreak>['defaultOn']>>[3],
  frame: PartFrame | undefined,
): string | undefined {
  if (t === undefined) return undefined
  // EB3b: a stock face's outline lies on that face
  if (isStockEdgeId(t.edgeOf)) return t.edgeOf
  const edge = ops.find((o) => o.id === t.edgeOf)
  if (edge === undefined) return undefined
  const side = 'n' in t ? t.edgeSide : sideOf(t.edgeSide)
  if (side.isNone()) return edge.on
  return (
    keptSideFloor(edge, side.unwrap(), ops, frame === undefined ? { stock } : { stock, frame }) ??
    edge.on
  )
}

/** The name of what already breaks an edge: its feature's, else the chamfer's. */
function breakerName(op: Operation, features: readonly LoadedFeature[]): string {
  const owner = ownerOf(op)
  return features.find((f) => f.feature.id === owner)?.feature.name ?? op.name
}

/**
 * The checks of new and changed targets (the command's refusals; a stored target that turned
 * ineligible since is only a finding, `dfm.edgeBreakTarget`). `rest` = the part's operations
 * without the feature's block.
 */
function targetIssues(
  e: EdgeBreak,
  prev: EdgeBreak | undefined,
  rest: readonly Operation[],
  features: readonly LoadedFeature[],
  stock?: Stock,
): Issue[] {
  const issues: Issue[] = []
  const old = new Map((prev?.targets ?? []).map((t) => [t.n, t]))
  e.targets.forEach((t, i) => {
    const was = old.get(t.n)
    // DF669: the face this target's chamfer is cut from
    const face = targetFace(t, e.on)
    if (
      was !== undefined &&
      prev !== undefined &&
      targetFace(was, prev.on) === face &&
      // EB6: a switch to a fillet checks every target again (it rounds fewer edges)
      prev.form === e.form &&
      was.edgeOf === t.edgeOf &&
      sameSide(was.edgeSide, t.edgeSide) &&
      sameLoops(was.loops, t.loops) &&
      sameLoops(was.sides, t.sides) &&
      sameLoops(was.corners, t.corners) &&
      sameRun(was.at, t.at) &&
      was.sideCount.unwrapOr(0) === t.sideCount.unwrapOr(0) &&
      // EB3c: a corner's setback is checked again when the sizes change
      (t.corners.isNone() || (sameQ(prev.width, e.width) && sameQ(prev.radius, e.radius)))
    )
      return
    const at = (field: string) => ['targets', i, field]
    // EB3c: vertical stock corners, a target of their own on the stock top
    if (t.corners.isSome()) {
      issues.push(...cornerIssues(e, t, i, rest, features, stock))
      return
    }
    // rule edgeFinished: one break per edge (another edge break, a hole's own chamfer, a chamfer);
    // EB3b: a stock outline's sides overlap as loops do
    const same = (o: {
      edgeOf: string
      edgeSide: Option<EdgeSide>
      loops: Option<readonly number[]>
      sides: Option<readonly number[]>
      at?: EdgeRunAt
    }) =>
      o.edgeOf === t.edgeOf &&
      sameSide(o.edgeSide, t.edgeSide) &&
      overlap(o.loops, t.loops) &&
      overlap(o.sides, t.sides) &&
      sharesRun(o.at, t.at)
    // EB5: a Clones source's edge breaks every copy too; a copy already broken (a chamfer of that
    // copy only, or another edge break's) refuses it, whichever wall of a groove (a mirrored copy
    // swaps them); a copy's edge is refused while this edge break has its source's
    const copies = cloneCopies(t.edgeOf, rest)
    const onCopy = (o: Chamfer) =>
      copies.some(
        (c) =>
          c.op.id === o.edgeOf &&
          o.on === copyFace(face, c, t.edgeOf, rest) &&
          overlap(o.loops, t.loops),
      )
    const copyOf = (u: EdgeBreakTarget) =>
      cloneCopies(u.edgeOf, rest).some((c) => c.op.id === t.edgeOf) && overlap(u.loops, t.loops)
    const finished = (name: string) => {
      const other = rest.find(
        (o): o is Chamfer =>
          o.kind === 'chamfer' && ownerOf(o) !== e.id && ((o.on === face && same(o)) || onCopy(o)),
      )
      const copied = (u: EdgeBreakTarget) =>
        copyOf(u) || (copies.some((c) => c.op.id === u.edgeOf) && overlap(u.loops, t.loops))
      const twin = e.targets.findIndex(
        (u, k) => (k < i && same(u) && targetFace(u, e.on) === face) || (k !== i && copied(u)),
      )
      if (other !== undefined || twin >= 0)
        issues.push({
          path: at('edgeOf'),
          rule: 'edgeFinished',
          message:
            other !== undefined
              ? `${name}'s edge is already broken by ${breakerName(other, features)}`
              : `${name}'s edge is already target ${twin + 1} of this chamfer`,
          params: { edgeOf: t.edgeOf },
        })
    }
    // EB3b: a stock face's outline: on that face, no groove side, no loops
    if (isStockEdgeId(t.edgeOf)) {
      const name = stockFaceName(t.edgeOf)
      if (t.edgeSide.isSome() || t.loops.isSome())
        issues.push({
          path: at(t.edgeSide.isSome() ? 'edgeSide' : 'loops'),
          rule: t.edgeSide.isSome() ? 'chamferSide' : 'chamferLoops',
          message: `${name}'s outline has sides (sides 0–3), no loops or side that stays`,
          params: { edgeOf: t.edgeOf },
        })
      else if (t.sides.unwrapOr([]).some((k) => k > 3) || t.sideCount.isSome())
        issues.push({
          path: at(t.sideCount.isSome() ? 'sideCount' : 'sides'),
          rule: 'chamferSides',
          message: `${name}'s outline has the sides 0–3 (front, right, back, left)`,
          params: { edgeOf: t.edgeOf },
        })
      else if (face !== t.edgeOf)
        issues.push({
          path: t.on.isSome() ? at('on') : ['on'],
          rule: 'edgeBreakFace',
          message: `${name}'s outline is not on ${face}`,
          params: { edgeOf: t.edgeOf, target: i, faces: [t.edgeOf] },
        })
      else finished(name)
      return
    }
    const edge = rest.find((o) => o.id === t.edgeOf)
    if (edge === undefined) {
      issues.push({
        path: at('edgeOf'),
        rule: 'edgeBreakTarget',
        message: 'no such operation in the part',
        params: { edgeOf: t.edgeOf },
      })
      return
    }
    const kind = chamferEdgeKind(edge)
    const refuse = (field: string, rule: string, message: string) =>
      issues.push({ path: at(field), rule, message, params: { edgeOf: t.edgeOf } })
    if (kind === undefined)
      return refuse(
        'edgeOf',
        'chamferEdge',
        `${edge.name} has no edge to chamfer: a drilling, pocket, profile or Line`,
      )
    if (kind === 'wall' && t.edgeSide.isNone())
      return refuse('edgeSide', 'chamferSide', 'pick the side that stays')
    if (kind !== 'wall' && t.edgeSide.isSome())
      return refuse('edgeSide', 'chamferSide', 'only a groove (a Line, a profile on) has a side')
    // EB3d: single sides of one cut loop (a pocket's rim, a profile's outline) on its own face
    if (t.sides.isSome() && kind !== 'loop')
      return refuse(
        'sides',
        'chamferSides',
        `${edge.name}'s edge has no sides: a stock outline, a pocket's rim or a profile's outline`,
      )
    if (kind !== 'loop' && t.loops.isSome())
      return refuse('loops', 'chamferLoops', `${edge.name}'s edge has one loop`)
    if (t.sides.isSome()) {
      if (t.loops.unwrapOr([]).length !== 1)
        return refuse('loops', 'chamferSidesLoop', 'single sides belong to one loop: give it')
      if (face !== edge.on)
        return refuse(
          'sides',
          'chamferSides',
          `single sides of ${edge.name}'s bottom edge are not supported yet: break the whole loop`,
        )
      if (t.sideCount.isNone())
        return refuse('sideCount', 'chamferSideCount', "give the loop's element count")
      const count = t.sideCount.unwrap()
      if (t.sides.unwrap().some((k) => k >= count))
        return refuse('sides', 'chamferSides', `${edge.name}'s loop has the sides 0–${count - 1}`)
    }
    // EB6: a fillet rounds a pocket's or a profile's edge (not yet a drilling's or a groove's)
    if (e.form === 'fillet' && !filletEdge(t.edgeOf, rest))
      return refuse(
        'edgeOf',
        'filletEdge',
        `${edge.name}'s edge cannot be rounded yet: a fillet rounds a pocket's, a profile's or a stock face's edge`,
      )
    if (!edgeBreakFaces(edge, rest).includes(face)) {
      issues.push({
        path: t.on.isSome() ? at('on') : ['on'],
        rule: 'edgeBreakFace',
        message: `${edge.name}'s edge is not on ${face}`,
        params: { edgeOf: t.edgeOf, target: i, faces: edgeBreakFaces(edge, rest) },
      })
      return
    }
    finished(edge.name)
  })
  return issues
}

const sameQ = (a: Quantity | undefined, b: Quantity | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.exact.equals(b.exact)

/**
 * EB3c: the refusals of a corners target (rule `edgeBreakCorners`): on `stock.top` only, without
 * sides, loops or a groove side; on the edge break's face (`edgeBreakFace`); a setback (width, a
 * fillet's radius) under half the stock's narrower side, so two corners of one side never meet;
 * a corner another edge break (or this one's other target) cuts already (`edgeFinished`).
 */
function cornerIssues(
  e: EdgeBreak,
  t: EdgeBreakTarget,
  i: number,
  rest: readonly Operation[],
  features: readonly LoadedFeature[],
  stock: Stock | undefined,
): Issue[] {
  const at = (field: string) => ['targets', i, field]
  const corners = t.corners.unwrap()
  const refuse = (field: string, rule: string, message: string, params = {}): Issue[] => [
    { path: at(field), rule, message, params: { edgeOf: t.edgeOf, ...params } },
  ]
  if (t.edgeOf !== 'stock.top')
    return refuse('edgeOf', 'edgeBreakCorners', 'vertical corners are cut from stock.top')
  if (t.sides.isSome() || t.loops.isSome() || t.edgeSide.isSome() || t.sideCount.isSome())
    return refuse(
      'corners',
      'edgeBreakCorners',
      'vertical corners are a target of their own: no sides, loops or side that stays',
    )
  if (targetFace(t, e.on) !== t.edgeOf)
    return [
      {
        path: ['on'],
        rule: 'edgeBreakFace',
        message: `Stock top's corners are not on ${targetFace(t, e.on)}`,
        params: { edgeOf: t.edgeOf, target: i, faces: [t.edgeOf] },
      },
    ]
  const size = e.form === 'fillet' && e.radius !== undefined ? e.radius : e.width
  if (stock !== undefined) {
    const max = Math.min(stock.length.canonical, stock.width.canonical) / 2
    if (!(size.canonical < max))
      return [
        {
          path: [e.form === 'fillet' ? 'radius' : 'width'],
          rule: 'edgeBreakCorners',
          message: `a corner's ${e.form === 'fillet' ? 'radius' : 'width'} must be under half the stock's narrower side (${max} mm)`,
          params: { edgeOf: t.edgeOf, target: i, max },
        },
      ]
  }
  const name = (k: number) => STOCK_CORNER_NAMES[k] ?? `corner ${k + 1}`
  const other = rest.find(
    (o) =>
      o.kind === 'pocket' &&
      o.stockCorner !== undefined &&
      ownerOf(o) !== e.id &&
      corners.includes(o.stockCorner.corner),
  )
  if (other !== undefined && other.kind === 'pocket')
    return refuse(
      'corners',
      'edgeFinished',
      `Stock top's ${name(other.stockCorner!.corner)} corner is already broken by ${breakerName(other, features)}`,
    )
  const twin = e.targets.findIndex(
    (u, k) => k < i && u.corners.isSome() && u.corners.unwrap().some((c) => corners.includes(c)),
  )
  if (twin >= 0)
    return refuse(
      'corners',
      'edgeFinished',
      `Stock top's corners are already target ${twin + 1} of this chamfer`,
    )
  return []
}

/** EB7: the default names of the two forms ("Chamfer 2", "Fillet 1"). */
const FORM_LABEL: Readonly<Record<EdgeBreakForm, string>> = { chamfer: 'Chamfer', fillet: 'Fillet' }

/**
 * EB7: a fillet's default name, "Fillet <n>", n one past the highest "Fillet <k>" of the part's
 * features (a chamfer keeps the kind's "Chamfer <id number>").
 */
function filletName(features: readonly LoadedFeature[], except?: string): string {
  const taken = features
    .filter((x) => x.feature.id !== except)
    .map((x) => /^Fillet (\d+)$/.exec(x.feature.name)?.[1])
    .filter((x): x is string => x !== undefined)
    .map(Number)
  return `${FORM_LABEL.fillet} ${Math.max(0, ...taken) + 1}`
}

/**
 * EB7: the name after a form switch: a default name of the old form ("Chamfer 3") becomes the new
 * form's ("Fillet 1", "Chamfer 3" back by its id number); a name the user gave stays.
 */
function switchedName(
  prev: EdgeBreak,
  form: EdgeBreakForm,
  features: readonly LoadedFeature[],
): string {
  if (!new RegExp(`^${FORM_LABEL[prev.form]} \\d+$`).test(prev.name)) return prev.name
  if (form === 'fillet') return filletName(features, prev.id)
  return `${FORM_LABEL.chamfer} ${prev.id.replace(/^\D+/, '')}`
}

const spec: FeatureCommandSpec<typeof params, EdgeBreak> = {
  ...edgeBreakSpec,
  params,
  required: [],
  addSummary: 'Add a chamfer or fillet: one size on edges.',
  onSchema: SurfaceIdSchema.describe(
    "Default the first edge's face; a bottom edge: the opposite stock face",
  ),
  // the target item is listed once, on the add (tools/list budget)
  updateParams: { targets: listedAs('array', 'design.edgeBreak.add targets') },
  defaultOn(args, prev, ops, stock, frame) {
    const targets = args['targets'] as readonly TargetArg[] | undefined
    // an update keeps its face, unless an empty edge break gets its first edges
    if (prev !== undefined && prev.targets.length > 0) return undefined
    return edgeFace(targets?.[0], ops, stock, frame)
  },
  defaultName: (args, { features }) => (args.form === 'fillet' ? filletName(features) : undefined),
  /** Fields not given keep their previous value (add: the chamfer's defaults). */
  build(a: Args, prev, { f, id, name: given, on, features, before, stock, frame }): EdgeBreak {
    const form = a.form ?? prev?.form ?? 'chamfer'
    const name =
      prev !== undefined && given === prev.name && prev.form !== form
        ? switchedName(prev, form, features)
        : given
    // EB6: the fillet's radius (kept by a chamfer that had one, so a switch back keeps it)
    const radius =
      form === 'fillet' || a.radius !== undefined || prev?.radius !== undefined
        ? f.pick('radius', 'length', a.radius, prev?.radius, 'filletRadius')
        : undefined
    const angle = f.pick('angle', 'angle', a.angle, prev?.angle, 'chamferAngle')
    const levelFrom = a.levelFrom === null ? undefined : (a.levelFrom ?? prev?.levelFrom)
    const width = (): Quantity => {
      if (a.width !== undefined && a.depth !== undefined)
        return f.issue('depth', 'notWithWidth', 'give width or depth, not both')
      if (a.depth !== undefined) {
        const depth = f.q('depth', 'length', a.depth)
        if (depth === undefined || angle === undefined) return depth
        return chamferWidthOfDepth(depth, angle, f.units)
      }
      return f.pick('width', 'length', a.width, prev?.width, 'chamferWidth')
    }
    return {
      id,
      kind: 'edgeBreak',
      name,
      on,
      form,
      width: width(),
      angle,
      cornerLift: a.cornerLift ?? prev?.cornerLift ?? false,
      ...(radius === undefined ? {} : { radius }),
      // DF668: On (null clears: each edge's real height)
      ...(levelFrom === undefined ? {} : { levelFrom }),
      targets: withFaces(
        targetsOf(a.targets, prev?.targets ?? [], (edgeOf) => {
          const edge = before.find((o) => o.id === edgeOf)
          return edge === undefined ? undefined : f.cutLoopCounts(edge)
        }),
        on,
        before,
        stock,
        frame,
      ),
    }
  },
  /**
   * The command's refusals, then the place: after the last target's unit (a feature's span
   * whole); a new edge break at the end, a changed one where it is unless a target is later.
   */
  arrange(e, ops, prev, features, _shapes, stock) {
    const block =
      prev === undefined ? { start: ops.length, end: ops.length } : featureBlock(ops, e.id)
    const rest = [...ops.slice(0, block.start), ...ops.slice(block.end)]
    const issues = targetIssues(e, prev, rest, features, stock)
    if (issues.length > 0) return invalid(issues, 'design.edgeBreak')
    if (prev === undefined) return Ok({ ops, start: block.start, end: block.end })
    // DF684: a span holding this edge break (a Clones whose source it is in) is not a unit to
    // move past: it stays in that source, after its targets there
    const own = new Set(ops.slice(block.start, block.end).map((o) => o.id))
    const holding = (lf: LoadedFeature) =>
      (lf.spec.nested?.(lf.feature, ops) ?? []).some((id) => own.has(id))
    // the innermost Clones holding it (an outer one nests the inner one's source too)
    const held = features
      .filter(holding)
      .map((lf) => ({ lf, n: lf.spec.nested!(lf.feature, ops).length }))
      .sort((a, b) => a.n - b.n)
      .map((h) => h.lf)
    const units = spanUnits(
      rest,
      features.filter((lf) => !holding(lf)),
    )
    let after = 0
    const late: Issue[] = []
    for (const [i, t] of e.targets.entries()) {
      const k = rest.findIndex((o) => o.id === t.edgeOf)
      if (k < 0) continue
      let end = k + 1
      while (units[k] !== undefined && end < rest.length && units[end] === units[k]) end++
      after = Math.max(after, end)
      // an edge after the source it is in would take it out of that Clones (and every copy
      // would break the same outside edge again)
      if (end > block.start && held.length > 0)
        late.push({
          path: ['targets', i, 'edgeOf'],
          rule: 'edgeBreakInClones',
          message: `${e.name} is in the source of ${held[0]!.feature.name}; take it out of that source to break an edge after it`,
          params: { edgeOf: t.edgeOf, clonesId: held[0]!.feature.id },
        })
    }
    if (late.length > 0) return invalid(late, 'design.edgeBreak')
    if (after <= block.start) return Ok({ ops, start: block.start, end: block.end })
    const owned = ops.slice(block.start, block.end)
    const moved = [...rest.slice(0, after), ...owned, ...rest.slice(after)]
    return Ok({ ops: moved, start: after, end: after + owned.length })
  },
}

export const EDGE_BREAK_COMMANDS = featureKindCommands(spec).unwrap()

// ── follow ─────────────────────────────────────────────────────────────────────────────────

const WHERE = 'design.edgeBreakFollow'

/**
 * Every part this command changed with an edge break whose owned chamfers are no longer its
 * expansion (an operation moved before or after it, an edit no `settle` saw) re-expanded and
 * checked (proposal-edge-finishes.md § Targets and staying valid).
 */
export function followAllEdgeBreaks(
  draft: Draft<ProjectDoc>,
  ctx: CommandContext,
): AppResult<void> {
  for (const id of Object.keys(draft.parts)) {
    const part = draft.parts[id]!
    if (!(part.features ?? []).some((f) => f.kind === 'edgeBreak')) continue
    if (isFrozenRecord(baseOf(part))) continue
    // following: a block whose roles no longer match is what this hook repairs
    const loaded = loadPart(draft as ProjectDoc, id, WHERE, true)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const followed = followEdgeBreaks(
      l.part.operations,
      l.features,
      l.dto.shapes ?? [],
      l.stock,
      ctx.services.region2d,
    )
    if (followed.isErr()) return Err(followed.unwrapErr().withContext(WHERE))
    if (followed.unwrap() === l.part.operations) continue
    const settled = settle(
      followed.unwrap(),
      l.stock,
      undefined,
      false,
      WHERE,
      shapeEnv(l, ctx.services.region2d),
      l.part.operations,
    )
    if (settled.isErr()) return settled
    writeOperations(draft, id, settled.unwrap())
  }
  return Ok(undefined)
}

/** After every document command (commands.md#document-hooks). */
export const edgeBreakFollowHook: DocumentHook = {
  name: WHERE,
  after: (draft, _command, ctx) => followAllEdgeBreaks(draft, ctx),
}
