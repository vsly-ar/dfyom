/**
 * The overcut check of a setup's program in the plan: what it measures (`overcutInput`) from the
 * program's toolpaths, the plan's evaluated part and what is already cut, who asks for it when,
 * and what the plan says of the answer (`overcutFindings`).
 * Doc: docs/architecture/stock-model.md#overcut-check
 *
 * Headless.
 */
import { stockGeometry } from '../library/stock'
import { AppError } from '../../shared/errors/app-error'
import type { Services } from '../commands/context'
import { sizeGive, wallGive } from '../design/cut-size'
import type { PartFrame } from '../design/operation'
import { loadPart } from '../design/load'
import { isOldFramed, isOldSplit } from '../design/split/source'
import { planeFacedBefore } from '../design/surfaces'
import { lineCutter } from '../design/tool-choice'
import type { Region2dPort } from '../geometry/2d/port'
import type { PartEvaluation } from '../geometry/evaluate'
import { grooveWidth, lineMaxDepth } from '../geometry/line'
import { faceFrame } from '../geometry/face'
import {
  isLoopChamfer,
  loopChamferTabGap,
  outlinesPart,
  type OperationGeometry,
  type Vec3,
} from '../geometry/model'
import { surfaceParts } from '../geometry/surface-shape'
import type { ProjectDoc } from '../project/document'
import { Rational } from '../quantity/rational'
import {
  OVERCUT_SIDE,
  type Overcut,
  type OvercutFrame,
  type OvercutInput,
  type OvercutResult,
} from '../stock/overcut'
import type { ToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import { cutterOf } from '../toolpath/line'
import type { Toolpath, ToolpathTool } from '../toolpath/model'
import { simulateTilt, type SimulateSetup } from '../toolpath/simulate'
import type { PlanWarning } from './checks'
import { planSizeAdjustment } from './fits'
import { asCutStamps, type AsCutStamp } from './in-process-stock'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { currentSetup, currentSetupTravel, type CurrentSetup } from './material-check'
import { bevelOvercutFindings } from './left-out'
import { misplacedCopyFindings } from './misplaced-copies'
import type { OvercutAsk, OvercutState } from './overcut-service'
import { loadPlan, planGeometryInput, type LoadedPlan } from './plan'
import { partIndexOf } from './plan-parts'
import type { PlanDTO, SetupDTO } from './plan.dto'
import { currentSetupLinks } from './setup-links'
import { aidsWithoutWaste } from './tiling'

/**
 * How far plan operation `id` cuts its walls into the nominal design on purpose (mm): a fit's
 * limits and size adjustment (docs/modes/fits.md).
 */
export function fitGive(plan: LoadedPlan, id: string): number {
  const op = plan.operations.find((o) => o.id === id)
  if (op === undefined) return 0
  const adjustment = planSizeAdjustment(plan, op) ?? Rational.ZERO
  const { shapes } = plan.part
  return Math.max(
    0,
    ...op.designOperationIds.map((d) => {
      const o = plan.part.operations.find((x) => x.id === d)
      if (o?.kind === 'pocket') return wallGive(o.shape, shapes, adjustment, true)
      if (o?.kind === 'profile') return wallGive(o.shape, shapes, adjustment, o.side !== 'outside')
      if (o?.kind === 'drilling') return sizeGive([o.diameter], adjustment, true)
      return 0
    }),
  )
}

/** How far an operation cuts into the design on purpose (mm). */
const giveOf = (plan: LoadedPlan, input: PlanOperationInput): OvercutInput['give'][number] => ({
  side: fitGive(plan, input.planOperationId),
  // a decorative pass cuts its pattern into the floor
  depth: input.decor?.params.depthMax ?? 0,
})

/** One toolpath of the program with the tool that cuts it. */
export interface ProgramCut {
  readonly input: PlanOperationInput
  readonly tool: ToolpathTool
  readonly toolpath: Toolpath
}

/** The setup as the simulation takes it, from an operation's input (its resolved frame). */
export function simulatedSetup(
  setup: PlanOperationInput['setup'],
  toolpaths: SimulateSetup['toolpaths'],
): SimulateSetup {
  return {
    direction: setup.direction,
    rotation: setup.rotation,
    ...(setup.zero === undefined ? {} : { zero: setup.zero }),
    ...(setup.tilt === undefined ? {} : { tilt: simulateTilt(setup.tilt) }),
    toolpaths,
  }
}

/** The tab each triangle lies on, from 1 (0: none): material beside the part that holds it. */
function tabTriangles(part: PartEvaluation): Uint16Array {
  const tabs = new Map<string, number>()
  const of = part.surfaces.map((s) => {
    const { owner, role } = surfaceParts(s)
    const tab = /^tab\[\d+\]/.exec(role)?.[0]
    if (tab === undefined) return 0
    const key = `${owner}.${tab}`
    if (!tabs.has(key)) tabs.set(key, tabs.size + 1)
    return tabs.get(key)!
  })
  return Uint16Array.from(part.triangleSurface, (s) => of[s] ?? 0)
}

/** A part frame's place in the stock (absent `at` = centred). */
function placed(frame: PartFrame, stock: LoadedPlan['stock']): OvercutFrame {
  const size = frame.size.map((q) => q.canonical)
  const at = (k: 0 | 1, whole: number): number => frame.at?.[k].canonical ?? (whole - size[k]!) / 2
  const min = [at(0, stock.length.canonical), at(1, stock.width.canonical)] as const
  return { min, max: [min[0] + size[0]!, min[1] + size[1]!] }
}

/** The cutter of the tool a Line has in the design; undefined for one without (and no Line). */
function designCutter(plan: LoadedPlan, id: string): ReturnType<typeof lineCutter> | undefined {
  const op = plan.part.operations.find((o) => o.id === id)
  if (op?.kind !== 'line' || op.tool.isNone()) return undefined
  return lineCutter(op, Object.fromEntries(plan.dto.snapshots.map((s) => [s.id, s])))
}

/**
 * A plan's evaluated part draws each Line's groove with the default cutter, whatever tool the
 * design chose (docs/modes/plan-v0.2.md#a-v-bit-of-another-angle-df1404): the groove may be as wide
 * as the design's own tool makes it, or without one as the plan's tool does.
 */
function grooveGive(
  plan: LoadedPlan,
  id: string,
  tool: ToolpathTool,
  operations: readonly OperationGeometry[],
  give: { readonly side: number; readonly depth: number },
): { readonly side: number; readonly depth: number } {
  const own = plan.operations.find((o) => o.id === id)?.designOperationIds ?? []
  let { side, depth } = give
  for (const g of operations) {
    // a cut or walled Line (flat) is drawn as wide as it is cut
    if (g.kind !== 'line' || g.cutter.kind === 'flat' || !own.includes(g.id)) continue
    const cutter = designCutter(plan, g.id) ?? cutterOf(tool)
    if (cutter === undefined) continue
    const deep = lineMaxDepth(g)
    side = Math.max(side, (grooveWidth(cutter, deep) - grooveWidth(g.cutter, deep)) / 2)
    // another section: no width says where its floor lies in the drawn one
    if (cutter.kind !== g.cutter.kind) depth = Math.max(depth, deep)
  }
  return { side, depth }
}

/**
 * The tapers of a bottom bevel's ends at the tabs: from the cone's rim to where the design ends it.
 * A tip run lower (`tipOffset`, DF886) lies `low` further into the air and is that much wider at the
 * face, so its rim reaches √((width + low)² − low²) along the edge.
 */
function tabTapers(
  plan: LoadedPlan,
  { planOperationId: id, strategy }: PlanOperationInput,
  operations: readonly OperationGeometry[],
): NonNullable<OvercutInput['give'][number]['rings']> {
  const { length, width, thickness } = plan.stock
  const stock = {
    length: length.canonical,
    width: width.canonical,
    thickness: thickness.canonical,
  }
  const own = plan.operations.find((o) => o.id === id)?.designOperationIds ?? []
  return operations.flatMap((op) => {
    if (!own.includes(op.id)) return []
    if (op.kind !== 'chamfer' || !isLoopChamfer(op) || op.edge.tabs === undefined) return []
    const f = faceFrame(op.direction ?? '+z', stock)
    const tip = strategy.kind === 'chamfer' ? (strategy.tipOffsetUsed ?? 0) : 0
    const low = tip * Math.tan((op.angle * Math.PI) / 360)
    const rim = Math.sqrt(op.width * (op.width + 2 * low))
    return op.edge.tabs.map((t) => {
      const gap = loopChamferTabGap(t, op.width)
      const [u, v] = t.at
      return {
        at: [0, 1, 2].map((k) => f.origin[k]! + u * f.u[k]! + v * f.v[k]!) as unknown as Vec3,
        from: gap - rim - OVERCUT_SIDE,
        to: gap - op.width / 2 + OVERCUT_SIDE,
      }
    })
  })
}

/** What `measureOvercut` takes for one setup's program. */
export function overcutInput(
  plan: LoadedPlan,
  setup: PlanOperationInput['setup'],
  program: readonly ProgramCut[],
  part: PartEvaluation,
  operations: readonly OperationGeometry[],
  before: { readonly setups: readonly SimulateSetup[]; readonly stamps: readonly AsCutStamp[] },
): OvercutInput {
  return {
    stock: stockGeometry(plan.stock),
    setup: simulatedSetup(
      setup,
      program.map(({ tool, toolpath }) => ({ tool, toolpath })),
    ),
    give: program.map(({ input, tool }) => ({
      ...grooveGive(plan, input.planOperationId, tool, operations, giveOf(plan, input)),
      rings: tabTapers(plan, input, operations),
    })),
    ...(before.setups.length === 0 && before.stamps.length === 0 ? {} : { before }),
    part: { positions: part.positions, indices: part.indices, tab: tabTriangles(part) },
    parts: (plan.parts ?? [{ frame: plan.part.frame }]).map(({ frame }, i) => ({
      ...(frame === undefined ? {} : { frame: placed(frame, plan.stock) }),
      // a plane's outline cuts nothing free (faceWaste reads face frames only)
      outlines: operations.filter(
        (o) =>
          o.kind === 'profile' &&
          outlinesPart(o) &&
          o.plane === undefined &&
          (plan.parts === undefined || partIndexOf(o.id) === i),
      ),
    })),
    others: (plan.others ?? []).flatMap(({ frame }) =>
      frame === undefined ? [] : [placed(frame, plan.stock)],
    ),
  }
}

// ── asking ──────────────────────────────────────────────────────────────────────────────────

/** Numbers for objects that are kept as long as they are the same (toolpaths, an evaluation). */
const numbers = new WeakMap<object, number>()
let next = 1
function numberOf(o: object): number {
  let n = numbers.get(o)
  if (n === undefined) numbers.set(o, (n = next++))
  return n
}

type OvercutServices = Pick<Services, 'evaluations' | 'overcut' | 'region2d' | 'toolpaths'>

/**
 * The part a plan's programs are compared with, or why there is none: a part that cannot be
 * evaluated is no clean answer (`failedFinding`, DF1482). undefined: a host that evaluates nothing.
 */
export function overcutPart(
  stored: ProjectDoc,
  planId: string,
  { evaluations }: Pick<Services, 'evaluations'>,
): PartEvaluation | 'pending' | AppError | undefined {
  const state = evaluations?.planState?.(stored, planId)
  if (state === undefined) return undefined
  if (state.status === 'pending') return 'pending'
  return (
    (state.status === 'done' ? state.evaluation : state.error) ??
    new AppError('geometry.evaluation', 'the part was not evaluated', { where: 'plan.overcut' })
  )
}

/**
 * The question whether `program` (a setup's toolpaths as exported) cuts into the part `part` of
 * plan `planId` of `stored`; `cut` are the already-cut operations of the plan with theirs.
 */
export function overcutAsk(
  stored: ProjectDoc,
  plan: LoadedPlan,
  program: readonly ProgramCut[],
  cut: readonly { readonly input: PlanOperationInput; readonly toolpath: Toolpath }[],
  part: PartEvaluation,
  port: Region2dPort | undefined,
): OvercutAsk {
  const planId = plan.dto.id
  const { setup } = program[0]!.input
  const stamps = asCutStamps(plan, port)
  const give = program.map(({ input }) => giveOf(plan, input))
  // the evaluated part and the toolpaths are the same for any tool of the design (`grooveGive`)
  const grooves = program.map(({ input }) =>
    (plan.operations.find((o) => o.id === input.planOperationId)?.designOperationIds ?? []).map(
      (id) => designCutter(plan, id) ?? null,
    ),
  )
  const setups = plan.setups.flatMap((s) => {
    const own = cut.filter((c) => c.input.setup.id === s.id)
    if (own[0] === undefined) return []
    const toolpaths = own.map(({ input, toolpath }) => ({
      tool: toolpathTool(input.tool, input.toolSnapshotId),
      toolpath,
    }))
    return [simulatedSetup(own[0].input.setup, toolpaths)]
  })
  const frames = [setup, ...cut.map((c) => c.input.setup)]
  const key = JSON.stringify([
    planId,
    // the setups' frames by their values: an edit of one keeps the toolpaths of others
    frames.map((s) => [s.id, s.direction, s.rotation, s.zero, s.tilt?.frame, s.tilt?.stock]),
    program.map((p, i) => [numberOf(p.toolpath), p.tool, give[i], grooves[i]]),
    cut.map((c) => [numberOf(c.toolpath), toolpathTool(c.input.tool, c.input.toolSnapshotId)]),
    stamps,
    numberOf(part),
    plan.dto.design.others ?? null,
  ])
  return {
    slot: `${planId}/${setup.id}`,
    key,
    input: () =>
      planGeometryInput(stored, planId, port).map((g) =>
        overcutInput(plan, setup, program, part, g.operations, { setups, stamps }),
      ),
  }
}

/**
 * The questions of the plan's setups whose toolpaths are current (`paths`: the program's, as
 * `currentSetup` gives them), or why one cannot be asked (yet); none for a setup without a program.
 */
function currentAsk(
  stored: ProjectDoc,
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  current: Pick<CurrentSetup, 'own' | 'paths'>,
  services: OvercutServices,
): OvercutAsk | 'pending' | AppError | undefined {
  const program = current.own.flatMap((input, i) => {
    const toolpath = current.paths[i]
    return toolpath === undefined || toolpath.passes.length === 0
      ? []
      : [{ input, tool: toolpathTool(input.tool, input.toolSnapshotId), toolpath }]
  })
  if (program.length === 0) return undefined
  const part = overcutPart(stored, plan.dto.id, services)
  if (part === undefined || part === 'pending' || part instanceof AppError) return part
  // one that is cut and has no toolpath now only leaves more to cut into
  const cut = inputs.flatMap((input) => {
    const toolpath = input.cut === true ? services.toolpaths?.get(input.inputHash) : undefined
    return toolpath === undefined ? [] : [{ input, toolpath }]
  })
  return overcutAsk(stored, plan, program, cut, part, services.region2d)
}

/** What Plan's findings say of a setup: they never wait (`pending`). */
export function currentOvercutFindings(
  stored: ProjectDoc,
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  setup: Pick<SetupDTO, 'id' | 'name'>,
  current: Pick<CurrentSetup, 'own' | 'paths'>,
  services: OvercutServices,
): PlanWarning[] {
  const { overcut } = services
  const old = oldSplitFindings(stored, plan.dto, setup)
  if (overcut === undefined) return old
  return [...old, ...comparedFindings(stored, plan, inputs, setup, current, services, overcut)]
}

function comparedFindings(
  stored: ProjectDoc,
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  setup: Pick<SetupDTO, 'id' | 'name'>,
  current: Pick<CurrentSetup, 'own' | 'paths'>,
  services: OvercutServices,
  overcut: NonNullable<OvercutServices['overcut']>,
): PlanWarning[] {
  const ask = currentAsk(stored, plan, inputs, current, services)
  if (ask === undefined) return []
  if (ask instanceof AppError) return [failedFinding(setup, ask, true)]
  const state: OvercutState = ask === 'pending' ? { state: 'pending' } : overcut.peek(ask)
  if (state.state === 'pending') return [pendingFinding(setup)]
  if (state.state === 'failed') return [failedFinding(setup, state.error)]
  return overcutFindings(
    setup,
    programOf(current),
    state.value,
    overcutHints(plan, setup.id, services),
  )
}

/** What the findings can say to do about an operation's overcut beyond the usual. */
export interface OvercutHints {
  /** Tile aids whose overlap has no waste to move into (DF1440). */
  readonly noWaste: ReadonlySet<string>
  /** The Lines standing on a user plane that is not faced before them (DF1439). */
  readonly unfaced: ReadonlyMap<string, UnfacedPlane>
}
interface UnfacedPlane {
  /** The plane's id and name. */
  readonly id: string
  readonly name: string
  /** The design operation a facing goes before, where the design can be edited from this plan. */
  readonly before?: string
}

export const overcutHints = (
  plan: LoadedPlan,
  setupId: string,
  { region2d }: Pick<Services, 'region2d'>,
): OvercutHints => {
  const setup = plan.setups.find((s) => s.id === setupId)
  const { operations, planes } = plan.part
  const unfaced = new Map<string, UnfacedPlane>()
  // a draft follows its design; the operations of several parts are not one design's
  const follows = plan.dto.status === 'draft' && plan.parts === undefined
  for (const p of setup?.operations ?? []) {
    const index = operations.findIndex((o) => p.designOperationIds.includes(o.id))
    const op = operations[index]
    // a flat end mill cuts the stock above the plane as wide as the groove
    if (op?.kind !== 'line' || (designCutter(plan, op.id) ?? lineCutter(op)).kind === 'flat')
      continue
    const plane = planes?.find((x) => x.id === op.on)
    if (plane !== undefined && !planeFacedBefore(plane.id, index, operations))
      unfaced.set(p.id, {
        id: plane.id,
        name: plane.name,
        // the first one standing on it: one facing for them all
        ...(follows ? { before: operations.find((o) => o.on === plane.id)!.id } : {}),
      })
  }
  return {
    noWaste: setup === undefined ? new Set() : aidsWithoutWaste(plan, setup, region2d),
    unfaced,
  }
}

const programOf = (current: Pick<CurrentSetup, 'own' | 'paths'>): PlanOperationInput[] =>
  current.own.filter((_, i) => (current.paths[i]?.passes.length ?? 0) > 0)

/**
 * The end of a generation: the same for every setup whose toolpaths are current, waited for, so
 * the findings are there when the job is done. 'aborted': the job was.
 */
export async function overcutsOfPlan(
  stored: ProjectDoc,
  doc: ProjectDoc,
  planId: string,
  toolpaths: ToolpathCache,
  services: OvercutServices,
  signal: AbortSignal,
  progress: (label: string) => void,
): Promise<PlanWarning[] | 'aborted'> {
  const { overcut, region2d } = services
  if (overcut === undefined) return []
  const loaded = loadPlan(doc, planId, 'plan.overcut')
  const inputs = planOperationInputs(doc, planId, undefined, region2d)
  if (loaded.isErr() || inputs.isErr()) return []
  const plan = loaded.unwrap()
  const all = inputs.unwrap()
  const out: PlanWarning[] = []
  for (const setup of plan.setups) {
    // from the documents alone, so also of a setup without toolpaths or for the laser only
    out.push(...misplacedCopyFindings(stored, plan.dto.id, setup, region2d))
    out.push(...bevelOvercutFindings(stored, plan.dto.id, setup, services))
    const current = programSetup(plan, all, toolpaths, setup, region2d)
    if (current === undefined) continue
    out.push(...oldSplitFindings(stored, plan.dto, setup))
    const ask = currentAsk(stored, plan, all, current, services)
    if (ask === undefined) continue
    // an edit of the part meanwhile: the list asks for the new one
    if (ask === 'pending') return signal.aborted ? 'aborted' : out
    if (ask instanceof AppError) {
      out.push(failedFinding(setup, ask, true))
      continue
    }
    progress(`Comparing with the design: ${setup.name}`)
    const r = await overcut.wait(ask, signal)
    if (signal.aborted) return 'aborted'
    if (r.isErr() && r.unwrapErr().code === 'op.aborted') continue
    out.push(
      ...(r.isErr()
        ? [failedFinding(setup, r.unwrapErr())]
        : overcutFindings(
            setup,
            programOf(current),
            r.unwrap(),
            overcutHints(plan, setup.id, services),
          )),
    )
  }
  return out
}

/** A setup with its program's toolpaths, links included; undefined until they are current. */
export function programSetup(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  port: Region2dPort | undefined,
): CurrentSetup | undefined {
  const travel = currentSetupTravel(plan, inputs, toolpaths, setup, port)
  const links = currentSetupLinks(inputs, toolpaths, setup, plan.stock, plan.machine, travel)
  return currentSetup(plan, inputs, toolpaths, setup, links, port)
}

// ── findings ────────────────────────────────────────────────────────────────────────────────

const mm = (x: number): string => x.toFixed(2)
const round = (x: number): number => Math.round(x * 1000) / 1000

const pendingFinding = (setup: Pick<SetupDTO, 'id' | 'name'>): PlanWarning => ({
  code: 'plan.overcut',
  severity: 'info',
  message: `${setup.name}: its program is still being compared with the design`,
  rule: 'pending',
  params: { setupId: setup.id },
})

/**
 * A check that could not be made stops the program as an overcut does (`isOvercut`): nobody knows
 * that there is none. `part`: because the part cannot be evaluated.
 */
export const failedFinding = (
  setup: Pick<SetupDTO, 'id' | 'name'>,
  error: AppError,
  part = false,
): PlanWarning => ({
  code: 'plan.overcut',
  severity: 'error',
  message: `${setup.name}: its program could not be compared with the design, so an overcut would not be seen: ${part ? 'the part cannot be evaluated: ' : ''}${error.message}`,
  rule: 'failed',
  params: { setupId: setup.id, error: error.message, ...(part ? { part: 1 } : {}) },
})

/**
 * A plan of a piece that an old split of a framed part made: its holes are where the design does
 * not have them, and the comparison cannot see it (the piece is what the plan cuts). So it stops
 * the program as an overcut does. Also the copy a plan kept after the pieces were remade.
 * Doc: docs/modes/split-parts.md#old-splits-of-a-framed-part
 */
export function oldSplitFindings(
  doc: ProjectDoc,
  plan: Pick<PlanDTO, 'design'>,
  setup: Pick<SetupDTO, 'id' | 'name'>,
): PlanWarning[] {
  const piece = plan.design.part
  const from = piece.derivedFrom
  const source = from && Object.hasOwn(doc.parts, from.partId) ? doc.parts[from.partId] : undefined
  if (from === undefined || source?.split === undefined) return []
  const remade = source.split.remade === true
  const wrong = remade
    ? from.remade !== true
    : isOldSplit(source.split) && loadPart(doc, source.id, 'plan.overcut').mapOr(false, isOldFramed)
  if (!wrong) return []
  return [
    {
      code: 'plan.overcut',
      severity: 'error',
      message: `${setup.name}: the holes of ${piece.name} are in the wrong place, the lines of its split were measured from the stock and not from the part: ${remade ? 'update the plan from the design' : `remake the pieces of ${source.name} (design.split.remake) and update the plan`}`,
      rule: 'oldSplit',
      params: { setupId: setup.id, piece: piece.name, source: source.name, remade: remade ? 1 : 0 },
    },
  ]
}

const RULES = { part: 'part', tab: 'tab', other: 'otherPart' } as const
const WHAT = {
  part: 'the part',
  tab: 'a tab',
  other: 'another part on this stock',
} as const

/**
 * One error per operation and kind, at its deepest place: how far it cuts in there, and where in
 * the setup's work coordinates. `program[i]` is the operation of toolpath `i`; `hints`
 * (`overcutHints`) name another next step than the usual.
 */
export function overcutFindings(
  setup: Pick<SetupDTO, 'id' | 'name'>,
  program: readonly Pick<PlanOperationInput, 'planOperationId' | 'aid'>[],
  { overcuts }: OvercutResult,
  hints?: OvercutHints,
): PlanWarning[] {
  const groups = new Map<string, Overcut[]>()
  for (const o of overcuts) {
    const key = `${program[o.toolpath]!.planOperationId} ${o.into ?? 'part'}`
    groups.set(key, [...(groups.get(key) ?? []), o])
  }
  return [...groups.values()].map((places): PlanWarning => {
    // the place that takes most: a strip along a wall is as deep as the wall, not as bad
    const worst = places.reduce((a, b) => (reach(b) > reach(a) ? b : a))
    const kind = worst.into ?? 'part'
    const [x, y, z] = worst.at
    const wall = worst.width < worst.depth
    const how = wall
      ? `about ${mm(reach(worst))} mm into a wall of ${WHAT[kind]}, over ${mm(worst.depth)} mm of its height`
      : `${mm(worst.depth)} mm too deep into ${WHAT[kind]}`
    const operation = program[worst.toolpath]!
    const aid = operation.aid !== undefined
    const stuck = hints?.noWaste.has(operation.planOperationId) === true
    const plane = kind === 'part' ? hints?.unfaced.get(operation.planOperationId) : undefined
    const next = aid
      ? stuck
        ? 'there is no waste here, leave a border round the part or face it off'
        : 'move it into the waste'
      : plane !== undefined
        ? `face ${plane.name} before it (design facing on ${plane.id}, depth 0), its tool widens the stock left above the plane`
        : 'change its tool or passes and generate again'
    const more = places.length > 1 ? ` (${places.length} places, this is the worst)` : ''
    return {
      code: 'plan.overcut',
      severity: 'error',
      message: `cuts ${how} at X ${mm(x)} Y ${mm(y)} Z ${mm(z)} in ${setup.name}${more}: ${next}`,
      planOperationId: operation.planOperationId,
      rule: RULES[kind],
      params: {
        setupId: setup.id,
        into: round(reach(worst)),
        depth: round(worst.depth),
        width: round(worst.width),
        area: round(places.reduce((a, o) => a + o.area, 0)),
        x: round(x),
        y: round(y),
        z: round(z),
        count: places.length,
        wall: wall ? 1 : 0,
        aid: aid ? 1 : 0,
        ...(aid && stuck ? { noWaste: 1 } : {}),
        ...(plane === undefined
          ? {}
          : {
              planeName: plane.name,
              ...(plane.before === undefined
                ? {}
                : { facePlane: plane.id, faceBefore: plane.before }),
            }),
      },
    }
  })
}

/** How far a place reaches into the part (mm): across it when it is a strip along a wall. */
const reach = (o: Overcut): number => Math.min(o.depth, o.width)
