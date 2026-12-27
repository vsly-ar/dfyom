/**
 * Outlines side by side (FR5, hardening DF871): two parts cut out of one face by outside through
 * profiles, a Clones of an outline or a duplicated one. Their slots may share stock, but:
 *
 * - `into`: one's slot reaches into the other's outline (the cut spoils the other part);
 * - `tabs`: one's slot cuts tabs of the other off (every line across the tab is cut somewhere),
 *   and the other part may come loose while it is cut free. Where the slot lifts over a tab of
 *   its own, the two tabs are one and join the parts (a row of equal parts sharing a slot), which
 *   holds; a tab only narrowed still holds;
 * - `web`: the stock left between the two slots is narrower than `webMin` (a sliver that breaks
 *   and takes the tabs that hold to it with it).
 *
 * Measured in the face frame from the outlines' exact loops: a slot is the outline grown by its
 * width, so one profile's slot reaches into another's outline where the outlines lie closer than
 * that width, and the two slots leave `d − w₁ − w₂` of stock between them (`d`: the outlines'
 * distance). Tabs are the bands the toolpaths lift over (`generalTabBands`, as `tab-gaps.ts`).
 * Profiles on user planes, blind steps, grooves, open paths and roughing passes are left out.
 * Pure and headless; distances are sampled every `STEP` mm along the loops and exact at vertices.
 * Doc: docs/modes/features.md#outlines-side-by-side-fr5
 */
import { chainLength, chainSampler, closestOnChains, regionContains } from './2d/measure'
import { chainBounds, signedArea, type Bounds2, type Loop } from './2d/model'
import { localStock, type Direction } from './face'
import { outlinesPart, type OperationGeometry, type StockGeometry, type Vec2 } from './model'
import { profileChain, profileOutlines } from './outline'
import { generalTabBands } from './tab-bands'
import { tabOutline } from './tab-hold'

type Profile = Extract<OperationGeometry, { kind: 'profile' }>

/** Sampling step along a loop (mm). */
const STEP = 0.2
/** Tab points this close to the band's edge are left out: a neighbour's equal tab shares it (mm). */
const INSET = 0.05
/** Closer than its slot by less than this is no cut into the other (mm): rounding of positions. */
const SLACK = 1e-3

/** The thinnest web between two slots that is not a sliver: half the narrower slot, ≥ 1 mm. */
export const webMin = (a: number, b: number): number => Math.max(1, Math.min(a, b) / 2)

/** One finding between two outlines; `cutter`'s slot is the one to blame (`web`: the later one). */
export type NeighbourFinding =
  | { readonly kind: 'into'; readonly cutter: string; readonly other: string }
  | {
      readonly kind: 'tabs'
      readonly cutter: string
      readonly other: string
      /** The other's tabs the cutter's slot covers, of `count`. */
      readonly cut: number
      readonly count: number
    }
  | {
      readonly kind: 'web'
      readonly cutter: string
      readonly other: string
      /** The stock left between the slots at its narrowest (mm). */
      readonly web: number
      readonly limit: number
    }

/** An outline as the checks read it. */
interface Outline {
  readonly id: string
  readonly chain: Loop
  readonly slotWidth: number
  /** How far its cuts reach from the outline at any depth (≥ `slotWidth`). */
  readonly reach: number
  readonly box: Bounds2
  /** Sample points of the loop (vertices included). */
  readonly samples: readonly Vec2[]
  /** Each tab's lines across the slot (`crossLines`); empty without tabs (skin, none). */
  readonly tabs: readonly (readonly (readonly Vec2[])[])[]
  /** The tab bands' loops (what the tool lifts over). */
  readonly bands: readonly Loop[]
}

/** Points every `STEP` mm along a closed loop, and its vertices. */
function samplesOf(chain: Loop): Vec2[] {
  const out: Vec2[] = chain.elements.map((e) => e.a)
  const length = chainLength(chain)
  const at = chainSampler(chain, true)
  const n = Math.ceil(length / STEP)
  for (let k = 0; k < n; k++) {
    const p = at((k * length) / n)
    if (p.isOk()) out.push(p.unwrap().point)
  }
  return out
}

/**
 * The lines across the slot of each tab, every `STEP` mm along it (off its ends by `INSET`), each
 * from the wall to the slot's far edge (off both by `INSET`): a tab holds while one of them stands.
 */
function crossLines(chain: Loop, positions: readonly number[], width: number, sw: number) {
  const at = chainSampler(chain, true)
  // outward: right of a counter-clockwise loop
  const sign = signedArea(chain) > 0 ? 1 : -1
  const across = Math.max(1, Math.ceil((sw - 2 * INSET) / STEP))
  return positions.map((c) => {
    const lines: Vec2[][] = []
    const along = Math.max(1, Math.ceil((width - 2 * INSET) / STEP))
    for (let i = 0; i <= along; i++) {
      const p = at(c - width / 2 + INSET + ((width - 2 * INSET) * i) / along)
      if (p.isErr()) continue
      const { point, tangent } = p.unwrap()
      const n: Vec2 = [sign * tangent[1], -sign * tangent[0]]
      const line: Vec2[] = []
      for (let k = 0; k <= across; k++) {
        const d = INSET + ((sw - 2 * INSET) * k) / across
        line.push([point[0] + n[0] * d, point[1] + n[1] * d])
      }
      lines.push(line)
    }
    return lines
  })
}

function outlineOf(op: Profile, stock: StockGeometry): Omit<Outline, 'reach'> | undefined {
  const { chain, closed } = profileChain(op)
  const box = chainBounds(chain.elements)
  if (!closed || box === undefined) return undefined
  let tabs: Vec2[][][] = []
  let bands: Loop[] = []
  if (op.skin === undefined && op.depth === undefined && op.tabs.width > 0) {
    const local = localStock(op.direction ?? '+z', stock)
    const out = tabOutline(op, local)
    const sw = op.slotWidth
    // an outside slot lies right of a counter-clockwise loop (as tab-gaps.ts)
    const right = signedArea(out.chain) > 0
    const built = generalTabBands(
      out.chain,
      out.positions,
      op.tabs.width,
      right ? -sw : -out.into,
      right ? out.into : sw,
    )
    tabs = crossLines(out.chain, out.positions, op.tabs.width, sw)
    bands = built.flatMap((band) => band.map((piece) => piece.loop))
  }
  return { id: op.id, chain, slotWidth: op.slotWidth, box, samples: samplesOf(chain), tabs, bands }
}

/** The outlines a face's parts are cut out along. */
export const isOutline = (g: OperationGeometry): g is Profile =>
  g.kind === 'profile' &&
  g.side === 'outside' &&
  g.roughing !== true &&
  g.plane === undefined &&
  outlinesPart(g)

const region = (chain: Loop) => ({ pieces: [{ outer: chain, holes: [] }] })

/** The least distance from points `ps` to outline `o` (0 when one lies inside it). */
function distanceTo(ps: readonly Vec2[], o: Outline): number {
  const r = region(o.chain)
  let best = Infinity
  for (const p of ps) {
    if (p[0] < o.box.min[0] - best || p[0] > o.box.max[0] + best) continue
    if (p[1] < o.box.min[1] - best || p[1] > o.box.max[1] + best) continue
    if (regionContains(r, p)) return 0
    const c = closestOnChains([o.chain], p)
    if (c !== undefined && c.distance < best) best = c.distance
  }
  return best
}

/**
 * Every finding between the outside through outlines of one face direction among `operations`
 * (design order), each pair once. `reachOf` (Plan) widens how far a cut reaches from an outline
 * above its tabs, for `into` only: a roughing pass wider than the slot (its tool's Ø + the wall)
 * stops above the tabs, but cuts whatever part stands there. `skip` (Plan) leaves out ids that
 * are another cut of an outline already listed: a skin pass's `<op>_skin` (onion-skin.md).
 */
export function neighbourFindings(
  operations: readonly OperationGeometry[],
  stock: StockGeometry,
  reachOf?: (id: string) => number | undefined,
  skip?: ReadonlySet<string>,
): NeighbourFinding[] {
  const byFace = new Map<Direction, Outline[]>()
  for (const g of operations) {
    if (!isOutline(g) || skip?.has(g.id) === true) continue
    // FR6: each outline of a profile is a part of its own
    for (const view of profileOutlines(g)) {
      const o = outlineOf(view, stock)
      if (o === undefined) continue
      const d = g.direction ?? '+z'
      byFace.set(d, [
        ...(byFace.get(d) ?? []),
        { ...o, reach: Math.max(o.slotWidth, reachOf?.(g.id) ?? 0) },
      ])
    }
  }
  const out: NeighbourFinding[] = []
  for (const list of byFace.values())
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) out.push(...pair(list[i]!, list[j]!))
  return out
}

/** The findings between `a` and the later `b`. */
function pair(a: Outline, b: Outline): NeighbourFinding[] {
  const reach =
    Math.max(a.reach, b.reach) + a.slotWidth + b.slotWidth + webMin(a.slotWidth, b.slotWidth)
  if (
    a.box.max[0] + reach < b.box.min[0] ||
    b.box.max[0] + reach < a.box.min[0] ||
    a.box.max[1] + reach < b.box.min[1] ||
    b.box.max[1] + reach < a.box.min[1]
  )
    return []
  const d = Math.min(distanceTo(a.samples, b), distanceTo(b.samples, a))
  const out: NeighbourFinding[] = []
  const into = (cutter: Outline) => d < cutter.reach - SLACK
  if (into(b)) out.push({ kind: 'into', cutter: b.id, other: a.id })
  if (into(a)) out.push({ kind: 'into', cutter: a.id, other: b.id })
  if (out.length > 0) return out
  if (d < a.slotWidth + b.slotWidth - SLACK) {
    // the slots share stock: does one cut tabs of the other? Not where it lifts over a tab of
    // its own (a row of equal parts: the two tabs are one, joining the parts)
    const tabs = (cutter: Outline, other: Outline) => {
      const own = cutter.bands.map(region)
      const cuts = (p: Vec2) =>
        distanceTo([p], cutter) < cutter.slotWidth - SLACK && !own.some((r) => regionContains(r, p))
      // a tab is cut off when every line across it is cut somewhere
      const cut = other.tabs.filter((t) => t.every((line) => line.some(cuts))).length
      if (cut > 0)
        out.push({
          kind: 'tabs',
          cutter: cutter.id,
          other: other.id,
          cut,
          count: other.tabs.length,
        })
    }
    tabs(b, a)
    tabs(a, b)
    return out
  }
  const web = d - a.slotWidth - b.slotWidth
  const limit = webMin(a.slotWidth, b.slotWidth)
  if (web < limit - SLACK)
    out.push({ kind: 'web', cutter: b.id, other: a.id, web: Math.max(0, web), limit })
  return out
}
