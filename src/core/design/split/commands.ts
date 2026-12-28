/**
 * Split parts 4a: `design.split.set` (the whole split of a source part, one folded tool), the
 * piece writer (pieces are derived part records, regenerated in the same command as any source
 * edit), the `design.splitFollow` document and apply hooks, and the read-only rule for pieces.
 * Doc: docs/modes/split-parts.md#model, docs/modes/split-parts.md#agent-api
 */
import { isDraft, original, type Draft } from 'immer'
import { z } from 'zod'
import type { Issue } from '../../../shared/errors/app-error'
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import {
  defineCommand,
  type AnyCommand,
  type ApplyHook,
  type DocumentHook,
} from '../../commands/define'
import { freshId, type CommandContext } from '../../commands/context'
import { deepEqual } from '../../library/snapshot'
import { translateRegion } from '../../geometry/2d/place'
import type { Region2dPort } from '../../geometry/2d/port'
import type { DfmWarning, Vec2 } from '../../geometry/model'
import type { SnapshotDTO } from '../../library/snapshot'
import { stockBoxOf } from '../../library/stock.dto'
import type { ProjectDoc, UnitSystem } from '../../project/document'
import { Fields, invalid, load, PartArg, Src, withWarnings, Warnings } from '../commands'
import { baseOf, isFrozenRecord } from '../frozen-memo'
import { nextIdNumber } from '../last-ids'
import { loadEnabledPart, loadPart, unknownPart, type LoadedPart } from '../load'
import { isShapeLine, type PartDTO, PartIdSchema, type SplitDTO, SPLIT_JOINTS } from '../part.dto'
import { outlineMarginSource } from '../outline-margin'
import { ShapeIdSchema } from '../shape.dto'
import { SurfaceTable } from '../surfaces'
import { requirePort } from '../shape'
import { dropUnusedToolSnapshot } from '../tool-args'
import { DfmWarningSchema } from '../warnings'
import { lengthDTO, pieceName, pieceRecord, planPieces, type PiecePlan } from './pieces'
import { splitWarnings } from './findings'
import { carryIds, matchCells, withIds, type CellsOf } from './identity'
import { layoutOf, rectRegion, type Cell } from './layout'
import { splitRefusal } from './refusals'
import { isOldFramed, isOldSplit, oldSplitIssue, splitSource } from './source'
import { derivedPartError } from './derived'
import { completeDowels } from './dowels'
import { blankValues, libraryStockOptions, resolveBlank, type ResolvedBlank } from './blanks'
import { DOWEL_DEPTH_MAX, DOWEL_DIAMETER_MAX, DOWEL_DIAMETER_MIN } from '../dowel'
import { tabsOfPiece } from './tabs'
import { hasClearance, KEY_CLEARANCE_DEFAULT, KEY_CLEARANCE_MAX } from './keys'
import { planPartIds, plansPart } from '../../plan/plan-parts'

export { derivedPartError }

/** The split id of 4a: one split per part (SP-D). */
export const SPLIT_ID = 'split1'

/** The pieces of a source part in the document, by their number. */
export function piecesOf(doc: ProjectDoc, sourceId: string): PartDTO[] {
  return Object.values(doc.parts)
    .filter((p) => p.derivedFrom?.partId === sourceId)
    .sort((a, b) => a.derivedFrom!.index - b.derivedFrom!.index)
}

/** What `design.split.set` and the follow report per piece. */
export interface PieceInfo {
  readonly partId: string
  readonly name: string
  readonly index: number
  /** Blank length, width, thickness (mm). */
  readonly blank: readonly [number, number, number]
}

export interface SplitOutcome {
  readonly pieces: readonly PieceInfo[]
  readonly removedPlans: readonly string[]
  readonly findings: readonly DfmWarning[]
}

const mmOf = (q: { exact: { num: string; den: string } }) =>
  Number(BigInt(q.exact.num)) / Number(BigInt(q.exact.den))

/** "<source> · <n>": the name a piece gets, not one the user gave it. */
const isDefaultName = (name: string): boolean => /^.* · \d+$/.test(name)

/** A kept name when the user renamed the piece; the default "<source> · <n>" follows the source. */
function keptName(prev: PartDTO | undefined, plan: PiecePlan): string {
  if (prev === undefined || isDefaultName(prev.name)) return plan.name
  return prev.name
}

/**
 * An own block snapshot with the source stock's values and the given sizes (mm), named
 * "<label> L × W × T": a piece's blank, a Test fit coupon's block.
 */
export function ownBlock(
  sourceStock: SnapshotDTO,
  size: { readonly length: number; readonly width: number; readonly thickness: number },
  label: string,
  id: string,
  takenAt: string,
  units: UnitSystem,
): SnapshotDTO {
  const { libraryItemId: _, ...base } = sourceStock as SnapshotDTO & { libraryItemId?: string }
  const values = base.values as Extract<SnapshotDTO['values'], { kind: 'stock' }>
  const fmt = (mm: number) => +mm.toFixed(3)
  return {
    ...base,
    id,
    takenAt,
    values: {
      ...values,
      name: `${label} ${fmt(size.length)} × ${fmt(size.width)} × ${fmt(size.thickness)}`,
      length: lengthDTO(size.length, units),
      width: lengthDTO(size.width, units),
      thickness: lengthDTO(size.thickness, units),
    },
  } as SnapshotDTO
}

/**
 * Removes pieces (and their plans, blank snapshots and unused tool snapshots). Plans need
 * `confirm`; an `inUse` plan refuses (as `design.part.remove`).
 */
function removePieces(
  draft: Draft<ProjectDoc>,
  pieces: readonly PartDTO[],
  confirm: boolean,
  where: string,
): AppResult<string[]> {
  const ids = new Set(pieces.map((p) => p.id))
  const plans = Object.values(draft.plans).filter((p) => planPartIds(p).some((id) => ids.has(id)))
  const inUse = plans.find((p) => p.status === 'inUse')
  if (inUse !== undefined)
    return invalid(
      [
        {
          path: ['split'],
          rule: 'planInUse',
          message: `plan ${inUse.name} is in use; archive it first`,
        },
      ],
      where,
    )
  if (plans.length > 0 && !confirm) {
    const names = pieces.filter((p) => plans.some((q) => plansPart(q, p.id)))
    return fail(
      'input.malformed',
      `${names.map((p) => p.name).join(', ')} ha${names.length === 1 ? 's' : 've'} ${plans.length} plan(s); pass confirm: true to remove them with the piece(s)`,
      {
        issues: [
          {
            path: ['confirm'],
            rule: 'pieceHasPlans',
            message: `removing the piece(s) removes ${plans.length} plan(s); pass confirm: true`,
            params: { pieces: names.map((p) => p.id), plans: plans.map((p) => p.id) },
          },
        ],
        where,
      },
    )
  }
  for (const p of pieces) {
    const tools = new Set(
      p.operations.flatMap((o) => (o.tool?.kind === 'specific' ? [o.tool.snapshotId] : [])),
    )
    delete draft.parts[p.id]
    if (!Object.values(draft.parts).some((q) => q.stock === p.stock))
      delete draft.snapshots[p.stock]
    for (const id of tools) dropUnusedToolSnapshot(draft, id)
  }
  for (const p of plans) delete draft.plans[p.id]
  return Ok(plans.map((p) => p.id))
}

/**
 * The cells before this command: from the document before it, whose pieces are in step with their
 * source. Where they are not (an old split of a framed part), and for a part that this command
 * split, the stored pieces' own.
 */
function cellsBefore(
  draft: Draft<ProjectDoc>,
  sourceId: string,
  port: Region2dPort,
  where: string,
): AppResult<CellsOf | 'unchanged'> {
  const doc = isDraft(draft) ? (original(draft) as ProjectDoc | undefined) : undefined
  const was =
    doc !== undefined && Object.hasOwn(doc.parts, sourceId) ? doc.parts[sourceId] : undefined
  if (doc === undefined || was?.split === undefined) {
    const now = draft as ProjectDoc
    return Ok({ cells: piecesOf(now, sourceId).flatMap((p) => storedCell(now, p)) })
  }
  const now = draft.parts[sourceId]!
  if (
    baseOf(now) === was &&
    baseOf(draft.snapshots[now.stock]) === doc.snapshots[was.stock] &&
    baseOf(draft.variables) === doc.variables
  )
    return Ok('unchanged')
  const loaded = loadEnabledPart(doc, sourceId, where)
  if (loaded.isErr()) return loaded
  const l = loaded.unwrap()
  const made = layoutOf(isOldFramed(l) ? l : splitSource(l), was.split, port)
  if (made.isErr()) return made
  const { cells } = made.unwrap().layout
  // its stored pieces do not follow the source: where they are, not where they would be now
  if (isOldFramed(l))
    return Ok({
      cells: [
        ...piecesOf(doc, sourceId).flatMap((p) => storedCell(doc, p)),
        ...cells.filter((c) => was.split!.detached?.includes(c.n)),
      ],
    })
  return Ok({ cells, split: was.split })
}

/** A piece's blank as a cell of its source. */
function storedCell(doc: ProjectDoc, piece: PartDTO): Cell[] {
  const values = doc.snapshots[piece.stock]?.values
  if (values?.kind !== 'stock' || piece.offset === undefined) return []
  const [x, y, z] = piece.offset.map((q) => -mmOf(q)) as [number, number, number]
  const [length, width, thickness] = stockBoxOf(values).map(mmOf) as [number, number, number]
  const rect = { x0: x, x1: x + length, y0: y, y1: y + width }
  const region = rectRegion(rect)
  return [
    {
      n: piece.derivedFrom!.index,
      ix: 0,
      iy: 0,
      iz: 0,
      rect,
      band: { zb: z - thickness, zt: z },
      region,
      bounds: { min: [rect.x0, rect.y0], max: [rect.x1, rect.y1] },
    },
  ]
}

/** `cell` moved by `d` in X and Y. */
const movedCell = (cell: Cell, d: Vec2): Cell => ({
  ...cell,
  region: translateRegion(cell.region, d),
})

/**
 * Which piece each cell of the split is now (SP4): the numbers of the cells, and by number the
 * piece that keeps its record. Numbers are the positions until a piece has something of its own;
 * then they stay, and a new piece gets one never used. Writes `split.numbers` and `lastIds`.
 * Doc: docs/modes/split-parts.md#a-piece-keeps-its-plans
 */
function identify(
  draft: Draft<ProjectDoc>,
  sourceId: string,
  existing: readonly PartDTO[],
  now: readonly Cell[],
  before: CellsOf,
  port: Region2dPort,
): ReadonlyMap<number, PartDTO> {
  const split = draft.parts[sourceId]!.split!
  const matched = matchCells(port, before, { cells: now, split: baseOf(split) })
  const byNumber = new Map(existing.map((p) => [p.derivedFrom!.index, p]))
  const plans = Object.values(draft.plans)
  const owned =
    (split.detached ?? []).length > 0 ||
    existing.some(
      (p) =>
        !isDefaultName(p.name) ||
        p.blank?.choice !== undefined ||
        plans.some((q) => plansPart(q, p.id)),
    )
  let numbers = now.map((_, i) => i + 1)
  if (owned) {
    const was = before.cells.map((c) => c.n)
    const last = draft.lastIds?.[sourceId]?.['piece'] ?? 0
    const max = Math.max(last, ...was, ...byNumber.keys(), ...(split.numbers ?? []))
    let next = max + 1
    numbers = matched.map((c) => c?.n ?? next++)
    // a number that goes is not given again
    if (max > last && !numbers.includes(max)) {
      const lastIds = (draft.lastIds ??= {})
      lastIds[sourceId] = { ...lastIds[sourceId], piece: max }
    }
  }
  if (numbers.every((n, i) => n === i + 1)) delete split.numbers
  else if (!deepEqual(split.numbers, numbers)) split.numbers = numbers
  return new Map(
    matched.flatMap((c, i) => {
      const piece = c === undefined ? undefined : byNumber.get(c.n)
      return piece === undefined ? [] : [[numbers[i]!, piece] as const]
    }),
  )
}

/**
 * Regenerates the pieces of `sourceId` from its split (none when it has no split) in the draft:
 * a piece keeps its id, number, blank snapshot id, a renamed name, its blank choice and its
 * generated operations' tool fields (`identify`); records are written only when they change.
 * `moved`: how far the part frame's X and Y are from what the pieces were made in.
 */
export function regeneratePieces(
  draft: Draft<ProjectDoc>,
  sourceId: string,
  ctx: CommandContext,
  confirm: boolean,
  where: string,
  moved?: Vec2,
): AppResult<SplitOutcome> {
  const existing = piecesOf(draft as ProjectDoc, sourceId)
  const source = Object.hasOwn(draft.parts, sourceId) ? draft.parts[sourceId] : undefined
  if (source?.split === undefined) {
    const removed = removePieces(draft, existing, confirm, where)
    if (removed.isErr()) return removed
    return Ok({ pieces: [], removedPlans: removed.unwrap(), findings: [] })
  }
  // DF106: pieces are cut from the enabled source (disabled items are in no piece)
  const loaded = loadEnabledPart(draft as ProjectDoc, sourceId, where)
  if (loaded.isErr()) return loaded
  const port = requirePort(ctx.services.region2d, where)
  if (port.isErr()) return port
  const was = cellsBefore(draft, sourceId, port.unwrap(), where)
  if (was.isErr()) return was
  const before = was.unwrap()
  let pieceOf: ReadonlyMap<number, PartDTO>
  if (before === 'unchanged') pieceOf = new Map(existing.map((p) => [p.derivedFrom!.index, p]))
  else {
    const made = layoutOf(splitSource(loaded.unwrap()), baseOf(source.split), port.unwrap())
    if (made.isErr()) return Err(made.unwrapErr().withContext(where))
    const from =
      moved === undefined
        ? before
        : { ...before, cells: before.cells.map((c) => movedCell(c, moved)) }
    pieceOf = identify(draft, sourceId, existing, made.unwrap().layout.cells, from, port.unwrap())
  }
  const split = baseOf(source.split)
  // blanks (4c): the user's choice kept by number, else with useStocks the automatic one
  const options = libraryStockOptions(ctx.services.library)
  const material = loaded.unwrap().stock.material
  const blanks = new Map<number, ResolvedBlank>()
  const planned = planPieces(loaded.unwrap(), split, port.unwrap(), (n, need) => {
    const r = resolveBlank(
      need,
      pieceOf.get(n)?.blank?.choice,
      split.useStocks === true,
      options,
      material,
    )
    blanks.set(n, r)
    return r.size
  })
  if (planned.isErr()) return Err(planned.unwrapErr().withContext(where))
  const { pieces } = planned.unwrap()
  const kept = new Set(pieces.flatMap((p) => pieceOf.get(p.n)?.id ?? []))
  const gone = existing.filter((p) => !kept.has(p.id))
  const removed = removePieces(draft, gone, confirm, where)
  if (removed.isErr()) return removed
  const sourceStock = draft.snapshots[source.stock] as SnapshotDTO
  const units = draft.unitSystem
  const out: PieceInfo[] = []
  for (const plan of pieces) {
    const prev = pieceOf.get(plan.n)
    const partId = prev?.id ?? ctx.ids.next('part')
    const snapshotId =
      prev?.stock ?? freshId(ctx.ids, 'snapshot', (x) => Object.hasOwn(draft.snapshots, x))
    const record = pieceRecord(plan, baseOf(source), split, units)
    // generated operations keep the tool the piece's Apply chose (A4: kept per operation)
    const ops = record.operations.map((o) => {
      if (!o.id.startsWith(`${split.id}_`) || o.tool !== undefined) return o
      const before = prev?.operations.find((p) => p.id === o.id)
      if (before?.tool === undefined) return o
      return {
        ...o,
        tool: before.tool,
        ...(before.toolLocked === undefined ? {} : { toolLocked: before.toolLocked }),
      }
    })
    const resolved = blanks.get(plan.n)
    const dto: PartDTO = {
      ...record,
      operations: ops,
      id: partId,
      name: keptName(prev, plan),
      stock: snapshotId,
      ...(resolved?.record === undefined ? {} : { blank: resolved.record }),
    }
    const prevSnap = prev === undefined ? undefined : draft.snapshots[snapshotId]
    const takenAt = prevSnap?.takenAt ?? new Date(ctx.clock.now()).toISOString()
    // a library blank: the stock's values, turned; unlinked like the own block (4c)
    const snap: SnapshotDTO =
      resolved?.stock === undefined
        ? ownBlock(baseOf(sourceStock), plan.blank, 'Blank', snapshotId, takenAt, units)
        : ({
            id: snapshotId,
            kind: 'stock',
            takenAt,
            values: blankValues(resolved.stock, resolved.rotation),
          } as SnapshotDTO)
    if (prevSnap === undefined || !deepEqual(baseOf(prevSnap), snap))
      draft.snapshots[snapshotId] = snap
    // DF1640: its tabs off the joints (only vertical cuts have some along the outline)
    const tabs =
      split.lines.length === 0
        ? undefined
        : tabsOfPiece(
            { ...(draft as ProjectDoc), parts: { [partId]: dto }, snapshots: draft.snapshots },
            dto,
            planned.unwrap().layout.footprint.region,
            port.unwrap(),
          )
    if (tabs?.positions !== undefined) {
      const at = tabs.positions.map((mm) => lengthDTO(mm, units))
      dto.operations = dto.operations.map((o) =>
        o.kind === 'profile' && o.id === tabs.id ? { ...o, tabs: { ...o.tabs, positions: at } } : o,
      )
    }
    if (prev === undefined || !deepEqual(baseOf(prev), dto)) draft.parts[partId] = dto
    out.push({
      partId,
      name: dto.name,
      index: plan.n,
      blank: [plan.blank.length, plan.blank.width, plan.blank.thickness],
    })
  }
  return Ok({
    pieces: out.sort((a, b) => a.index - b.index),
    removedPlans: removed.unwrap(),
    findings: planned.unwrap().findings,
  })
}

// ── design.split.set ──────────────────────────────────────────────────────────────────────

const LineArg = z.union([
  z.object({
    axis: z.enum(['x', 'y']).describe('x: the plane x = at (runs along Y)'),
    at: Src,
  }),
  z
    .object({ shape: ShapeIdSchema })
    .describe('Along an open shape (part X, Y), edge to edge; male piece on its left'),
])

const SplitArg = z
  .object({
    lines: z.array(LineArg).max(20).optional().describe('Vertical cuts; default none'),
    levels: z
      .array(Src)
      .max(20)
      .optional()
      .describe('Horizontal cuts: part-frame z, between -thickness and 0; default none'),
    margin: Src.optional().describe('Blank margin per side; default 9 mm'),
    joint: z.enum(SPLIT_JOINTS).optional().describe("Lines' joint; default butt"),
    clearance: Src.optional().describe('Socket clearance (not butt); default 0.15 mm'),
    dowels: z
      .object({
        diameter: Src.optional().describe('Dowel Ø; default: fits'),
        depth: Src.optional().describe('Per piece; default 2.5Ø + 1 mm'),
        holes: z
          .array(z.object({ level: z.number().int().min(0), at: z.tuple([Src, Src]) }))
          .max(64)
          .optional()
          .describe('level: index in levels; at: part X, Y. Levels without holes: placed'),
      })
      .nullable()
      .optional()
      .describe('Dowels on levels; absent = butt'),
    useStocks: z.boolean().optional().describe('Pieces on library stocks; absent keeps'),
  })
  .nullable()
  .describe('Whole split; null removes it and its pieces')

export const PieceOut = z.object({
  partId: PartIdSchema,
  name: z.string(),
  index: z.number(),
  blank: z.array(z.number()).describe('Length, width, thickness (mm)'),
})

const splitSet = defineCommand({
  kind: 'document',
  name: 'design.split.set',
  summary:
    'Split a part into pieces by lines (straight or an open shape) and levels; pieces: derived parts kept in sync, each with own blank.',
  title: () => 'Split part',
  machine: false,
  args: z.object({
    ...PartArg,
    split: SplitArg,
    confirm: z.literal(true).optional().describe('Required when removed pieces have plans'),
  }),
  result: z.object({
    pieces: z.array(PieceOut),
    removedPlans: z.array(z.string()),
    findings: z.array(DfmWarningSchema).describe("The split's findings (design.split)"),
    warnings: Warnings,
  }),
  run(draft, args, ctx) {
    const where = 'design.split.set'
    const loaded = load(draft, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    if (l.dto.derivedFrom !== undefined) return derivedPartError(draft, l.dto, where)
    const target = draft.parts[args.partId]!
    if (args.split === null) delete target.split
    else {
      if (isOldFramed(l)) return invalid([oldSplitIssue(l.dto)], where)
      const refused = splitRefusal(l)
      if (refused !== undefined) return invalid([refused], where)
      const prev = baseOf(target).split
      const parsed = parseSplit(args.split, l, prev)
      if (parsed.isErr()) return Err(parsed.unwrapErr().withContext(where))
      const port = requirePort(ctx.services.region2d, where)
      if (port.isErr()) return port
      const units = draft.unitSystem
      const done = completeDowels(l, parsed.unwrap().split, port.unwrap(), parsed.unwrap(), (mm) =>
        lengthDTO(mm, units),
      )
      if (done.isErr()) return Err(done.unwrapErr().withContext(where))
      const next = carryIds(prev, done.unwrap(), (prefix) =>
        nextIdNumber(draft as ProjectDoc, args.partId, prefix),
      )
      if (!deepEqual(prev, next)) target.split = next
    }
    const r = regeneratePieces(draft, args.partId, ctx, args.confirm === true, where)
    if (r.isErr()) return r
    const after = load(draft, args.partId, where)
    if (after.isErr()) return after
    const findings = splitWarnings(draft as ProjectDoc, after.unwrap(), ctx.services)
    return withWarnings(
      {
        pieces: r.unwrap().pieces.map((p) => ({ ...p, blank: [...p.blank] })),
        removedPlans: [...r.unwrap().removedPlans],
        findings,
      },
      after.unwrap(),
      after.unwrap().part.operations,
      ctx,
      where,
    )
  },
})

/**
 * The split record from its args (lines and levels in range, distinct; margin ≥ 0; dowels in
 * range), and the dowel Ø and depth the args (or the previous dowels) fix: undefined = the
 * placement chooses the Ø, the depth defaults for it.
 */
function parseSplit(
  a: NonNullable<z.output<typeof SplitArg>>,
  l: LoadedPart,
  prev: SplitDTO | undefined,
): AppResult<{
  split: SplitDTO
  diameter: number | undefined
  depth: number | undefined
}> {
  const f = new Fields(
    l.units,
    SurfaceTable.build(l.part.operations, l.stock).resolver(0, l.variables),
  )
  // a shape line (4e) is checked with the layout (splitLinePaths): lineShape, lineEnds, lineCrossing
  const lines = (a.lines ?? []).map((line, i) =>
    'shape' in line
      ? { shape: line.shape }
      : { axis: line.axis, at: f.q(`split.lines.${i}.at`, 'length', line.at) },
  )
  const levels = (a.levels ?? []).map((s, i) => f.q(`split.levels.${i}`, 'length', s))
  const margin = f.q('split.margin', 'length', a.margin ?? outlineMarginSource(l.units))
  // keys (4b-2): the clearance given, else the previous one, else the default
  const kind = a.joint ?? 'butt'
  const clearance = hasClearance(kind)
    ? a.clearance !== undefined
      ? f.q('split.clearance', 'length', a.clearance)
      : prev?.joint.clearance === undefined
        ? f.q('split.clearance', 'length', `${KEY_CLEARANCE_DEFAULT} mm`)
        : undefined
    : undefined
  const clearanceDto =
    (clearance?.toDTO() as SplitDTO['margin'] | undefined) ??
    (hasClearance(kind) ? prev?.joint.clearance : undefined)
  // dowels: the Ø and depth given, else the previous ones (the depth while the Ø is unchanged)
  const dw = a.dowels ?? undefined
  const before = prev?.joint.dowels
  const dia =
    dw?.diameter !== undefined ? f.q('split.dowels.diameter', 'length', dw.diameter) : undefined
  const diaDto = (dia?.toDTO() as SplitDTO['margin'] | undefined) ?? before?.diameter
  const depth = dw?.depth !== undefined ? f.q('split.dowels.depth', 'length', dw.depth) : undefined
  const sameDia =
    before !== undefined && diaDto !== undefined && mmOf(before.diameter) === mmOf(diaDto)
  const depthDto =
    (depth?.toDTO() as SplitDTO['margin'] | undefined) ?? (sameDia ? before.depth : undefined)
  const holes = (dw?.holes ?? []).map((h, i) => ({
    level: h.level,
    at: [
      f.q(`split.dowels.holes.${i}.at.0`, 'length', h.at[0]),
      f.q(`split.dowels.holes.${i}.at.1`, 'length', h.at[1]),
    ] as const,
  }))
  const done = f.done()
  if (done.isErr()) return done
  // the part, which is its stock without a frame
  const { stock } = splitSource(l)
  const L = stock.length.canonical
  const W = stock.width.canonical
  const T = stock.thickness.canonical
  const issues: Issue[] = []
  const seen = new Set<string>()
  lines.forEach((line, i) => {
    if ('shape' in line) {
      if (lines.slice(0, i).some((p) => 'shape' in p && p.shape === line.shape))
        issues.push({
          path: ['split', 'lines', i, 'shape'],
          rule: 'duplicate',
          message: 'the same line twice',
        })
      return
    }
    const max = line.axis === 'x' ? L : W
    const v = line.at.canonical
    if (!(v > 0 && v < max))
      issues.push({
        path: ['split', 'lines', i, 'at'],
        rule: 'range',
        message: `must lie inside the part: between 0 and ${+max.toFixed(3)} mm`,
        params: { min: 0, max },
      })
    const key = `${line.axis}:${v}`
    if (seen.has(key))
      issues.push({
        path: ['split', 'lines', i, 'at'],
        rule: 'duplicate',
        message: 'the same line twice',
      })
    seen.add(key)
  })
  levels.forEach((q, i) => {
    const v = q.canonical
    if (!(v < 0 && v > -T))
      issues.push({
        path: ['split', 'levels', i],
        rule: 'range',
        message: `must lie inside the part: between ${-T} and 0 mm (z down from the top)`,
        params: { min: -T, max: 0 },
      })
    if (levels.slice(0, i).some((p) => p.canonical === v))
      issues.push({
        path: ['split', 'levels', i],
        rule: 'duplicate',
        message: 'the same level twice',
      })
  })
  if (margin.canonical < 0)
    issues.push({ path: ['split', 'margin'], rule: 'nonNegative', message: 'must be ≥ 0' })
  if (a.clearance !== undefined && !hasClearance(kind))
    issues.push({
      path: ['split', 'clearance'],
      rule: 'keysOnly',
      message: 'a clearance needs a keyed, finger or half-lap joint',
    })
  // half laps (4d): where an X and a Y line cross, four laps would claim one corner
  // (4e: shape lines take no half lap either; laps at crossings and on shape lines are 4f)
  if (
    kind === 'halfLap' &&
    (lines.some((x) => 'shape' in x) ||
      new Set(lines.map((x) => ('shape' in x ? 'shape' : x.axis))).size > 1)
  )
    issues.push({
      path: ['split', 'joint'],
      rule: 'lapCrossing',
      message: 'a half lap needs straight lines along one axis only (X or Y)',
    })
  if (
    clearance !== undefined &&
    !(clearance.canonical >= 0 && clearance.canonical <= KEY_CLEARANCE_MAX)
  )
    issues.push({
      path: ['split', 'clearance'],
      rule: 'range',
      message: `must be between 0 and ${KEY_CLEARANCE_MAX} mm`,
      params: { min: 0, max: KEY_CLEARANCE_MAX },
    })
  if (
    dia !== undefined &&
    !(dia.canonical >= DOWEL_DIAMETER_MIN && dia.canonical <= DOWEL_DIAMETER_MAX)
  )
    issues.push({
      path: ['split', 'dowels', 'diameter'],
      rule: 'range',
      message: `must be between ${DOWEL_DIAMETER_MIN} and ${DOWEL_DIAMETER_MAX} mm`,
      params: { min: DOWEL_DIAMETER_MIN, max: DOWEL_DIAMETER_MAX },
    })
  if (depth !== undefined && !(depth.canonical > 0 && depth.canonical <= DOWEL_DEPTH_MAX))
    issues.push({
      path: ['split', 'dowels', 'depth'],
      rule: 'range',
      message: `must be more than 0 and at most ${DOWEL_DEPTH_MAX} mm`,
      params: { min: 0, max: DOWEL_DEPTH_MAX },
    })
  holes.forEach((h, i) => {
    if (h.level >= levels.length)
      issues.push({
        path: ['split', 'dowels', 'holes', i, 'level'],
        rule: 'range',
        message: `no level ${h.level}: the split has ${levels.length}`,
        params: { min: 0, max: levels.length - 1 },
      })
  })
  if (issues.length > 0) return invalid(issues, 'design.split.set')
  const D = (q: { toDTO(): unknown }) => q.toDTO() as SplitDTO['margin']
  const lineDto = (x: (typeof lines)[number]): SplitDTO['lines'][number] =>
    'shape' in x ? { shape: x.shape } : { axis: x.axis, at: D(x.at) }
  const dowels =
    dw === undefined
      ? undefined
      : {
          // placeholders until completeDowels fixes them (the given ones are kept)
          diameter: diaDto ?? D(margin),
          depth: depthDto ?? D(margin),
          holes: holes.map((h) => ({
            level: h.level,
            at: [D(h.at[0]), D(h.at[1])] as [SplitDTO['margin'], SplitDTO['margin']],
          })),
        }
  return Ok({
    split: {
      id: SPLIT_ID,
      lines: lines.map(lineDto),
      levels: levels.map(D),
      margin: D(margin),
      joint: {
        kind,
        ...(clearanceDto === undefined ? {} : { clearance: clearanceDto }),
        ...(dowels === undefined ? {} : { dowels }),
      },
      ...((a.useStocks ?? prev?.useStocks === true) ? { useStocks: true as const } : {}),
      // detached pieces (4d) are kept by number while the lines and levels stay
      ...(prev?.detached !== undefined && sameCuts(prev, lines.map(lineDto), levels.map(D))
        ? { detached: prev.detached }
        : {}),
      ...(prev?.numbers === undefined ? {} : { numbers: prev.numbers }),
      ...(prev?.remade === undefined ? {} : { remade: prev.remade }),
    },
    diameter: diaDto === undefined ? undefined : mmOf(diaDto),
    depth: depthDto === undefined ? undefined : mmOf(depthDto),
  })
}

/** The same lines and levels (by value), so piece numbers still mean the same cells. */
function sameCuts(
  prev: SplitDTO,
  lines: readonly SplitDTO['lines'][number][],
  levels: readonly SplitDTO['margin'][],
): boolean {
  return (
    prev.lines.length === lines.length &&
    prev.lines.every((l, i) => {
      const n = lines[i]!
      if (isShapeLine(l) || isShapeLine(n))
        return isShapeLine(l) && isShapeLine(n) && l.shape === n.shape
      return l.axis === n.axis && mmOf(l.at) === mmOf(n.at)
    }) &&
    prev.levels.length === levels.length &&
    prev.levels.every((z, i) => mmOf(z) === mmOf(levels[i]!))
  )
}

// ── follow ────────────────────────────────────────────────────────────────────────────────

/**
 * Design commands a piece takes: its name and blank (split-parts.md § Source and pieces, 4c) and
 * Detach (4d).
 */
function allowedOnPiece(name: string, args: Record<string, unknown>): boolean {
  if (name === 'design.part.update')
    return Object.keys(args).every(
      (k) =>
        k === 'partId' ||
        k === 'name' ||
        k === 'blank' ||
        k === 'detach' ||
        k === 'expectedRevision',
    )
  return false
}

/**
 * `design.part.update { blank }` on a piece (4c): a chosen library stock that does not hold the
 * piece is refused (`blankTooSmall`), after the regeneration resolved it.
 */
function checkChosenBlank(
  draft: Draft<ProjectDoc>,
  command: { readonly name: string; readonly args: unknown } | undefined,
): AppResult<void> {
  if (command?.name !== 'design.part.update') return Ok(undefined)
  const args = (command.args ?? {}) as Record<string, unknown>
  const blank = args['blank'] as { stockLibraryItemId?: string } | string | undefined
  if (typeof blank !== 'object' || blank.stockLibraryItemId === undefined) return Ok(undefined)
  const id = args['partId'] as string
  const piece = Object.hasOwn(draft.parts, id) ? draft.parts[id] : undefined
  if (piece?.blank?.libraryItemId === blank.stockLibraryItemId) return Ok(undefined)
  return fail('input.malformed', 'the chosen stock does not hold the piece', {
    issues: [
      {
        path: ['blank', 'stockLibraryItemId'],
        rule: 'blankTooSmall',
        message: `the stock does not hold ${piece?.name ?? id} with its margins`,
      },
    ],
    where: 'design.part.update',
  })
}

/**
 * An edit may not make a split part one that cannot be split (refusals.ts). One that already was
 * so (a project from before the refusal) keeps its pieces and stays editable; `splitWarnings`
 * says it.
 */
function newlyRefused(draft: Draft<ProjectDoc>, id: string, where: string): AppResult<void> {
  const now = loadPart(draft as ProjectDoc, id, where)
  if (now.isErr()) return now
  const refused = splitRefusal(now.unwrap())
  if (refused === undefined) return Ok(undefined)
  const doc = isDraft(draft) ? (original(draft) as ProjectDoc | undefined) : undefined
  if (doc !== undefined && Object.hasOwn(doc.parts, id) && doc.parts[id]!.split !== undefined) {
    const before = loadPart(doc, id, where)
    if (before.isOk() && splitRefusal(before.unwrap())?.rule === refused.rule) return Ok(undefined)
  }
  return invalid(
    [
      {
        ...refused,
        message: `${refused.message}, or remove its split`,
        params: { ...refused.params, split: true },
      },
    ],
    where,
  )
}

/** Was the split of part `id` an old one of a framed part before this command? */
function wasOldFramed(draft: Draft<ProjectDoc>, id: string, where: string): AppResult<boolean> {
  const doc = isDraft(draft) ? (original(draft) as ProjectDoc | undefined) : undefined
  if (doc === undefined || !Object.hasOwn(doc.parts, id)) return Ok(false)
  return isOldSplit(doc.parts[id]!.split) ? loadPart(doc, id, where).map(isOldFramed) : Ok(false)
}

/**
 * An old split (no ids) in this command: that of a framed part keeps its stored pieces (true). One
 * whose part gets a frame now is measured from the part from here on, and one whose part loses its
 * frame has one corner to measure from again: they get their ids, the latter's pieces are `remade`.
 * Doc: docs/modes/split-parts.md#old-splits-of-a-framed-part
 */
function oldSplitKept(draft: Draft<ProjectDoc>, id: string, where: string): AppResult<boolean> {
  const part = draft.parts[id]!
  if (!isOldSplit(part.split)) return Ok(false)
  const was = wasOldFramed(draft, id, where)
  const now = loadPart(draft as ProjectDoc, id, where).map(isOldFramed)
  if (was.isErr()) return was
  if (now.isErr()) return now
  if (was.unwrap() && now.unwrap()) return Ok(true)
  if (was.unwrap() || now.unwrap())
    part.split = {
      ...withIds(baseOf(part.split)),
      ...(was.unwrap() ? { remade: true as const } : {}),
    }
  return Ok(false)
}

/**
 * Regenerates the pieces of every split source whose record or stock this command changed (an
 * unchanged source is a committed document's frozen record); removes orphan pieces. `refuse`:
 * a design command on a piece fails (`derivedPart`).
 */
export function followSplits(
  draft: Draft<ProjectDoc>,
  ctx: CommandContext,
  command: { readonly name: string; readonly args: unknown } | undefined,
): AppResult<void> {
  const where = 'design.splitFollow'
  if (command !== undefined && command.name.startsWith('design.')) {
    const args = (command.args ?? {}) as Record<string, unknown>
    const partId = typeof args['partId'] === 'string' ? args['partId'] : undefined
    const base = Object.hasOwn(draft.parts, partId ?? '') ? draft.parts[partId!] : undefined
    // a part the command removed is looked up in the document before it
    const piece = base ?? undefined
    if (piece?.derivedFrom !== undefined && !allowedOnPiece(command.name, args))
      return derivedPartError(
        draft,
        piece,
        command.name,
        typeof args['operationId'] === 'string' ? args['operationId'] : undefined,
      )
  }
  // a piece this command changed (its blank choice, 4c) regenerates its source
  const touched = new Set(
    Object.values(draft.parts).flatMap((p) =>
      p.derivedFrom !== undefined && !isFrozenRecord(baseOf(p)) ? [p.derivedFrom.partId] : [],
    ),
  )
  for (const id of Object.keys(draft.parts)) {
    const part = draft.parts[id]
    // a piece that went with its source's change
    if (part === undefined) continue
    if (part.derivedFrom !== undefined) {
      const src = Object.hasOwn(draft.parts, part.derivedFrom.partId)
        ? draft.parts[part.derivedFrom.partId]
        : undefined
      if (src?.split === undefined) {
        const r = regeneratePieces(draft, part.derivedFrom.partId, ctx, true, where)
        if (r.isErr()) return r
      }
      continue
    }
    if (part.split === undefined) continue
    const record = baseOf(part)
    const stock = Object.hasOwn(draft.snapshots, part.stock)
      ? baseOf(draft.snapshots[part.stock])
      : undefined
    if (isFrozenRecord(record) && isFrozenRecord(stock) && !touched.has(id)) continue
    const blocked = newlyRefused(draft, id, where)
    if (blocked.isErr()) return blocked
    const kept = oldSplitKept(draft, id, where)
    if (kept.isErr()) return kept
    if (kept.unwrap()) continue
    const r = regeneratePieces(draft, id, ctx, false, where)
    if (r.isErr()) return r
  }
  return checkChosenBlank(draft, command)
}

export const splitFollowHook: DocumentHook = {
  name: 'design.splitFollow',
  after: (draft, command, ctx) =>
    // these made the pieces themselves
    command.name === 'design.split.set' || command.name === 'design.split.remake'
      ? Ok(undefined)
      : followSplits(draft, ctx, command),
}

/** After the tool choice on Apply: mapped operations take their source's chosen tool. */
export const splitFollowApply: ApplyHook = {
  name: 'design.splitFollow',
  apply: (draft, _pending, ctx) => {
    for (const id of Object.keys(draft.parts)) {
      if (draft.parts[id]!.split === undefined) continue
      const kept = oldSplitKept(draft, id, 'design.splitFollow')
      if (kept.isErr()) return kept
      if (kept.unwrap()) continue
      const r = regeneratePieces(draft, id, ctx, false, 'design.splitFollow')
      if (r.isErr()) return r
    }
    return Ok({})
  },
}

export { pieceName, mmOf, unknownPart, loadPart }

export const SPLIT_COMMANDS: readonly AnyCommand[] = [splitSet]
