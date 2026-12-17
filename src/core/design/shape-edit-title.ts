/**
 * The undo title of a `design.shape.item.update`: what the edit did, read from the item before
 * and after ("Change Segment 2 radius", "Add fillet at Segment 1", "Add Curve", "Make smooth at
 * Segment 3"), else "Edit <kind>" (hardening DF517, C19). Only the history shows it: `tools/list`
 * carries no titles (llm-api.md decision 2).
 * Doc: docs/modes/design-v0.3.md#implementation-k2 (Undo titles of item edits)
 */
import type { QuantityDTO } from '../quantity/quantity.dto'
import type { ShapeItemDTO } from './shape.dto'

type PathDTO = Extract<ShapeItemDTO, { kind: 'path' }>
type SegmentDTO = PathDTO['segments'][number]
type FilletDTO = NonNullable<PathDTO['fillets']>[number]

const KIND: Record<ShapeItemDTO['kind'], string> = {
  rectangle: 'Rectangle',
  circle: 'Circle',
  obround: 'Obround',
  polygon: 'Polygon',
  path: 'Path',
  offset: 'Offset',
}

/** Segment kinds as the segment list names them (shape messages `types`). */
const SEGMENT: Record<SegmentDTO['kind'], string> = {
  line: 'Line',
  arc: 'Arc',
  tangentArc: 'Tangent arc',
  bezier: 'Curve',
}

/** Item fields in words ("Change Rectangle corner radius"). */
const FIELD: Readonly<Record<string, string>> = {
  length: 'length',
  width: 'width',
  cornerRadius: 'corner radius',
  cornerSmooth: 'corner smoothing',
  rotation: 'rotation',
  diameter: 'diameter',
  sides: 'sides',
  across: 'size across',
  distance: 'distance',
  direction: 'direction',
  levels: 'levels',
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** The keys whose values differ between `a` and `b` (`kind` included). */
function changedKeys(a: object, b: object): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  const ra = a as Record<string, unknown>
  const rb = b as Record<string, unknown>
  return [...keys].filter((k) => !same(ra[k], rb[k]))
}

/** The title of the edit from `before` to `after` (one item); generic when it cannot tell. */
export function itemEditTitle(
  before: ShapeItemDTO | undefined,
  after: ShapeItemDTO | undefined,
): string {
  if (before === undefined || after === undefined || before.kind !== after.kind)
    return 'Edit shape item'
  const kind = KIND[before.kind]
  const changed = changedKeys(before, after)
  if (changed.length === 1 && changed[0] === 'op')
    return `Set ${kind} to ${after.op === 'subtract' ? 'Subtract' : 'Add'}`
  // FR8: a repeat added, changed or removed
  if (changed.length === 1 && changed[0] === 'repeat') {
    if (before.repeat === undefined) return `Repeat ${kind}`
    if (after.repeat === undefined) return `Remove ${kind} repeat`
    return `Change ${kind} repeat`
  }
  if (before.kind === 'path' && after.kind === 'path') return pathTitle(before, after, changed)
  if (changed.includes('round') && after.kind === 'rectangle' && after.round === true)
    return `Round ${kind} corners`
  const fields = changed.filter((k) => k !== 'round')
  if (fields.length === 1) {
    const f = fields[0]!
    if (f === 'center') return `Move ${kind}`
    const word = FIELD[f]
    if (word !== undefined) return `Change ${kind} ${word}`
  }
  return `Edit ${kind}`
}

/** "Segment 2" for vertex 2 (the end of the second segment), "Start" for vertex 0. */
const vertexName = (v: number): string => (v === 0 ? 'Start' : `Segment ${v}`)

function pathTitle(b: PathDTO, a: PathDTO, changed: readonly string[]): string {
  const generic = 'Edit Path'
  if (changed.includes('closed')) return a.closed ? 'Close Path' : 'Open Path'
  const bs = b.segments
  const as = a.segments
  if (as.length === bs.length + 1 || as.length === bs.length - 1) {
    let k = 0
    while (k < Math.min(as.length, bs.length) && same(as[k], bs[k])) k++
    return as.length > bs.length ? `Add ${SEGMENT[as[k]!.kind]}` : `Remove Segment ${k + 1}`
  }
  if (as.length !== bs.length) return generic
  const diff = bs.flatMap((s, k) => (same(s, as[k]) ? [] : [k]))
  if (changed.includes('start'))
    // a moved start carries the controls beside it (and a closed path's last end)
    return diff.every((k) => k === 0 || k === bs.length - 1) ? 'Move Start' : generic
  // Make smooth (or a control dragged smooth) drops the corner's fillet in the same edit
  const gone = [...(b.fillets ?? [])].filter(
    (f) => !(a.fillets ?? []).some((g) => g.vertex === f.vertex),
  )
  if (
    gone.length === 1 &&
    diff.length > 0 &&
    diff.every((k) => changedKeys(bs[k]!, as[k]!).every((key) => key === 'c1' || key === 'c2'))
  )
    return `Make smooth at ${vertexName(gone[0]!.vertex)}`
  if (diff.length === 1) return segmentTitle(diff[0]!, bs[diff[0]!]!, as[diff[0]!]!)
  if (diff.length === 2) {
    const n = bs.length
    const [p, q] = diff as [number, number]
    // the join between segment k and the next (a closed path's last and first too)
    const k = q === p + 1 ? p : a.closed && p === 0 && q === n - 1 ? q : undefined
    if (k === undefined) return generic
    const next = (k + 1) % n
    if (!same(bs[k]!.to, as[k]!.to)) return `Move Segment ${k + 1} end`
    const keys = new Set([...changedKeys(bs[k]!, as[k]!), ...changedKeys(bs[next]!, as[next]!)])
    if ([...keys].every((key) => key === 'c1' || key === 'c2'))
      return smoothAt(as, k, next) && !smoothAt(bs, k, next)
        ? `Make smooth at Segment ${k + 1}`
        : `Move Segment ${k + 1} end controls`
    return generic
  }
  if (diff.length === 0 && changed.includes('fillets')) return filletTitle(b, a)
  if (diff.length === 0 && changed.length === 1 && changed[0] === 'levels')
    return 'Change Path levels'
  return generic
}

function segmentTitle(k: number, b: SegmentDTO, a: SegmentDTO): string {
  const name = `Segment ${k + 1}`
  if (b.kind !== a.kind) return `Change ${name} to ${SEGMENT[a.kind]}`
  const keys = changedKeys(b, a)
  const only = (...allowed: string[]) => keys.every((key) => allowed.includes(key))
  if (only('to', 'radius') && keys.includes('to')) return `Move ${name} end`
  if (only('radius')) return `Change ${name} radius`
  if (only('smooth')) {
    const was = 'smooth' in b && b.smooth !== undefined && num(b.smooth) > 0
    return was ? `Change ${name} smoothing` : `Smooth ${name}`
  }
  if (only('cw')) return `Reverse ${name}`
  if (only('large')) return `Change ${name} arc size`
  if (only('c1', 'c2')) return `Move ${name} control`
  return `Edit ${name}`
}

function filletTitle(b: PathDTO, a: PathDTO): string {
  const before = new Map((b.fillets ?? []).map((f) => [f.vertex, f]))
  const after = new Map((a.fillets ?? []).map((f) => [f.vertex, f]))
  const vertices = new Set([...before.keys(), ...after.keys()])
  const edits = [...vertices].filter((v) => !same(before.get(v), after.get(v)))
  if (edits.length !== 1) return 'Change fillets'
  const v = edits[0]!
  const was: FilletDTO | undefined = before.get(v)
  const now: FilletDTO | undefined = after.get(v)
  const at = vertexName(v)
  if (was === undefined) return `Add fillet at ${at}`
  if (now === undefined) return `Remove fillet at ${at}`
  if (!same(was.radius, now.radius)) return `Change fillet radius at ${at}`
  return `Change fillet smoothing at ${at}`
}

/** A quantity's value (mm or a ratio), for the join test only. */
const num = (q: QuantityDTO): number => Number(q.exact.num) / Number(q.exact.den)

const point = (p: readonly [QuantityDTO, QuantityDTO]): [number, number] => [num(p[0]), num(p[1])]

/** Whether both Curve controls at the join after segment `k` lie on one line through it. */
function smoothAt(segments: readonly SegmentDTO[], k: number, next: number): boolean {
  const s = segments[k]!
  const t = segments[next]!
  if (s.kind !== 'bezier' || t.kind !== 'bezier') return false
  const v = point(s.to)
  const c2 = point(s.c2)
  const c1 = point(t.c1)
  const u: [number, number] = [v[0] - c2[0], v[1] - c2[1]]
  const w: [number, number] = [c1[0] - v[0], c1[1] - v[1]]
  const lu = Math.hypot(u[0], u[1])
  const lw = Math.hypot(w[0], w[1])
  if (lu < 1e-9 || lw < 1e-9) return false
  const cross = (u[0] * w[1] - u[1] * w[0]) / (lu * lw)
  const dot = u[0] * w[0] + u[1] * w[1]
  return Math.abs(cross) < 1e-6 && dot > 0
}
