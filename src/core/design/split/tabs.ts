/**
 * Tabs of a piece off its joints (DF1640): a tab leaves a stub that must be trimmed, and on the
 * joint line, on a key or in a socket it keeps the pieces apart. The count rule's tabs that stand
 * there move to the nearest place on the part's own outline that holds, as tabs over free sides do
 * (`resolveProfileTabs`); the piece then keeps their positions. One without such a place stays, and
 * `tabsOnJoint` says it. Pure.
 * Doc: docs/modes/split-parts.md#tabs-off-the-joints-df1640
 */
import type { ProjectDoc } from '../../project/document'
import { toGeometryInput } from '../geometry-input'
import { baseOf, isFrozenRecord } from '../frozen-memo'
import { loadPart } from '../load'
import type { PartDTO } from '../part.dto'
import { regionLoops, type Region } from '../../geometry/2d/model'
import { chainLength, chainSampler, closestOnChains } from '../../geometry/2d/measure'
import type { Region2dPort } from '../../geometry/2d/port'
import { localStock } from '../../geometry/face'
import type { OperationGeometry, StockGeometry } from '../../geometry/model'
import { profileChain, profileOutlines } from '../../geometry/outline'
import { withoutReliefs } from '../../geometry/relief'
import { holdTest, profileHoldInput, resolveProfileTabs } from '../../geometry/tab-hold'
import { withTabHolds } from '../../geometry/tab-scrap'
import { keepable, trapCount } from '../../geometry/2d/traps'

type Profile = Extract<OperationGeometry, { kind: 'profile' }>
type Stretch = readonly [number, number]

/** A point of the piece's outline this near (mm) to the source's outline is no joint. */
const ON_OUTLINE = 0.02
/** Sampling step along the outline (mm), and what is kept clear of a joint's ends. */
const STEP = 0.5

export interface PieceTabs {
  /** The piece's outline operation. */
  readonly id: string
  /** Centres along the outline (mm), when some tab had to move. */
  readonly positions?: readonly number[]
  /** Tabs that stand on a joint, of `count`. */
  readonly onJoint: number
  readonly count: number
}

/**
 * The tabs of the outline `id` among a piece's operations. `footprint`: the source's outline
 * (part frame); `offset`: from there to the piece's frame.
 */
export function pieceTabs(
  ops: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort,
  id: string,
  footprint: Region,
  offset: readonly [number, number],
): PieceTabs | undefined {
  const own = withTabHolds(ops, stock, port, { always: id }).find((o) => o.id === id)
  if (own?.kind !== 'profile' || own.skin !== undefined) return undefined
  const face = localStock(own.direction ?? '+z', stock)
  const loops = regionLoops(footprint)
  const positions: number[] = []
  let [onJoint, moved, start] = [0, false, 0]
  for (const outline of profileOutlines(own)) {
    const view = withoutReliefs(outline)
    const { chain, closed } = profileChain(view)
    if (!closed) return undefined
    const length = chainLength(chain)
    const at = chainSampler(chain, true)
    const joint = (s: number): boolean => {
      const p = at(s)
      if (p.isErr()) return false
      const [x, y] = p.unwrap().point
      const near = closestOnChains(loops, [x - offset[0], y - offset[1]])
      return near !== undefined && near.distance > ON_OUTLINE
    }
    const n = Math.max(1, Math.ceil(length / STEP))
    const h = length / n
    const joints = Array.from({ length: n }, (_, i) => joint(i * h))
    const half = view.tabs.width / 2
    const stands = (c: number): boolean => {
      const last = Math.ceil((c + half) / h - 0.01)
      for (let i = Math.floor((c - half) / h + 0.01); i <= last; i++)
        if (joints[((i % n) + n) % n]) return true
      return false
    }
    const now = resolveProfileTabs(view, face)
    let centres = now.centres
    if (centres.some(stands)) {
      const held = holdTest(profileHoldInput(view, face))
      const good = joints.map((j, i) => !j && held(i * h))
      const holds = stretches(good, h)
      if (holds.length > 0) {
        const off = resolveProfileTabs({ ...view, tabs: { ...view.tabs, holds } } as Profile, face)
        const stay = new Set(off.unheld)
        centres = off.centres.map((c, i) => (stay.has(i) ? now.centres[i]! : c))
      }
      moved ||= centres.some((c, i) => c !== now.centres[i])
      onJoint += centres.filter(stands).length
    }
    for (const c of centres) positions.push(start + (((c % length) + length) % length))
    start += length
  }
  return { id, ...(moved ? { positions } : {}), onJoint, count: positions.length }
}

/** Pieces already read, by their frozen record: their stock and the source outline's region. */
const known = new WeakMap<
  object,
  { readonly stock: unknown; readonly port: Region2dPort; readonly value: PieceTabs | undefined }
>()

/** `pieceTabs` of a piece's record; undefined without an outline with tabs. */
export function tabsOfPiece(
  doc: ProjectDoc,
  piece: PartDTO,
  footprint: Region,
  port: Region2dPort,
): PieceTabs | undefined {
  const key = baseOf(piece)
  const stock = baseOf(doc.snapshots[piece.stock])
  const hit = isFrozenRecord(key) ? known.get(key) : undefined
  if (hit !== undefined && hit.stock === stock && hit.port === port) return hit.value
  const splitId = piece.derivedFrom?.splitId
  const id = `${splitId}_outline`
  const before = trapCount(port)
  const value = loadPart(doc, piece.id, 'tabsOfPiece')
    .andThen((l) => toGeometryInput(l.part, l.stock, port, l.snapshots))
    .mapOr<PieceTabs | undefined>(undefined, (g) => {
      const [x, y] = (piece.offset ?? []).map(mmOf)
      return x === undefined || y === undefined
        ? undefined
        : pieceTabs(g.operations, g.stock, port, id, footprint, [x, y])
    })
  if (isFrozenRecord(key) && keepable(port, before)) known.set(key, { stock, port, value })
  return value
}

const mmOf = (q: { readonly exact: { readonly num: string; readonly den: string } }): number =>
  Number(BigInt(q.exact.num)) / Number(BigInt(q.exact.den))

/** The runs of good samples on a closed loop, less a step at a run's ends. */
function stretches(good: readonly boolean[], h: number): Stretch[] {
  const n = good.length
  if (good.every((g) => g)) return [[0, n * h]]
  const out: Stretch[] = []
  for (let i = 0; i < n; i++) {
    if (!good[i] || good[(i - 1 + n) % n]) continue
    let k = i
    while (good[(k + 1) % n]) k++
    if (k > i) out.push([i * h, k * h])
  }
  return out
}
