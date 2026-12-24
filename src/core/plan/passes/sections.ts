/**
 * Passes as the unit of machining (Plan workbench PW7): a setup's machining order is the order of
 * its `passes`, so an operation's passes may be apart (every pocket roughed, then every wall
 * finished). The program is cut in **sections**: consecutive passes of one plan operation. An
 * operation whose passes are together is one section cut from its whole toolpath, so a plan in
 * the default order exports exactly as before; an operation whose passes are apart is cut in
 * several sections, each the toolpath's passes of its pass types (`sectionToolpath`), entered and
 * left at the clearance height like an operation of its own.
 * Doc: docs/plans/proposal-plan-workbench.md#ripple-passes-as-the-unit-of-machining
 */
import type { OperationKind } from '../../design/part.dto'
import type { Machine } from '../../library/machine'
import type { Move, Pass, Toolpath } from '../../toolpath/model'
import { machinePlanner } from '../../toolpath/motion-time'
import { moveEnd, toolpathStats } from '../../toolpath/stats'
import type { PassVariant } from '../labels'
import type { PlanOperationDTO, SetupDTO } from '../plan.dto'
import type { PassType } from './model'
import { orderedPasses } from './persisted'

/** A pass's name as programs and Run's Passes list read it (the dock's names, PW5). */
export const PASS_NAMES: Readonly<Record<PassType, string>> = {
  rough: 'Roughing',
  clear: 'Clearing',
  walls: 'Walls',
  floor: 'Floor',
  profile: 'Profile',
  drill: 'Drilling',
  chamfer: 'Chamfer',
  engrave: 'Engraving',
  mark: 'Witness mark',
  texture: 'Texture',
  raster: 'Decorative raster',
  crosshatch: 'Crosshatch',
  spiral: 'Spiral',
  radial: 'Radial',
  perlee: 'Perlée',
  flute: 'Fluting',
  brush: 'Brushing',
  slope: 'Slope finish',
  skin: 'Skin pass',
  laserMark: 'Laser mark',
  laserLine: 'Laser line',
  laserFill: 'Laser fill',
}

/**
 * `type`'s name for an operation of `kind` (a facing's clearing pass reads "Facing"; DF1198: with
 * `slot`, the engrave pass of a Line that is cut reads "Slot").
 */
export const passName = (
  type: PassType,
  kind: OperationKind | undefined,
  variant?: PassVariant,
): string =>
  type === 'clear' && kind === 'facing'
    ? 'Facing'
    : type === 'engrave' && variant === 'slot'
      ? 'Slot'
      : PASS_NAMES[type]

/** One pass of a section: the setup's pass id and its type. */
export interface SectionPass {
  readonly id: string
  readonly type: PassType
}

/** Consecutive passes of one plan operation in a setup's machining order. */
export interface MachiningSection {
  readonly planOperationId: string
  /** Its passes in order (the enabled and the switched-off ones). */
  readonly passes: readonly SectionPass[]
  /** Whether it is the operation's only section: cut from its whole toolpath. */
  readonly whole: boolean
}

/**
 * The sections of `setup` in machining order: its passes' order, consecutive passes of one
 * operation together. An operation with no pass in the setup (a tile copy: its passes are tile
 * 1's; or none at all) is one whole section at its place in the operations' order. A shared pass
 * (PW8) cuts its targets one after the other at its place, each target's part in that target's
 * section (one tool run: the targets share the pass's tool), so it continues the section of the
 * operation cut just before it and starts the next target's.
 * `splitAt` (a pass id): that pass starts a section of its own (a resume at a pass, PW7).
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
 */
export function machiningSections(setup: SetupDTO, splitAt?: string): MachiningSection[] {
  const ops = setup.operations.map((o) => o.id)
  const known = new Set(ops)
  const groups: { op: string; passes: SectionPass[] }[] = []
  for (const p of orderedPasses(setup))
    for (const t of p.targets) {
      if (!known.has(t.op)) continue
      const last = groups.at(-1)
      if (last !== undefined && last.op === t.op && p.id !== splitAt)
        last.passes.push({ id: p.id, type: p.type })
      else groups.push({ op: t.op, passes: [{ id: p.id, type: p.type }] })
    }
  // operations without passes here: whole, before the first group of a later operation
  const rank = new Map(ops.map((id, i) => [id, i]))
  const grouped = new Set(groups.map((g) => g.op))
  const loose = ops.filter((id) => !grouped.has(id))
  const out: { op: string; passes: SectionPass[] }[] = []
  for (const g of groups) {
    while (loose.length > 0 && rank.get(loose[0]!)! < rank.get(g.op)!)
      out.push({ op: loose.shift()!, passes: [] })
    out.push(g)
  }
  for (const id of loose) out.push({ op: id, passes: [] })
  const count = new Map<string, number>()
  for (const g of out) count.set(g.op, (count.get(g.op) ?? 0) + 1)
  return out.map((g) => ({
    planOperationId: g.op,
    passes: g.passes,
    whole: count.get(g.op) === 1,
  }))
}

/**
 * Whether `sections` cut each operation of `setup` whole in the operations' order: the program
 * is then the operations' own (no section is cut out of a toolpath).
 */
export function wholeOperations(
  setup: Pick<SetupDTO, 'operations'>,
  sections: readonly MachiningSection[],
): boolean {
  return (
    sections.length === setup.operations.length &&
    sections.every((s, i) => s.whole && s.planOperationId === setup.operations[i]!.id)
  )
}

/**
 * The setup's plan operations in machining order, one entry per section (an operation whose
 * passes are apart appears once per section): what tool runs and tool changes are counted over.
 */
export function sectionOperations(setup: SetupDTO): PlanOperationDTO[] {
  const byId = new Map(setup.operations.map((o) => [o.id, o]))
  return machiningSections(setup).flatMap((s) => {
    const op = byId.get(s.planOperationId)
    return op === undefined ? [] : [op]
  })
}

/**
 * The toolpath of `section`: the whole toolpath for a whole section; otherwise the toolpath's
 * passes of the section's pass types (a pass tagged with no type follows the pass before it),
 * each pass whose neighbour in the toolpath is left out entered from and left to the clearance
 * height (the toolpath's first move, a horizontal rapid at clearance) straight up and down, so a
 * section starts and ends as a toolpath does. Stats are recomputed with the machine's rates.
 * Every pass keeps its derived `passId` (the pass type).
 */
export function sectionToolpath(
  tp: Toolpath,
  section: Pick<MachiningSection, 'passes' | 'whole'>,
  machine?: Machine,
): Toolpath {
  if (section.whole) return tp
  const types = new Set<string>(section.passes.map((p) => p.type))
  const keep: boolean[] = []
  let previous = false
  for (const p of tp.passes) {
    const k: boolean = p.passId === undefined ? previous : types.has(p.passId)
    keep.push(k)
    previous = k
  }
  if (keep.every((k) => k)) return tp
  const top = clearanceOf(tp)
  const passes: Pass[] = []
  tp.passes.forEach((p, i) => {
    if (!keep[i]) return
    let moves = [...p.moves]
    if (i > 0 && !keep[i - 1]) moves = enter(moves, top)
    if (i < tp.passes.length - 1 && !keep[i + 1]) moves = leave(moves, top)
    passes.push({ ...p, moves })
  })
  const rates =
    machine === undefined
      ? undefined
      : ([
          machine.maxFeedRate.x.canonical,
          machine.maxFeedRate.y.canonical,
          machine.maxFeedRate.z.canonical,
        ] as const)
  const planner = machine === undefined ? undefined : machinePlanner(machine)
  return { ...tp, passes, stats: toolpathStats(passes, rates, planner) }
}

/** By toolpath: the pass types it holds (toolpaths are never changed in place). */
const typesOf = new WeakMap<Toolpath, ReadonlySet<string>>()

function cutTypes(tp: Toolpath): ReadonlySet<string> {
  const known = typesOf.get(tp)
  if (known !== undefined) return known
  const types = new Set(tp.passes.flatMap((p) => (p.passId === undefined ? [] : [p.passId])))
  typesOf.set(tp, types)
  return types
}

/**
 * DF1160: which of an operation's `passes` (in machining order) `tp` cuts nothing with, by id: the
 * walls of a sloped pocket whose slope finish takes them. Only after a pass that cuts, so the
 * operation keeps its first place in the program and its tool its number. None in a toolpath that
 * names no pass types. The program writes no section for them and Run lists none.
 * Doc: docs/modes/sloped-floor.md#walls-only-at-walls-df1152
 */
export function idlePasses(
  tp: Toolpath,
  passes: readonly { readonly id: string; readonly type: string }[],
): ReadonlySet<string> {
  const types = cutTypes(tp)
  const idle = new Set<string>()
  let cuts = false
  for (const p of passes)
    if (types.has(p.type)) cuts = true
    else if (cuts) idle.add(p.id)
  return idle
}

/** DF1160: whether section `i` of `sections` cuts nothing of its operation's toolpath. */
export function idleSection(
  sections: readonly MachiningSection[],
  i: number,
  tp: Toolpath,
): boolean {
  const s = sections[i]!
  if (s.whole || s.passes.length === 0) return false
  const own = sections.flatMap((x) => (x.planOperationId === s.planOperationId ? x.passes : []))
  const idle = idlePasses(tp, own)
  return s.passes.every((p) => idle.has(p.id))
}

/** The toolpath's clearance height: its first move's Z (a rapid at clearance), else its top. */
function clearanceOf(tp: Toolpath): number {
  const first = tp.passes[0]?.moves[0]
  if (first?.kind === 'rapid') return first.to[2]
  let top = -Infinity
  for (const p of tp.passes)
    for (const m of p.moves) top = Math.max(top, m.kind === 'drill' ? m.retract : m.to[2])
  return top
}

/** A pass entered from the clearance height: over its first point, then down as it starts. */
function enter(moves: Move[], top: number): Move[] {
  const m = moves[0]
  if (m === undefined) return moves
  if (m.kind === 'drill')
    return [{ kind: 'rapid', to: [m.at[0], m.at[1], top], role: 'traverse' }, ...moves]
  if (m.kind !== 'rapid') return moves
  const over: Move = { kind: 'rapid', to: [m.to[0], m.to[1], top], role: 'traverse' }
  return m.to[2] >= top - 1e-9
    ? moves
    : [over, { ...m, role: m.role === 'traverse' ? 'approach' : m.role }, ...moves.slice(1)]
}

/** A pass left to the clearance height straight up from its last point. */
function leave(moves: Move[], top: number): Move[] {
  const m = moves.at(-1)
  if (m === undefined) return moves
  const end = moveEnd(m)
  return end[2] >= top - 1e-9
    ? moves
    : [...moves, { kind: 'rapid', to: [end[0], end[1], top], role: 'retract' }]
}

/**
 * The plan operation of a pass id (`<planOperationId>.<type>`, PW1; plan record ids hold no dot):
 * Run's rows per pass name their operation by it.
 */
export function passOperation(passId: string): string {
  const k = passId.lastIndexOf('.')
  return k < 0 ? passId : passId.slice(0, k)
}

/**
 * Each pass type's share of `tp`'s estimated time (Run's Passes list before a run, PW7): the
 * toolpath's `estimatedSeconds` split by the feed time of each type's passes (a pass tagged with
 * no type follows the pass before it, as `sectionToolpath`). The stored stats are per toolpath,
 * not per pass, and the machine's planner is not at hand in the renderer, so this is a share, not
 * a timing of its own; the shares add up to the toolpath's time. Empty when nothing is fed.
 */
export function passSeconds(tp: Toolpath): Map<string, number> {
  const groups = new Map<string, Pass[]>()
  let previous: string | undefined
  for (const p of tp.passes) {
    const type = p.passId ?? previous
    previous = type
    if (type === undefined) continue
    groups.set(type, [...(groups.get(type) ?? []), p])
  }
  const feed = new Map([...groups].map(([type, ps]) => [type, toolpathStats(ps).estimatedSeconds]))
  const total = [...feed.values()].reduce((a, b) => a + b, 0)
  if (total <= 0) return new Map()
  return new Map([...feed].map(([type, s]) => [type, (s / total) * tp.stats.estimatedSeconds]))
}
