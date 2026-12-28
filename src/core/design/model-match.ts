/**
 * Whether a part still is the reference model it was made from: the compare of the design with its
 * model, as one finding in Design (`dfm.modelDiffers`) and in Plan (`plan.modelDiffers`). Which
 * models count, which differences do, when it runs and how it is dismissed:
 * docs/modes/reference-model.md#match-with-the-model
 *
 * Headless.
 */
import { collect, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { Services } from '../commands/context'
import {
  createKeptAnswers,
  type KeptAnswers,
  type KeptAsk,
  type KeptState,
} from '../commands/kept-answers'
import { faceFrame, toPartFrame, type StockSize } from '../geometry/face'
import type { DfmWarning, OperationGeometry } from '../geometry/model'
import type { PlanWarning } from '../plan/checks'
import { findingScope, nameToken, splitDismissed } from '../plan/finding-key'
import { planPartIds, plansPart } from '../plan/plan-parts'
import type { PlanDTO } from '../plan/plan.dto'
import type { ProjectDoc } from '../project/document'
import type { CompareInput } from '../workers/tasks'
import type { EvaluationService, PartEvaluationState } from './evaluation'
import { loadPart, partGeometryInput } from './load'
import type { PartDTO } from './part.dto'
import { ghostMatrix, placedBox } from './reference'
import {
  COMPARE_THRESHOLD_MM,
  cornerRadii,
  isCornerFillet,
  operationDirections,
  type ComparePiece,
  type CompareRaw,
} from './reference-compare'
import type { ReferenceDTO } from './reference.dto'
import { assetPath, storedPlacement } from './reference-find'
import { wasteLoops } from './waste-loops'

export type ModelMatchService = KeptAnswers<CompareInput, CompareRaw>

/** Answers kept (a few parts, some undo steps each). */
const MATCH_KEPT = 32
const WHERE = 'design.modelMatch'

/** The service over `run` (the compute worker's `reference.compare`). */
export const createModelMatchService = (
  run: (input: CompareInput, signal: AbortSignal) => AsyncAppResult<CompareRaw>,
): ModelMatchService => createKeptAnswers(run, MATCH_KEPT, WHERE)

type MatchServices = Pick<
  Services,
  'evaluations' | 'modelMatch' | 'project' | 'region2d' | 'workers'
>

// ── which model counts, which difference does ───────────────────────────────────────────────

/** The model's surface the part must have at least, with `MADE_VOLUME`: the part is made from it. */
const MADE_SURFACE = 1 / 3
/** What they have in common, of the smaller one's volume. */
const MADE_VOLUME = 0.5
/** What they have in common, of both together: nearly the same body whatever its surface. */
const SAME_VOLUME = 0.75
/** In height maps a wall is a cell wide: a difference must be deeper and wider than that (mm). */
const MAP_DEPTH = 0.5
const MAP_WIDTH = 2

/** Whether the part is made from the model; else the model is a guide and nothing is said. */
export function madeFrom({ stats, shared }: CompareRaw): boolean {
  const { referenceVolume: model, partVolume: part } = stats
  const common = Math.max(0, model - stats.missingVolume)
  if (!(model > 0) || !(part > 0) || common === 0) return false
  if (common / (model + part - common) >= SAME_VOLUME) return true
  return (
    shared !== undefined && shared >= MADE_SURFACE && common / Math.min(model, part) >= MADE_VOLUME
  )
}

/** Operations Recreate never makes: what they cut away beyond the model is the user's own. */
const OWN_KINDS: ReadonlySet<string> = new Set(['line', 'mark', 'surfaceFinish'])
const OWN_FEATURES: ReadonlySet<string> = new Set([
  'edgeBreak',
  'engraving',
  'joint',
  'pattern',
  'text',
])

function ownOperations(part: PartDTO): Set<string> {
  const features = new Set(
    (part.features ?? []).filter((f) => OWN_FEATURES.has(f.kind)).map((f) => f.id),
  )
  return new Set(
    part.operations
      .filter(
        (o) => OWN_KINDS.has(o.kind) || (o.featureId !== undefined && features.has(o.featureId)),
      )
      .map((o) => o.id),
  )
}

/** The corner reliefs' circles (part frame): material taken for the cutter, not for the shape. */
function reliefSpots(ops: readonly OperationGeometry[], stock: StockSize) {
  return ops.flatMap((op) => {
    if ((op.kind !== 'pocket' && op.kind !== 'profile') || op.relief?.radius === undefined)
      return []
    const frame = faceFrame(op.direction ?? '+z', stock)
    const { radius, corners } = op.relief
    return corners.map((c) => ({ at: toPartFrame(frame, [c.centre[0], c.centre[1], 0]), radius }))
  })
}

type Box = ComparePiece['bounds']

const meets = (a: Box, b: Box): boolean =>
  [0, 1, 2].every((k) => a[0][k]! <= b[1][k]! && b[0][k]! <= a[1][k]!)

/** What a part's design says of a piece of its compare. */
interface Judge {
  readonly part: PartDTO
  readonly ops: readonly OperationGeometry[]
  readonly stock: StockSize
  readonly surfaces: readonly string[]
  /** The model's box, and those of the part's other models. */
  readonly model: Box
  readonly others: readonly Box[]
}

/** The pieces that are a difference between the part and its model. Pure. */
export function countedPieces(raw: CompareRaw, j: Judge): ComparePiece[] {
  const own = ownOperations(j.part)
  const ids = new Set(j.part.operations.map((o) => o.id))
  const radii = cornerRadii(j.ops)
  const reliefs = reliefSpots(j.ops, j.stock)
  const surface = (i: number) => j.surfaces[i]
  return raw.pieces.filter((p) => {
    if (p.facet === true || isCornerFillet(p, surface, radii)) return false
    const [min, max] = p.bounds
    if (raw.method === 'heightmap') {
      const width = Math.min(max[0] - min[0], max[1] - min[1])
      if (p.maxDev < MAP_DEPTH || width < MAP_WIDTH) return false
    }
    if (p.kind === 'extra') return !j.others.some((o) => meets(p.bounds, o))
    // taken away beyond the model
    const cutBy = p.surfaces
      .map((s) => surface(s.index)?.split('.')[0])
      .filter((id): id is string => id !== undefined && ids.has(id))
    if (cutBy.length > 0 && cutBy.every((id) => own.has(id))) return false
    return !reliefs.some(
      (r) =>
        Math.hypot(max[0] - min[0], max[1] - min[1], 0) <= 4 * r.radius &&
        Math.hypot((min[0] + max[0]) / 2 - r.at[0], (min[1] + max[1]) / 2 - r.at[1]) <=
          2 * r.radius,
    )
  })
}

// ── the question ────────────────────────────────────────────────────────────────────────────

interface MatchAsk {
  readonly ref: ReferenceDTO
  readonly ask: KeptAsk<CompareInput>
  readonly judge: () => AppResult<Judge>
}

const boxOf = (ref: ReferenceDTO): AppResult<Box> =>
  storedPlacement(ref, WHERE).map((p) => {
    const { min, max } = placedBox(ref.asset.bounds, p)
    return [
      [min.x, min.y, min.z],
      [max.x, max.y, max.z],
    ]
  })

/** Whether a part can differ from a model at all: it has one, and operations. */
export function hasModel(doc: ProjectDoc, partId: string): boolean {
  return (
    Object.hasOwn(doc.parts, partId) &&
    doc.parts[partId]!.operations.length > 0 &&
    Object.values(doc.references).some((r) => r.partId === partId)
  )
}

/** The questions of a part's models, given its done evaluation. */
function asksOf(
  doc: ProjectDoc,
  partId: string,
  state: PartEvaluationState,
  services: MatchServices,
): MatchAsk[] {
  const { evaluation, inputHash } = state
  if (state.status !== 'done' || evaluation === undefined || inputHash === undefined) return []
  if (!hasModel(doc, partId)) return []
  const refs = Object.values(doc.references).filter((r) => r.partId === partId)
  return refs.map((ref) => {
    const geometry = () =>
      partGeometryInput(doc, partId, services.region2d).andThen((g) =>
        loadPart(doc, partId, WHERE).map(({ stock }) => ({
          ops: g.operations,
          stock: {
            length: stock.length.canonical,
            width: stock.width.canonical,
            thickness: stock.thickness.canonical,
          },
        })),
      )
    return {
      ref,
      ask: {
        slot: `${partId}/${ref.id}`,
        key: JSON.stringify([
          inputHash,
          ref.asset.path,
          ref.sourceUnit,
          ref.scale,
          ref.rotation,
          ref.position,
        ]),
        input: () =>
          geometry().andThen(({ ops, stock }) =>
            storedPlacement(ref, WHERE).andThen((p) =>
              assetPath({ services: services as Services }, ref, WHERE).map(
                (path): CompareInput => ({
                  path,
                  triangles: ref.asset.triangles,
                  matrix: ghostMatrix(ref.asset.bounds, p),
                  part: {
                    positions: evaluation.positions,
                    indices: evaluation.indices,
                    triangleSurface: evaluation.triangleSurface,
                  },
                  threshold: COMPARE_THRESHOLD_MM,
                  stock,
                  directions: operationDirections(ops),
                  waste: wasteLoops(ops, stock, services.region2d),
                  match: true,
                }),
              ),
            ),
          ),
      },
      judge: () =>
        geometry().andThen(({ ops, stock }) =>
          collect([ref, ...refs.filter((r) => r !== ref)].map(boxOf)).map(
            ([model, ...others]): Judge => ({
              part: doc.parts[partId]!,
              ops,
              stock,
              surfaces: evaluation.surfaces,
              model: model!,
              others,
            }),
          ),
        ),
    }
  })
}

// ── the answer ──────────────────────────────────────────────────────────────────────────────

/** How a part differs from one of its models. */
export interface ModelDifference {
  readonly partId: string
  readonly reference: Pick<ReferenceDTO, 'id' | 'name'>
  /** Largest first. */
  readonly pieces: readonly ComparePiece[]
  /** The places, for the dismissal (`params.scope`). */
  readonly scope: string
}

export interface ModelMatch {
  readonly differences: readonly ModelDifference[]
  /** `failed`: a model could not be compared, so nobody knows whether it differs. */
  readonly state: 'done' | 'pending' | 'failed'
}

const NOTHING: ModelMatch = { differences: [], state: 'done' }

/** Off the round and half millimetres (`placeToken`). */
const CELL_SHIFT = 0.37

/** A place, from the model's own corner: a model moved with its part keeps what was dismissed. */
function tokenOf(ref: ReferenceDTO, p: ComparePiece, model: Box): string {
  const cells = [0, 1, 2].flatMap((k) => [
    (p.bounds[0][k]! + p.bounds[1][k]!) / 2 - model[0][k]!,
    p.bounds[1][k]! - p.bounds[0][k]!,
  ])
  return nameToken(ref.id, p.kind, ...cells.map((v) => String(Math.floor(v + CELL_SHIFT))))
}

interface Answered {
  readonly item: MatchAsk
  readonly state: KeptState<CompareRaw>
}

function matchOf(doc: ProjectDoc, partId: string, answers: readonly Answered[]): ModelMatch {
  const pending = answers.some((a) => a.state.state === 'pending')
  const made = answers.flatMap(({ item, state }) => {
    if (state.state !== 'ready' || !madeFrom(state.value)) return []
    const judge = item.judge()
    if (judge.isErr()) return []
    const { model } = judge.unwrap()
    return [
      { item, model, off: state.value.stats, pieces: countedPieces(state.value, judge.unwrap()) },
    ]
  })
  const wrong = (m: (typeof made)[number]) => m.off.missingVolume + m.off.extraVolume
  const differences = made
    // of models over each other (two versions of a file) the part is made from the nearest one
    .filter((m) => !made.some((o) => o !== m && over(o.model, m.model) && beats(o, m)))
    .filter((m) => m.pieces.length > 0)
    .map(({ item: { ref }, model, pieces }): ModelDifference => ({
      partId,
      reference: { id: ref.id, name: ref.name },
      pieces,
      scope: findingScope(pieces.map((p) => tokenOf(ref, p, model))),
    }))
  const failed = answers.some((a) => a.state.state === 'failed')
  return { differences, state: pending ? 'pending' : failed ? 'failed' : 'done' }

  function beats(a: (typeof made)[number], b: (typeof made)[number]): boolean {
    const d = wrong(a) - wrong(b)
    return d < 0 || (d === 0 && made.indexOf(a) < made.indexOf(b))
  }
}

/** Whether two models lie over each other: over half of the smaller one's box is common. */
function over(a: Box, b: Box): boolean {
  const size = (x: Box) => [0, 1, 2].reduce((v, k) => v * (x[1][k]! - x[0][k]!), 1)
  const common = [0, 1, 2].reduce(
    (v, k) => v * Math.max(0, Math.min(a[1][k]!, b[1][k]!) - Math.max(a[0][k]!, b[0][k]!)),
    1,
  )
  return common > Math.min(size(a), size(b)) / 2
}

/** The match of a part as far as it is known; `start` begins what is not. */
export function currentModelMatch(
  doc: ProjectDoc,
  partId: string,
  services: MatchServices,
  start: boolean,
): ModelMatch {
  const { evaluations, modelMatch } = services
  if (evaluations === undefined || modelMatch === undefined || !hasModel(doc, partId))
    return NOTHING
  const state = evaluations.state(doc, partId)
  if (state.status === 'pending') return { differences: [], state: 'pending' }
  return matchOf(
    doc,
    partId,
    asksOf(doc, partId, state, services).map((item) => ({
      item,
      state: start ? modelMatch.peek(item.ask) : modelMatch.known(item.ask),
    })),
  )
}

/** The match of a part, measured where it is not known yet; an abort leaves it pending. */
export async function awaitModelMatch(
  doc: ProjectDoc,
  partId: string,
  services: MatchServices,
  signal: AbortSignal,
  evaluated?: PartEvaluationState,
): Promise<ModelMatch> {
  const { evaluations, modelMatch } = services
  if (evaluations === undefined || modelMatch === undefined || !hasModel(doc, partId))
    return NOTHING
  const state = evaluated ?? (await stateOf(evaluations, doc, partId, signal))
  const answers: Answered[] = []
  for (const item of asksOf(doc, partId, state, services)) {
    const r = await modelMatch.wait(item.ask, signal)
    if (r.isErr() && r.unwrapErr().code === 'op.aborted')
      return { differences: [], state: 'pending' }
    answers.push({
      item,
      state: r.isOk()
        ? { state: 'ready', value: r.unwrap() }
        : { state: 'failed', error: r.unwrapErr() },
    })
  }
  return matchOf(doc, partId, answers)
}

async function stateOf(
  evaluations: EvaluationService,
  doc: ProjectDoc,
  partId: string,
  signal: AbortSignal,
): Promise<PartEvaluationState> {
  const known = evaluations.state(doc, partId)
  if (known.status !== 'pending') return known
  await evaluations.evaluate(partId, signal)
  // of the document asked about: a newer edit's part is another question
  return evaluations.state(doc, partId)
}

// ── findings ────────────────────────────────────────────────────────────────────────────────

const r3 = (x: number): number => Math.round(x * 1000) / 1000

function paramsOf(d: ModelDifference) {
  const worst = d.pieces.reduce((a, b) => (b.maxDev > a.maxDev ? b : a))
  return {
    reference: d.reference.name,
    referenceId: d.reference.id,
    missing: d.pieces.filter((p) => p.kind === 'missing').length,
    extra: d.pieces.filter((p) => p.kind === 'extra').length,
    by: r3(worst.maxDev),
    x: r3(worst.at[0]),
    y: r3(worst.at[1]),
    z: r3(worst.at[2]),
    scope: d.scope,
  }
}

function messageOf(d: ModelDifference): string {
  const p = paramsOf(d)
  const n = d.pieces.length
  return `the part differs from its model ${p.reference} at ${n} place${n === 1 ? '' : 's'}, by up to ${p.by} mm (${p.missing} with material missing, ${p.extra} with material left): design.reference.compare lists them`
}

/** `operation` of a finding about the whole part. */
const WHOLE = 'stock'

const designFinding = (d: ModelDifference): DfmWarning => ({
  code: 'dfm.modelDiffers',
  severity: 'warning',
  message: messageOf(d),
  operation: WHOLE,
  params: paramsOf(d),
})

const planFinding = (d: ModelDifference): PlanWarning => ({
  code: 'plan.modelDiffers',
  severity: 'warning',
  message: messageOf(d),
  rule: 'differs',
  params: paramsOf(d),
})

/** The plans of a part, whose `dismissed` also hold Design's. */
export const plansOfPart = (doc: ProjectDoc, partId: string): PlanDTO[] =>
  Object.values(doc.plans).filter((p) => plansPart(p, partId))

/** Design's findings, those a plan of the part has dismissed apart. */
export function designModelFindings(
  doc: ProjectDoc,
  partId: string,
  match: ModelMatch,
): { active: DfmWarning[]; dismissed: DfmWarning[] } {
  const keys = plansOfPart(doc, partId).flatMap((p) => p.dismissed ?? [])
  const split = splitDismissed(match.differences.map(planFinding), keys)
  const back = (all: readonly PlanWarning[]) =>
    match.differences
      .filter((d) => all.some((w) => w.params['referenceId'] === d.reference.id))
      .map(designFinding)
  return { active: back(split.active), dismissed: back(split.dismissed) }
}

/** Plan's findings: they never wait (`pending`). */
export function planModelFindings(
  doc: ProjectDoc,
  plan: Pick<PlanDTO, 'design'>,
  services: MatchServices,
): PlanWarning[] {
  const matches = planPartIds(plan).map((id) => currentModelMatch(doc, id, services, true))
  const found = matches.flatMap((m) => m.differences.map(planFinding))
  const note = (rule: 'pending' | 'failed', message: string): PlanWarning[] =>
    matches.some((m) => m.state === rule)
      ? [{ code: 'plan.modelDiffers', severity: 'info', message, rule, params: {} }]
      : []
  return [
    ...found,
    ...note('pending', 'the part is still being compared with its model'),
    ...note('failed', 'the part could not be compared with its model'),
  ]
}

/** The differences for a job's result once measured, without what the plan has dismissed. */
export async function modelFindingsOf(
  doc: ProjectDoc,
  planId: string,
  services: MatchServices,
  signal: AbortSignal,
): Promise<PlanWarning[] | 'aborted'> {
  await awaitPlanModels(doc, planId, services, signal)
  if (signal.aborted) return 'aborted'
  const plan = Object.hasOwn(doc.plans, planId) ? doc.plans[planId] : undefined
  if (plan === undefined) return []
  const found = planModelFindings(doc, plan, services).filter((w) => w.rule === 'differs')
  return splitDismissed(found, plan.dismissed).active
}

/** Measures what `planModelFindings` needs, before a program is called ready. */
export async function awaitPlanModels(
  doc: ProjectDoc,
  planId: string,
  services: MatchServices,
  signal: AbortSignal,
): Promise<void> {
  const plan = Object.hasOwn(doc.plans, planId) ? doc.plans[planId] : undefined
  if (plan === undefined) return
  for (const id of planPartIds(plan)) await awaitModelMatch(doc, id, services, signal)
}
