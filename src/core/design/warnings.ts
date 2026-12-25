/**
 * DFM warnings of a design part: the synchronous parameter and tool checks (`parameterChecks`)
 * against the whole tool library and each operation's own tool, for `design.warning.list` and
 * every design command result. The geometry checks come from the evaluation (worker, task 2.9).
 * Doc: docs/modes/design.md#dfm-warnings-task-28-wiring, docs/modes/design-v0.2.md#dfm-with-the-tool
 */
import { None, type AppResult } from '../../shared/result'
import { parameterChecks, type DfmTool } from '../geometry/dfm'
import type { Region2dPort } from '../geometry/2d/port'
import type { DfmWarning, PartGeometryInput } from '../geometry/model'
import { DfmWarningSchema } from '../geometry/schemas'
import type { Library } from '../library/library'
import type { Stock } from '../library/stock'
import { Tool } from '../library/tool'
import type { ProjectDoc, UnitSystem } from '../project/document'
import { toGeometryInput } from './geometry-input'
import { frameFindings, neighbourFindings } from './frame-findings'
import type { Neighbour } from './shared-stock'
import { pocketSides, type PocketSides } from './open-faces'
import { workpiecePart } from './workpiece'
import { featureBlock, ownedOperationId, type LoadedFeature, type SpanGeometry } from './feature'
import type { Part } from './operation'
import { shapeFacts } from './placement'
import { lookupInDtos, resolveShape, withOffsetSources } from './shape'
import { erasedItems } from './shape-erased'
import { operationsUsingShape } from './shape-users'
import type { ShapeDTO } from './shape.dto'
import { designToolLabel } from './tool'
import { beforeSpot, dfmTool, noFittingTool, operationTools, partWaste } from './tool-choice'
import { drillingSpotFit, isSpot, spotAtWall } from './spot'
import { checkOperations } from './validate'

/** `DfmWarning` as a result schema (defined with the other boundary schemas). */
export { DfmWarningSchema }
export { dfmTool }

/** Every readable tool of the library; files that do not load are skipped. */
export function libraryTools(library: Library): DfmTool[] {
  return library
    .list('tool')
    .items.flatMap((i) => (i.values instanceof Tool ? [dfmTool(i.values)] : []))
}

/**
 * The parameter and tool warnings of a (valid) part, in operation order; specific tools of the
 * tool field resolve in `snapshots`.
 */
export function partWarnings(
  framed: Part,
  stock: Stock,
  units: UnitSystem,
  tools: readonly DfmTool[],
  snapshots: ProjectDoc['snapshots'] = {},
  region2d?: Region2dPort,
  features: readonly LoadedFeature[] = [],
  shapes: readonly ShapeDTO[] = [],
  /** PF5: the other parts on the part's shared stock (`LoadedPart.neighbours`); none: own stock. */
  neighbours: readonly Neighbour[] = [],
): AppResult<DfmWarning[]> {
  // PF1: the checks read the workpiece (stock coordinates), as the geometry; the frame's own
  // findings come first (frame-findings.ts), then the shared stock's (PF5)
  const part = workpiecePart(framed, stock)
  return toGeometryInput(part, stock, region2d, snapshots).map((input) => {
    // DF911: the pockets whose sides open on the part frame into the waste
    const sides = pocketSides(framed, stock, input, neighbours, region2d)
    return [
      ...frameFindings(framed, part, stock, input),
      ...neighbourFindings(framed, stock, input, neighbours, region2d),
      ...namedMessages(
        part.operations,
        insertInOrder(
          part.operations,
          spotWarnings(
            parameterChecks(input, {
              tools,
              unitSystem: units === 'inch' ? 'inch' : 'metric',
              operationTools: operationTools(part.operations, snapshots),
              ...(region2d !== undefined && { region2d }),
              pocketSides: sides,
            }),
            part.operations,
            input,
            operationTools(part.operations, snapshots),
          ),
          [
            ...featureWarnings(part.operations, features, stock, units, shapes, {
              operations: input.operations,
              region2d,
              framed,
            }),
            ...noToolWarnings(
              part,
              input,
              stock,
              units,
              tools,
              snapshots,
              features,
              region2d,
              sides,
            ),
            ...stockLimitWarnings(part, stock, region2d),
            ...goneItemWarnings(part.operations, shapes, region2d),
          ],
        ),
      ),
    ]
  })
}

/** The tool findings the hole rules give a drilling; a spot's and a V-bit's are `spotWarnings`'. */
const HOLE_TOOL_CODES: ReadonlySet<DfmWarning['code']> = new Set([
  'dfm.toolUnfit',
  'dfm.holeNoTool',
  'dfm.reach',
])

/**
 * DF1294: the checks with a spot's tool judged as a spot's (the geometry's rules know drills and
 * end mills only), and a V-bit on another hole told what does work.
 */
function spotWarnings(
  checked: DfmWarning[],
  operations: Part['operations'],
  input: PartGeometryInput,
  own: ReturnType<typeof operationTools>,
): DfmWarning[] {
  const replaced = new Set<string>()
  const added: DfmWarning[] = []
  input.operations.forEach((g, i) => {
    const t = own[g.id]
    if (isSpot(g)) replaced.add(g.id)
    if (t === undefined) return
    const unfit =
      drillingSpotFit(t.tool, g) ?? spotAtWall(g, t.tool, input.operations.slice(0, i), input.stock)
    if (unfit === undefined) return
    replaced.add(g.id)
    added.push({
      code: 'dfm.toolUnfit',
      severity: 'warning',
      operation: g.id,
      parameter: 'tool',
      message:
        `${g.id}: the ${t.label} does not fit: ${unfit.detail}` +
        (t.locked ? ' – unlock or pick another tool' : ''),
      params: { ...unfit.values, rule: unfit.rule, locked: t.locked, tool: t.label },
      ...(unfit.need === undefined ? {} : { suggestion: unfit.need }),
    })
  })
  if (replaced.size === 0) return checked
  return insertInOrder(
    operations,
    checked.filter((w) => !(replaced.has(w.operation) && HOLE_TOOL_CODES.has(w.code))),
    added,
  )
}

/**
 * Hardening DF590 (UX audit 3 H3): the offcuts a profile leaves loose where its slot leaves no
 * frame (`dfm.slotLeavesStock` on the same operation, DF545) are not a tab problem: tabs would
 * hold nothing. Such a `dfm.loosePiece` gets `params.noFrame` and advice to hold the offcuts down
 * or widen the stock margin, not "add tabs". Doc: docs/modes/design.md#dfm-warnings-task-28-wiring
 */
export function framelessOffcuts(
  parameter: readonly DfmWarning[],
  geometry: readonly DfmWarning[],
): DfmWarning[] {
  const frameless = new Set(
    parameter.filter((w) => w.code === 'dfm.slotLeavesStock').map((w) => w.operation),
  )
  return geometry.map((w) => {
    if (
      w.code !== 'dfm.loosePiece' ||
      w.params['offcut'] !== true ||
      w.params['cutOff'] === true ||
      !frameless.has(w.operation)
    )
      return w
    const count = typeof w.params['count'] === 'number' ? w.params['count'] : 1
    const what = count > 1 ? `${count} offcuts are` : 'an offcut is'
    return {
      ...w,
      message: `${w.operation}: ${what} not held and come${count > 1 ? '' : 's'} loose; the slot leaves no frame for tabs to hold, so screw or clamp the offcuts down or widen the stock margin past the slot`,
      params: { ...w.params, noFrame: true },
    }
  })
}

/**
 * Messages name their operation by name and id (D4, docs/modes/design-llm-first.md#dfm-in-waste):
 * a message that starts with its operation's id ("pocket1: …", "pocket1.depth: …") starts with
 * "Pocket 1 (pocket1)" instead, and the other operation a finding names in `params.by`
 * (`dfm.retainedRemoved`'s remover) reads "Pocket 2 (pocket2)" wherever its bare id stands.
 * Others are left as they are; applying it twice changes nothing.
 */
export function namedMessages(
  operations: readonly { readonly id: string; readonly name: string }[],
  warnings: readonly DfmWarning[],
): DfmWarning[] {
  const names = new Map(operations.map((o) => [o.id, o.name]))
  return warnings.map((w) => {
    const message = namedOther(names, w, namedHead(names, w))
    return message === w.message ? w : { ...w, message }
  })
}

function namedHead(names: ReadonlyMap<string, string>, w: DfmWarning): string {
  const name = names.get(w.operation)
  const next = w.message.charAt(w.operation.length)
  if (
    name === undefined ||
    name === w.operation ||
    !w.message.startsWith(w.operation) ||
    (next !== ':' && next !== '.')
  )
    return w.message
  return `${name} (${w.operation})${w.message.slice(w.operation.length)}`
}

/** Characters of an operation id: a bare id is neither led nor followed by one. */
const ID_CHAR = /[\w-]/

/** `params.by`'s bare id (not inside "(id)") as "Name (id)". */
function namedOther(names: ReadonlyMap<string, string>, w: DfmWarning, message: string): string {
  const by = w.params['by']
  if (typeof by !== 'string' || by === '') return message
  const name = names.get(by)
  if (name === undefined || name === by) return message
  let out = ''
  let from = 0
  for (let i = message.indexOf(by); i >= 0; i = message.indexOf(by, i + by.length)) {
    const before = message.charAt(i - 1)
    const after = message.charAt(i + by.length)
    if (before === '(' || ID_CHAR.test(before) || ID_CHAR.test(after)) continue
    out += `${message.slice(from, i)}${name} (${by})`
    from = i + by.length
  }
  return out + message.slice(from)
}

/**
 * `dfm.shapeItemGone` (DF1405, docs/modes/design-v0.3.md#an-item-that-is-gone-df1405): one per named
 * shape, on the first operation using it, or on the shape itself (`operation` = its id).
 */
function goneItemWarnings(
  operations: Part['operations'],
  shapes: readonly ShapeDTO[],
  region2d: Region2dPort | undefined,
): DfmWarning[] {
  if (region2d === undefined) return []
  const lookup = lookupInDtos(shapes)
  return shapes.flatMap((shape): DfmWarning[] => {
    if (shape.owner !== undefined || shape.items.every((i) => i.op === 'add')) return []
    const def = lookup(shape.id)
    if (def === undefined) return []
    const gone = resolveShape(region2d, withOffsetSources(def, lookup, new Set([shape.id])))
      .map((r) => erasedItems(region2d, r))
      .unwrapOr([])
    const [first] = gone
    if (first === undefined) return []
    const kind = (n: number) => shape.items[n]!.kind
    const label = (n: number) => `item ${n + 1} (${shape.items[n]!.op} ${kind(n)})`
    const by = first.by.map(label)
    const more = gone.length - 1
    return [
      {
        code: 'dfm.shapeItemGone',
        severity: 'warning',
        message:
          `${shape.name} (${shape.id}): nothing is left of ${label(first.item)}: ${by.join(' and ')} ` +
          `${by.length === 1 ? 'takes' : 'take'} it away; move ${label(first.item)} after ${by.length === 1 ? 'it' : 'them'}, or remove it` +
          (more === 0 ? '' : ` (${more} more item(s) are gone too)`),
        operation: operationsUsingShape({ operations, shapes }, shape.id)[0] ?? shape.id,
        // no `parameter`: no field of the operation is wrong, so inspectors list it with the rest
        params: {
          shapeId: shape.id,
          shape: shape.name,
          index: first.item,
          kind: kind(first.item),
          byIndexes: first.by,
          byKinds: first.by.map(kind),
          more,
        },
      },
    ]
  })
}

/**
 * `dfm.stockLimit` (hardening DF95, docs/modes/design.md#changing-the-stock-df95): an operation
 * limit the part's stock no longer allows (a depth below the new stock bottom, a tab as thick as
 * the stock), after the stock was changed (`design.part.update { stock }`, or from the library).
 * Commands check these limits, so a part edited only by them has none; nothing is clamped.
 * Shapes that do not load or place leave this check out (their own warnings say why).
 */
function stockLimitWarnings(
  part: Part,
  stock: Stock,
  region2d: Region2dPort | undefined,
): DfmWarning[] {
  const facts = shapeFacts(part.operations, part.shapes, region2d)
  if (facts.isErr()) return []
  const checked = checkOperations(
    part.operations,
    stock,
    undefined,
    facts.unwrap(),
    part.shapes,
    part.planes,
  )
  if (checked.isOk()) return []
  return checked.unwrapErr().issues.flatMap((issue): DfmWarning[] => {
    const [head, operation, ...rest] = issue.path
    if (head !== 'operations' || typeof operation !== 'string') return []
    const parameter = rest.join('.')
    const values = Object.fromEntries(
      Object.entries(issue.params ?? {}).filter(([, v]) =>
        ['number', 'string', 'boolean'].includes(typeof v),
      ),
    ) as Record<string, number | string | boolean>
    return [
      {
        code: 'dfm.stockLimit',
        severity: 'warning',
        message: `${operation}${parameter === '' ? '' : `.${parameter}`}: ${issue.message} (the stock changed)`,
        operation,
        ...(parameter === '' ? {} : { parameter }),
        params: { ...values, rule: issue.rule, detail: issue.message },
      },
    ]
  })
}

/**
 * `dfm.noFittingTool` (hardening DF52, design-v0.2.md § Tool choice fixes): an operation without
 * a tool that neither a library tool nor a standard generalized tool fits, so the auto choice
 * leaves it without one. `params` as `dfm.toolUnfit`'s for the smallest generalized tool tried.
 * Clones instances (read-only, they follow their source) are left out.
 */
function noToolWarnings(
  part: Part,
  input: PartGeometryInput,
  stock: Stock,
  units: UnitSystem,
  tools: readonly DfmTool[],
  snapshots: ProjectDoc['snapshots'],
  features: readonly LoadedFeature[],
  region2d: Region2dPort | undefined,
  pockets: PocketSides,
): DfmWarning[] {
  const readOnly = new Set(
    features.filter((f) => f.spec.readOnly === true).map((f) => f.feature.id),
  )
  const wasteOf = partWaste(input, region2d)
  return part.operations.flatMap((op, i): DfmWarning[] => {
    if (op.tool.isSome() || op.owner.mapOr(false, (o) => readOnly.has(o.featureId))) return []
    const waste = wasteOf(input.operations[i]!)
    const sides = pockets.get(op.id)
    // F7: a drilling under a stepped chamfer is bored by the chamfer's end mill
    const also = input.operations.filter(
      (g) => g.kind === 'chamfer' && g.stepdown !== undefined && g.edgeOf === op.id,
    )
    const why = noFittingTool(
      {
        op,
        geometry: input.operations[i]!,
        stock: input.stock,
        units,
        materialClass: stock.material.class,
        library: [],
        snapshots,
        ...(region2d !== undefined && { region2d }),
        ...(also.length > 0 && { also }),
        ...(waste !== undefined && { waste }),
        ...(sides !== undefined && { sides }),
        ...beforeSpot(input.operations, i),
      },
      tools,
    )
    if (why === undefined) return []
    const label = designToolLabel(why.tool, None)
    // DF138 F8 (X3): sharp inside corners block every end mill; name the two ways on
    const sharp =
      why.unfit.rule === 'cornerRadius' && Number(why.unfit.values['cornerRadius'] ?? 1) <= 1e-6
        ? ': round the sharp inside corners (roundInside on design_shape_import, or a corner radius on the shape) or choose a tool (design_operation_tool_set; the corners keep its radius)'
        : ''
    return [
      {
        code: 'dfm.noFittingTool',
        severity: 'warning',
        message: `${op.id}: no tool fits, not even the ${label}: ${why.unfit.detail}${sharp}`,
        operation: op.id,
        parameter: 'tool',
        params: { ...why.unfit.values, rule: why.unfit.rule, tool: label },
        ...(why.unfit.need !== undefined && { suggestion: why.unfit.need }),
      },
    ]
  })
}

/**
 * The features' own notes (`FeatureKindSpec.warnings`, e.g. `dfm.holeCustomSize`, and
 * `spanWarnings`, e.g. `dfm.cloneOutsideStock`), for features that still own operations in `ops`
 * (a removed one is skipped).
 */
function featureWarnings(
  ops: Part['operations'],
  features: readonly LoadedFeature[],
  stock: Stock,
  units: UnitSystem,
  shapes: readonly ShapeDTO[],
  geometry: SpanGeometry,
): DfmWarning[] {
  return features.flatMap(({ spec, feature }) => {
    const { start, end } = featureBlock(ops, feature.id)
    // an edge break with no edge left still says so (EBQ4)
    if (start === end && spec.mayOwnNone !== true) return []
    return [
      ...(spec.warnings?.(feature, (role) => ownedOperationId(feature.id, role)) ?? []),
      ...(spec.spanWarnings?.(feature, ops, stock, units, shapes, geometry) ?? []),
    ]
  })
}

/**
 * `extra` inserted into `warnings` (left in their order) after the last warning of an operation
 * at or before each one's operation, so a list in design order stays so.
 */
function insertInOrder(
  ops: Part['operations'],
  warnings: DfmWarning[],
  extra: DfmWarning[],
): DfmWarning[] {
  if (extra.length === 0) return warnings
  const index = new Map(ops.map((o, i) => [o.id, i]))
  const at = (w: DfmWarning) => index.get(w.operation) ?? -1
  const out = [...warnings]
  for (const w of extra) {
    let i = out.length
    while (i > 0 && at(out[i - 1]!) > at(w)) i--
    out.splice(i, 0, w)
  }
  return out
}
