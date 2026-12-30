// DFM warning catalogue (task 3.6): text re-rendered from `code` + `params` with values in the
// project unit system; the core's English `message` (mm) is the fallback. Core `info` → soft
// warning, `warning` → hard warning (ui.md decision 21). Doc: docs/conventions/ui.md#warnings-and-dfm,
// docs/modes/design.md#dfm-checks, codes: src/core/geometry/model.ts (DFM_WARNING_CODES)
import type { DfmWarning, DfmWarningCode } from '../../../core/geometry/model'
import type { UnitSystem } from '../../../core/project/document'
import type { ShapeItemKind } from '../../../core/design/shape.dto'
import { shapeMessages } from './shape'

/** Decimals of a length in DFM text and suggestions. */
const DECIMALS: Record<UnitSystem, number> = { mm: 2, inch: 3 }

function round(value: number, decimals: number, mode: 'nearest' | 'up' | 'down'): number {
  const f = 10 ** decimals
  const v = value * f
  // a tiny slack, so 3.2000000001 is not rounded up to 3.21
  const r =
    mode === 'up' ? Math.ceil(v - 1e-6) : mode === 'down' ? Math.floor(v + 1e-6) : Math.round(v)
  return r / f
}

/** A length (mm) as a source in the project unit system: "3.2 mm", `0.126"`. */
export function lengthSource(
  mm: number,
  units: UnitSystem,
  mode: 'nearest' | 'up' | 'down' = 'nearest',
): string {
  if (units === 'mm') return `${round(mm, DECIMALS.mm, mode)} mm`
  return `${round(mm / 25.4, DECIMALS.inch, mode)}"`
}

const num = (v: unknown): number => (typeof v === 'number' ? v : Number.NaN)

/** An area (mm²) in the project's units: "12.3 mm²", "0.0191 in²". */
export const areaText = (mm2: number, units: UnitSystem): string =>
  units === 'mm'
    ? `${Math.round(mm2 * 10) / 10} mm²`
    : `${Math.round((mm2 / 645.16) * 10000) / 10000} in²`

/** DF1365: a share read out: "12 %", "0.4 %", "< 0.1 %". */
export const shareText = (v: unknown): string => {
  const pct = num(v) * 100
  return pct < 0.1 ? '< 0.1 %' : `${Number(pct.toFixed(pct < 10 ? 1 : 0))} %`
}

/** "front", "right", … for stock face surface ids. */
const SIDE: Readonly<Record<string, string>> = {
  'stock.top': 'top',
  'stock.bottom': 'bottom',
  'stock.side[0]': 'front',
  'stock.side[1]': 'right',
  'stock.side[2]': 'back',
  'stock.side[3]': 'left',
}

const list = (items: readonly string[]): string =>
  items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

/**
 * A retained region of `dfm.retainedRemoved` by name ("the floor fillet", "tab 2"), never its key
 * (`floorFillet`, `tab[1]`; src/core/geometry/operations.ts) (DF43).
 */
const regionName = (key: string): string => {
  const tab = /^tab\[(\d+)\]$/.exec(key)
  if (tab) return `tab ${Number(tab[1]) + 1}`
  return key === 'floorFillet'
    ? 'the floor fillet'
    : key === 'skin'
      ? 'the onion skin'
      : 'a retained region'
}

/** A Clones warning's instance numbers: "3, 7 and 12". */
const numbers = (p: DfmWarning['params']): string =>
  list(((p['numbers'] as readonly number[] | undefined) ?? []).map(String))

/**
 * Readable names of the ids a finding's params carry (DF43: visible text never shows an id):
 * `item` an operation or feature id, `surface` a surface id ("Pocket 1 floor").
 */
export interface DfmNames {
  readonly item: (id: string) => string
  readonly surface: (id: string) => string
}

/**
 * DF182: the cuts a loose piece is cut free by (`params.operations`, design order), by name: ": it
 * is cut free by Bolt hole 1 · drill · 3 and Bolt hole 1 · drill · 4"; three at most, then "and N
 * more". Nothing without them.
 */
function cutFree(ids: unknown, name: DfmNames): string {
  if (!Array.isArray(ids) || ids.length === 0) return ''
  const names = [...new Set(ids.map((id) => name.item(String(id))))]
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names
  return `: it is cut free by ${list(shown)}`
}

/** DF350: the features a pattern's cells or grooves cut into, by name; three at most, then "n more". */
function intoNames(ids: unknown, name: DfmNames): string {
  const names = Array.isArray(ids) ? [...new Set(ids.map((id) => name.item(String(id))))] : []
  if (names.length === 0) return 'another feature'
  return list(names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names)
}

/** RE4: why the plan leaves out a chamfer the design shows. */
const EDGE_NOT_CUT: Readonly<Record<string, string>> = {
  height: 'Plan cannot cut this chamfer yet: its edge lies at another height than the toolpath.',
  slope: 'Plan cannot cut this chamfer yet: the toolpath cannot follow the slope of its edge.',
  step: 'Plan cannot cut this chamfer yet: the toolpath cannot get past a step in its edge.',
  more: 'Plan cannot cut this chamfer yet: the toolpath would also cut the part of the edge left out.',
}

/** RE3: why a chamfer has no edge to break (`dfm.edgeBreakStale` `reason`). */
const EDGE_STALE: Readonly<Record<string, string>> = {
  gone: 'The part no longer has this edge: nothing is cut. It returns with the edge.',
  level: 'This edge does not lie on the surface under On: nothing is cut.',
  at: 'The picked stretch of this edge is gone: nothing is cut. Pick it again.',
  failed: 'The bevel cannot be made on this edge: nothing is cut. Try a smaller width.',
  steep: 'This edge is too steep for a V-bit of this angle: it stays sharp.',
}

/** DF1342: the bevel ends at a wall nearer to the edge than it is wide. */
function besideWall(p: Readonly<Record<string, unknown>>, L: (mm: unknown) => string): string {
  const at = Array.isArray(p['at']) ? p['at'] : [p['x'], p['y']]
  const what = `The bevel ends at a wall along ${L(p['length'])} of ${L(p['of'])}, near (${at.map(L).join(', ')}).`
  return typeof p['width'] === 'number'
    ? `${what} Up to ${L(p['width'])} wide it fits beside it.`
    : what
}

/** RE4: why a chamfer is not cut, by its reason: the finding in Design and in Plan. */
export const edgeBreakUncut = (
  reason: string,
  p: Readonly<Record<string, unknown>>,
  L: (mm: unknown) => string,
): string =>
  reason === 'beside'
    ? besideWall(p, L)
    : reason === 'left'
      ? `This edge is not cut along ${L(p['sharp'])} of ${L(p['of'])}: the toolpath does not go there. Chamfer the rest by the pocket or hole it belongs to.`
      : reason === 'unmade'
        ? `This edge stays sharp along ${L(p['sharp'])} of ${L(p['of'])}: the bevel cannot be made there. Try a smaller width.`
        : reason === 'partly'
          ? `${L(p['sharp'])} of ${L(p['of'])} of this edge lie lower than the toolpath: they stay sharp in Plan.`
          : (EDGE_NOT_CUT[reason] ??
            EDGE_STALE[reason] ??
            'The picked edge of this chamfer is gone: nothing is cut. Pick it again.')

/**
 * How a part differs from its model, in Design and in Plan.
 * Doc: docs/modes/reference-model.md#match-with-the-model
 */
export function modelDiffersText(
  p: Readonly<Record<string, unknown>>,
  L: (mm: unknown) => string,
): string {
  const [missing, extra] = [num(p['missing']), num(p['extra'])]
  const places = missing + extra
  const what = [
    ...(extra > 0 ? [`material is left at ${extra}`] : []),
    ...(missing > 0 ? [`too much is cut away at ${missing}`] : []),
  ].join(', ')
  return `The part differs from ${String(p['reference'])} in ${places} ${places === 1 ? 'place' : 'places'}, by up to ${L(p['by'])}: ${what}. Compare in the Reference panel of Design shows ${places === 1 ? 'it' : 'them'}. Dismiss this if you want the difference.`
}

/** DF1613: the flat end mills that bore a hole of diameter `hole` (tool-fit.ts `boresHole`). */
export const boreRange = (hole: number, L: (v: unknown) => string): string =>
  `over Ø ${L(hole / 2)} and under Ø ${L(hole)}`

type Render = (
  p: DfmWarning['params'],
  L: (mm: unknown) => string,
  name: DfmNames,
  units: UnitSystem,
) => string

const TEXT: Readonly<Record<DfmWarningCode, Render>> = {
  'dfm.loosePiece': (p, _L, name) =>
    // DF147 SL3: a through Line cuts a piece off on purpose
    // DF160: the offcut, once a one-sided chamfer names the side kept
    p['cutOff'] === true
      ? `This line cuts ${p['kept'] === true ? 'the offcut' : 'a piece'} off the part: it comes loose on the last pass. Hold both sides of the line.`
      : p['offcut'] === true
        ? // DF544: one finding for all the offcuts a profile leaves loose; DF590: no frame
          // for tabs to hold (the slot leaves the stock), so no "add tabs"
          (typeof p['count'] === 'number' && p['count'] > 1
            ? `${p['count']} offcuts are not held and come loose.`
            : 'An offcut is not held and comes loose.') +
          (p['noFrame'] === true
            ? ' The slot leaves no frame for tabs: screw or clamp them down, or widen the stock margin past the slot.'
            : ' Add tabs or make them thicker.')
        : `A piece of the part is not held and comes loose${cutFree(p['operations'], name)}. Check the cut that separates it.`,
  // D4: what remains of lowered tabs and which operation to change (design-llm-first.md § DFM in waste)
  'dfm.retainedRemoved': (p, L, name) => {
    const by = typeof p['by'] === 'string' ? name.item(p['by']) : 'Another operation'
    const regions = ((p['regions'] as readonly string[] | undefined) ?? []).map(regionName)
    const what = regions.length > 0 ? list(regions) : 'retained regions'
    const remains = p['remains']
    const skin = (p['regions'] as readonly string[] | undefined)?.includes('skin') === true
    if (typeof remains === 'number' && typeof p['height'] === 'number')
      return remains <= 1e-3
        ? `${by} cuts through ${what} of this operation. Move ${by} off ${skin ? 'the slot' : 'the tabs'}.`
        : skin
          ? `${by} thins ${what} of this operation from ${L(p['height'])} to ${L(remains)}. Make ${by} shallower or move it off the slot.`
          : `${by} lowers ${what} of this operation from ${L(p['height'])} to ${L(remains)}. Make ${by} shallower or move it off the tabs.`
    return `${by} cuts away ${what} of this operation. Move ${by}.`
  },
  // DF118: only a non-dependant cut raises it (docs/modes/construction-surfaces.md#check-dfmsurfacecutaway)
  'dfm.surfaceCutAway': (p, _L, name) => {
    const surface = typeof p['surface'] === 'string' ? name.surface(p['surface']) : 'a surface'
    const ids = Array.isArray(p['by']) ? (p['by'] as readonly string[]) : []
    const by = ids.length > 0 ? list(ids.map((id) => name.item(id))) : 'a later operation'
    return `It starts from or refers to ${surface}, which ${by} ${ids.length > 1 ? 'cut' : 'cuts'} away. Its level still holds, so the cut is measured from a surface the part no longer has. Check the depth or start from another surface.`
  },
  // docs/modes/reference-model.md#match-with-the-model
  'dfm.modelDiffers': (p, L) => modelDiffersText(p, L),
  'dfm.facingDeep': (p, L) =>
    `A facing depth of ${L(p['depth'])} removes a lot of material. Check the stock thickness.`,
  'dfm.pocketNoToolFits': (p, L) =>
    `No tool fits: the pocket is ${L(p['narrowest'])} at its narrowest, the smallest end mill in the library ${L(p['toolDiameter'])}.`,
  'dfm.pocketDeepNarrow': (p, L) =>
    `Deep, narrow pocket: ${L(p['depth'])} deep and ${L(p['narrowest'])} at its narrowest. It needs a long tool.`,
  // v0.3 shapes: one warning per corner up to 10, then one with `more` (design-v0.3.md § DFM)
  'dfm.cornerSharp': (p) =>
    typeof p['more'] === 'number'
      ? `${num(p['more'])} more inside corners are too sharp for a round tool.`
      : 'A sharp inside corner cannot be cut by a round tool.',
  'dfm.cornerTooSmall': (p, L) =>
    typeof p['more'] === 'number'
      ? `${num(p['more'])} more inside corners are tighter than the smallest end mill in the library (radius ${L(p['toolRadius'])}).`
      : `No tool can make this corner: the smallest end mill in the library has a radius of ${L(p['toolRadius'])}.`,
  'dfm.floorRadiusNoTool': (p, L) =>
    `The library has no bull-nose end mill with a corner radius of ${L(p['floorRadius'])} and no ball end mill with a radius of ${L(p['floorRadius'])} or less.`,
  'dfm.holeOutsideStock': () => 'The hole lies partly outside the stock.',
  'dfm.holeNoTool': (p, L) =>
    p['bottom'] === 'drillPoint'
      ? `The library has no drill of Ø ${L(p['diameter'])}.`
      : `The library has ${p['bottom'] === 'flat' ? '' : `no drill of Ø ${L(p['diameter'])} and `}no flat end mill ${boreRange(num(p['diameter']), L)}.`,
  'dfm.holeDeep': (p, L) =>
    `The hole is ${L(p['depth'])} deep at Ø${L(p['diameter'])}. It needs pecking or a long drill.`,
  'dfm.slotLeavesStock': (p, L) =>
    // DF545: without tabs, the setup holds the part from below
    p['tabs'] === 0
      ? `The slot cuts the stock away on every side (stock margin ${L(p['margin'])}, slot width ${L(p['slotWidth'])}). Hold the part from below: tape, vacuum, glue or screws.`
      : `The slot leaves the stock on every side (stock margin ${L(p['margin'])}, slot width ${L(p['slotWidth'])}), so the tabs hold nothing.`,
  'dfm.slotOpensStock': (p, L) =>
    `The slot runs out of the stock at the ${list(((p['sides'] as readonly string[] | undefined) ?? []).map((s) => SIDE[s] ?? s))} (stock margin ${L(p['margin'])}). The frame still holds the tabs on the other sides.`,
  'dfm.slotNoTool': (p, L) =>
    `The slot width ${L(p['slotWidth'])} is smaller than the smallest end mill in the library (${L(p['toolDiameter'])}).`,
  'dfm.tabsNone': () => 'No tabs: the piece comes loose at the last pass.',
  'dfm.tabsOne': () =>
    'One tab alone holds the part: it can turn about it as the last level frees it. Use at least two.',
  'dfm.tabsUnused': () =>
    'The slot covers the whole opening, so it is cut out completely and the tabs are not built.',
  'dfm.tabsThin': (p, L) =>
    p['thickness'] !== undefined
      ? `Tabs ${L(p['thickness'])} thick are too thin to hold the piece.`
      : `Tabs ${L(p['width'])} wide are too narrow to hold the piece.`,
  // DF50: an earlier setup cleared material under the slot from the opposite face
  'dfm.tabsThick': (p, L) =>
    `Tabs ${L(p['thickness'])} thick reach the stock face: an earlier setup leaves only ${L(p['material'])} of material under the slot. Make them thinner.`,
  // DF90: tabs are measured up from the slot's bottom, not from a face
  // DF953: `lift`: how far another setup cut the part's bottom up at them
  'dfm.tabsTall': (p, L) =>
    p['lift'] !== undefined
      ? `Tabs ${L(p['thickness'])} thick on a bottom cut ${L(p['lift'])} up end over half the ${L(p['material'])} of material the slot cuts. Make them thinner.`
      : `Tabs ${L(p['thickness'])} thick are over half the ${L(p['material'])} of material the slot cuts. Tab thickness is measured up from the bottom of the slot: make them thinner.`,
  'dfm.tabsMerge': (p, L) =>
    `${num(p['merged'])} of ${num(p['count'])} gaps between tabs are too narrow for the ${L(p['toolDiameter'])} tool: the part is not cut free there.`,
  // DF814: a step's slot ends short of the stock edge or rounds off a stock corner
  'dfm.profileBandLeft': (p, L) =>
    `Stock stays outside the slot in ${num(p['pieces']) === 1 ? 'one place' : `${num(p['pieces'])} places`}, ${L(p['height'])} high. Widen the slot to ${L(p['widen'])} or clear it with a pocket.`,
  // onion skin (docs/modes/onion-skin.md#checks-and-findings)
  'dfm.skinThin': (p, L) =>
    `A skin of ${L(p['thickness'])} may break where the stock or the spoilboard is low. Use at least ${L(p['limit'])}.`,
  'dfm.skinThick': (p, L) =>
    typeof p['material'] === 'number'
      ? `The skin of ${L(p['thickness'])} reaches the stock face: an earlier setup leaves only ${L(p['material'])} of material under the slot. Make it thinner.`
      : typeof p['lift'] === 'number'
        ? `A skin of ${L(p['thickness'])} is ${L(Number(p['thickness']) + p['lift'])} thick where an earlier setup did not cut the bottom up: hard to cut by hand. Use a skin pass.`
        : `A skin of ${L(p['thickness'])} is hard to cut by hand. Use at most ${L(p['limit'])}, or a skin pass.`,
  // corner reliefs (docs/modes/corner-reliefs.md#checks-dfm)
  'dfm.reliefNoTool': () =>
    'The corner reliefs take their size from the tool. No tool is chosen yet: Apply chooses one, or pick it under Tool.',
  'dfm.reliefBreaks': (p, L, name) => {
    const beside =
      p['to'] === 'outline'
        ? 'another wall of the shape'
        : p['to'] === 'stock'
          ? 'the stock edge'
          : name.item(String(p['to']))
    const more = num(p['count']) > 1 ? ` (${num(p['count'])} corners)` : ''
    const left =
      num(p['left']) > 0 ? ' The corners keep the tool radius, or the part would fall apart.' : ''
    return num(p['wall']) > 0
      ? `A corner relief leaves a wall of only ${L(p['wall'])} to ${beside}${more}. Use a smaller tool, the other wall of a T-bone, or leave this corner out.`
      : `A corner relief breaks through to ${beside}${more}.${left} Use a smaller tool, the other wall of a T-bone, or leave this corner out.`
  },
  'dfm.reliefGone': (p) =>
    `${num(p['count'])} of the ${num(p['picked'])} picked corners ${num(p['count']) === 1 ? 'is' : 'are'} no longer a sharp inside corner of the shape. Pick the corners again.`,
  'dfm.reliefUnneeded': () =>
    'No corner takes a relief: the shape has no sharp inside corner, or none is picked.',
  // v0.4 TB1 (design-v0.4.md § Tabs relocate off free sides)
  'dfm.tabsRelocated': (p) =>
    `${num(p['moved'])} of ${num(p['count'])} tabs moved from where they would hold nothing.`,
  'design.split': (p, L, name) => splitText(p, L, name),
  // part frame PF1 (proposal-stock-and-part.md#implementation-pf1)
  'dfm.partOutsideStock': () => 'The part frame reaches outside the stock. Move or resize it.',
  // DF1532 (docs/architecture/library.md#shape-df1532)
  'dfm.outsideBar': (p, L) =>
    `The part’s long edges lie up to ${L(p['depth'])} outside the bar and would come out round. Face top and bottom deeper, or make the part narrower.`,
  'dfm.outsidePart': () =>
    'This cut lies partly outside the part frame. Move it, or resize the frame.',
  'dfm.outlineMismatch': (p, L) =>
    Math.abs(num(p['length']) - num(p['outlineLength'])) < 0.05 &&
    Math.abs(num(p['width']) - num(p['outlineWidth'])) < 0.05
      ? `The outline is ${L(p['off'])} off the part’s border.`
      : `The outline is ${L(p['outlineLength'])} × ${L(p['outlineWidth'])}, the part ${L(p['length'])} × ${L(p['width'])}. The cut follows the outline.`,
  'dfm.notCutFree': () =>
    'Nothing cuts the part free of the larger stock. Add an outline on the part frame.',
  // shared stock PF5 (proposal-stock-and-part.md#implementation-pf5)
  'dfm.partsOverlap': (p) =>
    `The part frame overlaps ${String(p['partName'])}'s on the shared stock. Move or resize one of them.`,
  'dfm.cutsOtherPart': (p) =>
    `This cut reaches into ${String(p['partName'])}, another part on the shared stock. Move it, or move the parts apart.`,
  'dfm.tabsNoHold': (p) =>
    Array.isArray(p['indices'])
      ? `${num(p['count']) - num(p['held'])} of ${num(p['count'])} tabs hold nothing: beyond the slot there is no stock, or only scrap that comes loose. Move them to where the stock stays in one piece.`
      : `Only ${num(p['held'])} of ${num(p['count'])} tabs fit where the stock beyond the slot stays in one piece. The others hold nothing: use fewer tabs or a larger stock.`,
  'dfm.reach': (p, L) =>
    typeof p['fluteLength'] === 'number'
      ? `No tool in the library cuts walls ${L(p['depth'])} deep with its flutes (longest flute length ${L(p['fluteLength'])}, ${L(p['margin'])} kept spare). Below the flutes the shank rubs the wall: add a tool with longer flutes or a reduced shank.`
      : `No tool in the library reaches ${L(p['depth'])} deep from the stock face (longest ${L(p['reach'])}).`,
  'dfm.setups': (p) =>
    `The part needs ${num(p['count'])} setups (${list((p['directions'] as readonly string[] | undefined) ?? [])}).`,
  // the operation's own tool (v0.2, shown at the tool field: task F5)
  'dfm.toolUnfit': (p, L) =>
    toolUnfitText(p, L) + (p['locked'] === true ? ' Unlock it or pick another tool.' : ''),
  'dfm.toolNotInLibrary': (p) => `Plan needs a ${String(p['tool'])}: add one to the library.`,
  // no tool fits at all (hardening DF52): the blocking rule, worded for the smallest standard tool
  'dfm.noFittingTool': (p, L) =>
    `No tool fits this operation, not even the smallest standard one. ${toolUnfitText(p, L)}`,
  // DF95: a limit the changed stock no longer allows (the core's issue text, e.g. "must end above
  // the stock bottom")
  'dfm.stockLimit': (p) =>
    `The stock changed: ${typeof p['detail'] === 'string' ? p['detail'] : 'a value no longer fits it'}. Change this value or the stock.`,
  // v0.3 shapes (design-v0.3.md § DFM checks for shapes)
  'dfm.restMaterial': (p, _L, _name, units) =>
    // DF1365: a pattern's drawing, cut as far as the tool goes
    p['unknown'] === true
      ? `What the ${String(p['tool'])} leaves uncut could not be measured: the drawing is too detailed. Check it in Plan's Simulation.`
      : typeof p['share'] === 'number'
        ? `The ${String(p['tool'])} leaves ${areaText(num(p['area']), units)} (${shareText(p['share'])}) of the cells uncut${num(p['pieces']) === 0 ? ': only their corners.' : `, ${num(p['pieces']) === 1 ? 'at a part' : `at ${num(p['pieces'])} parts`} narrower than the tool. A smaller tool reaches more.`}`
        : num(p['pieces']) > 1
          ? `The ${String(p['tool'])} leaves material uncut in ${num(p['pieces'])} places narrower than the tool.`
          : `The ${String(p['tool'])} leaves material uncut in a neck narrower than the tool.`,
  'dfm.shapeOutsideFace': (p, L) =>
    // DF1359: a surface finish's (only one wholly beyond the face)
    p['finish'] === true
      ? 'The finish lies outside the stock face, so nothing is finished.'
      : // DF234 LZ7: a mark's
        p['mark'] === true
        ? p['wholly'] === true
          ? 'The mark lies outside the stock face, so the laser draws nothing.'
          : `The mark reaches ${L(p['by'])} outside the stock face at the ${list(((p['sides'] as readonly string[] | undefined) ?? []).map((s) => SIDE[s] ?? s))}: only the part on the stock is drawn.`
        : p['wholly'] === true
          ? 'The shape lies outside the stock face, so the pocket cuts nothing.'
          : `The shape reaches ${L(p['by'])} outside the stock face at the ${list(((p['sides'] as readonly string[] | undefined) ?? []).map((s) => SIDE[s] ?? s))}: an open-sided pocket.`,
  // DF234 LZ7: docs/modes/design-mark.md#checks-dfm
  'dfm.markCutAway': (p, _L, name) =>
    `${typeof p['by'] === 'string' ? name.item(p['by']) : 'Another operation'} cuts away the surface under this mark: draw it on that floor instead.`,
  // DF1359: docs/modes/surface-finish.md#checks
  'dfm.finishCutAway': (p, _L, name) =>
    `${typeof p['by'] === 'string' ? name.item(p['by']) : 'Another operation'} cuts away the surface this finish is on: finish that floor instead.`,
  'dfm.markFillOpen': () =>
    'Open paths have no area to fill, so the laser draws nothing: set Fill to Outline.',
  'dfm.shapeHeavy': (p) =>
    `This shape has ${num(p['chords'])} segments after flattening, so the part updates more slowly.`,
  // DF122: a roughing tool that is not larger than its pocket's skips nothing
  'dfm.roughingNoGain': (p) =>
    `The roughing tool (${String(p['tool'])}) is not larger than the pocket's (${String(p['ownerTool'])}): the pocket still cuts everything. Choose a larger tool or turn Roughing off.`,
  'dfm.holeCustomSize': (p, L) => {
    const v = (x: unknown) => (p['field'] === 'csAngle' ? `${num(x)}°` : L(x))
    return `${HOLE_FIELD[String(p['field'])] ?? 'A size'} ${v(p['value'])} differs from the ${typeof p['fastener'] === 'string' ? `${p['fastener']} ` : ''}table value ${v(p['table'])} (custom).`
  },
  'dfm.countersinkStepped': (p, L) =>
    `Stepped countersink: ${num(p['terraces'])} steps of ${L(p['stepdown'])} cut by the hole's end mill. The screw head seats on the step corners and hides the steps.`,
  // v0.4 Clones (features.md § Checks and DFM)
  'dfm.cloneOutsideStock': (p) =>
    `${num(p['count'])} clones lie outside the stock (${numbers(p)}): skip them or shorten a row.`,
  'dfm.cloneDuplicate': (p) =>
    `${num(p['count'])} positions sit on an earlier instance and are left out (${numbers(p)}).`,
  'dfm.cloneMisplaced': (p) =>
    p['count'] === 1
      ? `Mirrored copy ${numbers(p)} is not where these rows put it: an earlier version read the mirror line wrong. Place it again.`
      : `${num(p['count'])} mirrored copies are not where these rows put them (${numbers(p)}): an earlier version read the mirror line wrong. Place them again.`,
  'dfm.cloneOverlap': (p) => `Instances ${numbers(p)} overlap.`,
  // FR5 (features.md § Outlines side by side): `by` names the other outline
  'dfm.slotIntoOutline': (p, _L, name) =>
    `The slot cuts into ${name.item(String(p['by']))}. Move the outlines apart.`,
  'dfm.slotCutsTabs': (p, _L, name) =>
    `The slot cuts off ${num(p['cut'])} of the ${num(p['count'])} tabs of ${name.item(String(p['by']))}, which may come loose. Move the outlines apart or line their tabs up.`,
  'dfm.slotWebThin': (p, L, name) =>
    `Only ${L(p['web'])} of stock stays between this slot and the slot of ${name.item(String(p['by']))}: it may break and take the tabs with it. Leave at least ${L(p['limit'])}.`,
  'dfm.clonesHeavy': (p) =>
    `${num(p['operations'])} cloned operations: the part updates more slowly.`,
  // patterns P1 (patterns.md § DFM)
  'dfm.patternEmpty': () =>
    'No cell fits the face less the margin: make the cell or the margin smaller.',
  'dfm.patternHeavy': (p) =>
    p['cells'] === undefined
      ? `The pattern's outlines have ${num(p['chords'])} segments: the part updates more slowly.`
      : `${num(p['cells'])} cells: the part updates more slowly.`,
  // DF350: the other features by name (design order)
  'dfm.patternCutsInto': (p, _L, name) =>
    `${num(p['count'])} ${p['count'] === 1 ? 'cell cuts' : 'cells cut'} into ${intoNames(p['into'], name)}: widen the margin or move the pattern.`,
  'dfm.patternThinWeb': (p, L) =>
    p['island'] === true
      ? `An island is only ${L(p['web'])} wide (under ${L(p['limit'])}): it may break off. Make the cell larger.`
      : `The web between cells is only ${L(p['web'])} (under ${L(p['limit'])}): it may break. ${
          p['gap'] === undefined ? 'Widen the pitch.' : `Use a gap of at least ${L(p['gap'])}.`
        }`,
  // heatsink presets H1 (pattern-presets.md § DFM)
  'dfm.patternTallWeb': (p, L) =>
    p['island'] === true
      ? `The pins are ${L(p['depth'])} high on ${L(p['web'])} (1:${num(p['ratio'])}, over 1:${num(p['limit'])}): they may chatter or bend while cut. Make the pins at least ${L(p['gap'])} or the depth at most ${L(p['suggestedDepth'])}.`
      : `The fins are ${L(p['depth'])} high on a ${L(p['web'])} web (1:${num(p['ratio'])}, over 1:${num(p['limit'])}): they may chatter or bend while cut. Use a depth of at most ${L(p['suggestedDepth'])} or fins (the gap) of at least ${L(p['gap'])}.`,
  // v0.4 chamfer (design-v0.4.md § Chamfer operation)
  'dfm.chamferTooDeep': (p, L, name) => {
    const edge = name.item(String(p['edgeOf']))
    return p['floor'] === 1
      ? `The chamfer is ${L(p['depth'])} deep and cuts through the ${L(p['edgeDepth'])} floor above ${edge}.`
      : `The chamfer is ${L(p['depth'])} deep, deeper than ${edge} (${L(p['edgeDepth'])}).`
  },
  'dfm.chamferNoTool': (p, L) => {
    if (p['stepped'] === 1)
      return `The library has no flat end mill smaller than Ø${L(p['edgeDiameter'])} for the stepped countersink.`
    // DF142: the library has mills of the angle; name what stops them
    const angle = num(p['angle'])
    switch (p['reason']) {
      // DF429: the cone above the rim would cut a wall around the chamfer
      case 'recess':
        return `The cone of the library's ${angle}° chamfer mills would cut into the wall around the chamfer. Use a smaller mill or widen the recess.`
      // DF678: no entry keeps the tip in the board
      case 'through':
        return 'The chamfer is deeper than the board, so any chamfer mill would cut into what lies under it. Use a smaller chamfer or thicker stock.'
      case 'bore':
        return `The library's ${angle}° chamfer mills are smaller than Ø${L(p['diameter'])}, and cutting it in levels needs the hole's core removed first: the edge leaves it, so their shank would enter it. Make the hole a drilling or a circle pocket, or use a mill of at least Ø${L(p['diameter'])}.`
      case 'shank':
        return `The library's ${angle}° chamfer mills are too small to cut it in one pass, and their shank is wider than their cone, so in levels it would rub the bevel. Use a mill whose shank is no wider than its cone.`
      case 'tip':
        return `The tips of the library's ${angle}° chamfer mills are not smaller than the Ø${L(p['edgeDiameter'])} edge.`
    }
    // an edge chamfer along a general edge (edge-chamfers.md E1)
    return p['width'] !== undefined
      ? `The library has no ${angle}° chamfer mill with a cutting edge for a ${L(p['width'])} bevel.`
      : `The library has no ${angle}° chamfer mill that cuts Ø${L(p['edgeDiameter'])} to Ø${L(p['diameter'])}.`
  },
  // edge chamfers E3 (edge-chamfers.md § DFM findings); DF183: `with` another chamfer, E4a:
  // `oneSided` to a loop left sharp; `max` this chamfer's widest width (absent: half the wall)
  'dfm.chamferMeets': (p, L, name) => {
    const max = L(p['max'] !== undefined ? num(p['max']) : num(p['wall']) / 2)
    if (p['oneSided'] !== undefined)
      return `The bevel crosses the ${L(p['wall'])} wall to an edge it leaves sharp: the wall loses its top. Use a width of at most ${max}.`
    const bevels =
      typeof p['with'] === 'string'
        ? `This bevel and ${name.item(p['with'])}'s meet`
        : 'The bevels meet'
    return `${bevels} on a ${L(p['wall'])} wall: its top becomes a ridge. Use a width of at most ${max}.`
  },
  'dfm.chamferIncomplete': (p, L, name) =>
    `The ${L(p['tipDiameter'])} tip of the ${String(p['tool'])} does not fit where the air beside ${name.item(String(p['edgeOf']))} is narrower: ${L(p['length'])} of its edge is not chamfered fully.`,
  // fillets EB6 (proposal-edge-finishes.md § Implementation (EB6))
  'dfm.filletTooDeep': (p, L, name) =>
    `The fillet is ${L(p['depth'])} deep, deeper than ${name.item(String(p['edgeOf']))} (${L(p['edgeDepth'])}).`,
  'dfm.filletNoTool': (p, L) =>
    `The library has no corner rounding end mill of R${L(p['radius'])} and no ball end mill: Plan has no tool to cut it.`,
  'dfm.filletMeets': (p, L) => {
    const max = L(p['max'] !== undefined ? num(p['max']) : num(p['wall']) / 2)
    return p['oneSided'] !== undefined
      ? `The round crosses the ${L(p['wall'])} wall to an edge it leaves sharp: the wall loses its top. Use a radius of at most ${max}.`
      : `The rounds meet on a ${L(p['wall'])} wall: its top becomes a ridge. Use a radius of at most ${max}.`
  },
  'dfm.filletIncomplete': (p, L, name) =>
    `The ${L(p['tipDiameter'])} ${String(p['tool'])} does not fit where the air beside ${name.item(String(p['edgeOf']))} is narrower: ${L(p['length'])} of its edge is not rounded fully.`,
  // edge breaks EB1 (proposal-edge-finishes.md § DFM)
  'dfm.edgeBreakEmpty': () => 'No edges yet: pick the edges to break.',
  'dfm.edgeBreakTarget': (p, _L, name) =>
    `${name.item(String(p['edgeOf']))} is not chamfered: ${EDGE_BREAK_WHY[String(p['reason'])] ?? 'its edge cannot take this chamfer'}.`,
  // RE3: a later operation at the edge (proposal-real-edges.md § Storing an edge)
  'dfm.edgeBreakCutAway': (p, _L, name) =>
    p['lowered'] === true
      ? `${name.item(String(p['by']))} cuts this edge lower later and leaves it sharp there. Move the chamfer after it.`
      : `${name.item(String(p['by']))} cuts this edge away later.`,
  // RE4: the design shows the bevel, its toolpath cannot follow yet (proposal-real-edges.md § Slices)
  'dfm.edgeBreakNotCut': (p, L) => edgeBreakUncut(String(p['reason']), p, L),
  'dfm.edgeBreakPartly': (p, L) => edgeBreakUncut('unmade', p, L),
  'dfm.edgeBreakBeside': (p, L) => edgeBreakUncut('beside', p, L),
  'dfm.edgeBreakLeft': (p, L) => edgeBreakUncut('left', p, L),
  'dfm.edgeBreakInto': (p, L) =>
    `This bevel cuts into the part ${num(p['by']) > 0 ? `${L(p['by'])} too deep` : 'away from its edge'}: its program is stopped. Pick the edge again or chamfer it another way.`,
  'dfm.edgeBreakStale': (p, _L, name) => {
    const why = EDGE_STALE[String(p['reason'])]
    if (why !== undefined) return why
    // EB3b: a stock outline in the offcut; EB3d: single sides of a loop whose element count changed
    return p['offcut'] === true
      ? `${String(p['edge'])}'s outline is in the offcut${p['cutter'] === undefined ? '' : ` of ${String(p['cutter'])}`}: nothing of it is chamfered.`
      : p['sideCount'] !== undefined
        ? `${name.item(String(p['edgeOf']))}'s loop has ${String(p['count'])} sides now (${String(p['sideCount'])} when picked): pick its sides again.`
        : `${name.item(String(p['edgeOf']))} has no loop ${list(((p['loops'] as readonly number[] | undefined) ?? []).map(String))} any more: its other loops stay chamfered.`
  },
  // layer joints DF185 (layer-joints.md § DFM)
  'dfm.jointWallThin': (p, L) =>
    num(p['innerFlat']) < 0
      ? `The ${String(p['side'])} breaks into the inside: the wall is only ${L(p['wall'])} there. Make the joint narrower or the glue flat smaller.`
      : `The inner glue flat is only ${L(p['innerFlat'])} (the wall is ${L(p['wall'])}): the wall breaks away there. Make the joint narrower or the glue flat smaller.`,
  'dfm.lineTooDeep': (p, L) =>
    `The line is ${L(p['depth'])} deep but the tool cuts only ${L(p['cuts'])} deep. Make it shallower or pick a longer tool.`,
  'dfm.lineShallow': (p, L) =>
    `The line is only ${L(p['depth'])} deep at its shallowest: an uneven stock top can erase it.`,
  // engraved patterns E4 (engraved-patterns.md § DFM)
  'dfm.lineMerge': (p, L) =>
    `${num(p['wall']) > 0 ? `Two grooves leave only ${L(p['wall'])} between them` : 'Two grooves overlap'} (under ${L(p['limit'])}): the wall breaks away${num(p['count']) > 1 ? ` at ${num(p['count'])} places` : ''}. Make it shallower, use a narrower tool or space the lines further apart.`,
  // engraved pattern E3 (engraved-patterns.md § DFM)
  'dfm.engravingEmpty': () =>
    'No line lies inside the boundary less the margin: make the margin smaller or move the motif.',
  'dfm.engravingHeavy': (p, L) =>
    `${num(p['elements'])} lines and arcs, ${L(p['length'])} in all: the part updates more slowly.`,
  // text (docs/modes/text.md § Checks)
  // DF1405: the shape by name, its items as the Shapes window numbers them
  'dfm.shapeItemGone': (p) => {
    const item = (index: unknown, kind: unknown) =>
      shapeMessages.inspector.itemLabel(kind as ShapeItemKind, num(index) + 1)
    const kinds = (p['byKinds'] ?? []) as readonly string[]
    const by = ((p['byIndexes'] ?? []) as readonly number[]).map((n, i) => item(n, kinds[i]))
    const own = item(p['index'], p['kind'])
    const more = num(p['more'])
    return `Nothing is left of ${own} in ${String(p['shape'])}: ${list(by)} ${by.length === 1 ? 'takes' : 'take'} it away. Move ${own} below ${by.length === 1 ? 'it' : 'them'} in the list, or remove it.${more > 0 ? ` ${more === 1 ? 'One more item is' : `${more} more items are`} gone too.` : ''}`
  },
  'dfm.textMissingGlyphs': (p) =>
    `The font does not have ${String(p['characters'])}: left out. Change the text or pick another font.`,
  'dfm.textFont': (p) =>
    `The font ${String(p['font'])} cannot be read, so the letters are still those from before. Pick the font again or another one.`,
  'dfm.textNarrow': (p, L) =>
    `The groove is ${L(p['width'])} wide but strokes are only ${L(p['gap'])} apart (${String(p['characters'])}): letters fill in. Make the text larger, the depth smaller or use a sharper V-bit.`,
  // DF350: the other features by name (design order)
  'dfm.engravingCutsInto': (p, _L, name) =>
    `Grooves cut into ${intoNames(p['into'], name)}: widen the margin or move the pattern.`,
  'dfm.chamferTabs': (p, L, name) =>
    `The bottom bevel stops ${L(p['gap'])} short across each of the ${String(p['count'])} tabs of ${name.item(String(p['edgeOf']))}, so they keep holding the part. Finish those stretches by hand when you remove the tabs.`,
}

/** Why an edge break's target expands to nothing (`params.reason` of `dfm.edgeBreakTarget`). */
const EDGE_BREAK_WHY: Readonly<Record<string, string>> = {
  missing: 'it is no longer before this chamfer',
  notEdge: 'it has no edge to chamfer',
  side: 'pick the side that stays again',
  face: 'its edge is no longer on this face',
}

/** Why a split cuts a feature (`params.reason` of `design.split` rule `cutsFeature`). */
const CUTS: Readonly<Record<string, string>> = {
  line: 'A split line crosses it: it goes to the piece holding its centre and the other piece misses its part.',
  on: 'It starts on a face a piece does not have, so that piece leaves it out.',
  open: 'It is an open path crossed by a split line, so the piece leaves it out.',
  fillet: 'A split level cuts its floor fillet, which neither piece can make.',
  cone: 'A split level cuts its cone, which neither piece can make.',
  sideFace: 'It is on a side face: pieces do not take side-face operations yet.',
  chamferKey:
    'Its bevel runs past the split line along the outline and nicks a key: use a narrower chamfer or move the key.',
}

/**
 * `design.split` by its rule (split parts 4a, docs/modes/split-parts.md#dfm-near-a-split); lengths
 * in the project units, pieces by number.
 */
function splitText(p: DfmWarning['params'], L: (mm: unknown) => string, name: DfmNames): string {
  const op = typeof p['operationId'] === 'string' ? name.item(p['operationId']) : 'An operation'
  const size = (v: unknown) =>
    Array.isArray(v) ? (v as number[]).map((x) => L(x)).join(' × ') : '?'
  const piece = `Piece ${num(p['piece'])}`
  // a shape line (4e) by its number
  const line =
    typeof p['line'] === 'number'
      ? `split line ${num(p['line']) + 1}`
      : `the line at ${String(p['axis']).toUpperCase()} ${L(p['at'])}`
  switch (p['rule']) {
    case 'noOutline':
      return 'The part has no through outline profile, so the pieces are cut along the part’s edges. Add the outline first.'
    case 'cutsFeature':
      return `${op}: ${CUTS[String(p['reason'])] ?? 'a split cuts it.'}`
    case 'acrossJoint':
      return `The joint runs through ${list(((p['operationIds'] as string[] | undefined) ?? []).map((x) => name.item(x)))}: each piece gets its share, so its halves meet only as well as the joint does. Move the split to keep it whole.`
    case 'featureNear': {
      const at = [
        ...((p['nearX'] as number[] | undefined) ?? []).map((x) => `the line at X ${L(x)}`),
        ...((p['nearY'] as number[] | undefined) ?? []).map((y) => `the line at Y ${L(y)}`),
        ...((p['nearZ'] as number[] | undefined) ?? []).map((z) => `the level at Z ${L(z)}`),
        ...((p['nearLines'] as number[] | undefined) ?? []).map((i) => `split line ${num(i) + 1}`),
      ]
      return `${op} lies within ${L(p['limit'])} of ${at.length > 0 ? list(at) : 'a split'}: a thin wall at the joint. Move the split.`
    }
    case 'thinJoint': {
      if (p['what'] === 'fingerWidth')
        return `The fingers on ${line} are ${L(p['width'])} wide, less than ${L(p['limit'])} (3 × the outline tool's Ø): weak fingers. Use a smaller outline tool or a thicker part.`
      if (p['what'] === 'keyNeck')
        return `The key neck on ${line} is ${L(p['width'])} wide, less than ${L(p['limit'])} (3 × the outline tool's Ø): a weak key. Move the split.`
      const where = typeof p['level'] === 'number' ? `the level at Z ${L(p['level'])}` : line
      return typeof p['dowel'] === 'number'
        ? `The glue face at ${where} is ${L(p['width'])} wide at its narrowest, less than ${L(p['limit'])}: Ø${L(p['dowel'])} dowels fit only where it is wider.`
        : `The glue face at ${where} is ${L(p['width'])} wide at its narrowest, less than ${L(p['limit'])}: a weak butt joint. Move the split.`
    }
    case 'splitFramed':
      return 'The lines of this split count from the stock, so its pieces have their holes in the wrong place: do not cut them. Remake the pieces: every cut stays where it is.'
    case 'splitBar':
      return 'A round bar cannot be split yet: its pieces are blocks. Remove the split, or use a block as the stock.'
    case 'splitSlope':
      return 'The part has cuts on a slope: its pieces miss them or cannot be planned. Disable those cuts, or design the pieces as parts of their own.'
    // design review U9: these three fell back to "A split finding on this part."
    case 'keyFit': {
      const ab = Array.isArray(p['pieces']) ? (p['pieces'] as number[]).map(num) : []
      const pair = `pieces ${ab[0] ?? '?'} and ${ab[1] ?? '?'}`
      const r = Array.isArray(p['run']) ? (p['run'] as number[]).map(num) : [Number.NaN, Number.NaN]
      const run =
        typeof p['line'] === 'number'
          ? `${L(r[0])}–${L(r[1])} along it`
          : `${p['axis'] === 'x' ? 'Y' : 'X'} ${L(r[0])}–${L(r[1])}`
      // split lines as shapes (4e): joints go on straight segments only
      if (p['reason'] === 'curved')
        return `No ${p['joint'] === 'finger' ? 'fingers' : 'key'} on ${line} between ${pair}: they meet along arcs only, and joints go on straight segments. A butt joint there; give the line a straight stretch.`
      // fingers and half laps (split parts 4d)
      if (p['joint'] === 'halfLap')
        return `No half lap on ${line} between ${pair}: a feature or the part edge lies within the ${L(p['lap'])} lap or one tool Ø (${L(p['tool'])}) of it. A butt joint there; move the split or the feature.`
      if (p['joint'] === 'finger') {
        if (p['reason'] === 'near')
          return `No fingers on ${line} between ${pair} at ${run}: a feature or the part edge is within one tool Ø (${L(p['tool'])}) of a finger. A butt joint there; move the split or the feature.`
        if (p['reason'] === 'tool')
          return `The run of ${L(r[1]! - r[0]!)} on ${line} between ${pair} holds fingers only for a tool of Ø${L(p['maxTool'])} or smaller (the outline's is Ø${L(p['tool'])}): a butt joint there.`
        return `The run of ${L(r[1]! - r[0]!)} on ${line} between ${pair} is too short for fingers: a butt joint there.`
      }
      if (p['reason'] === 'near')
        return `No key on ${line} between ${pair} at ${run}: a feature or the part edge is within one tool Ø (${L(p['tool'])}) of every place.`
      if (p['reason'] === 'tool')
        return `The run of ${L(r[1]! - r[0]!)} on ${line} between ${pair} holds a key only for a tool of Ø${L(p['maxTool'])} or smaller (the outline's is Ø${L(p['tool'])}): no key there.`
      return `The run of ${L(r[1]! - r[0]!)} on ${line} between ${pair} is too short for a key: a butt joint there.`
    }
    case 'dowelFit': {
      const level = `level ${num(p['level']) + 1}`
      if (p['reason'] === 'outside')
        return `Dowel hole ${num(p['hole'])} is on no glue face of ${level}: it is left out.`
      if (p['reason'] === 'depth')
        return `The dowel holes at ${level} are ${L(p['depth'])} deep, more than the pieces there hold: they are cut shallower.`
      const ab = Array.isArray(p['pieces']) ? (p['pieces'] as number[]).map(num) : []
      const n = num(p['count'])
      return `The glue face at ${level} between pieces ${ab[0] ?? '?'} and ${ab[1] ?? '?'} has ${n} dowel${n === 1 ? '' : 's'}: 2 or more keep the pieces from turning.`
    }
    case 'dowelNear':
      return num(p['wall']) <= 0
        ? `Dowel hole ${num(p['hole'])} breaks into a feature or out of the glue face at level ${num(p['level']) + 1}. Place the dowels again or move the hole.`
        : `Dowel hole ${num(p['hole'])} leaves ${L(p['wall'])} of wall, less than ${L(p['limit'])}, to an edge or a feature. Move the hole.`
    case 'tabsOnJoint': {
      const pieces = (p['pieces'] as number[] | undefined) ?? []
      const one = p['count'] === 1
      return `${num(p['count'])} ${one ? 'tab stands' : 'tabs stand'} on a joint of ${pieces.length === 1 ? 'piece' : 'pieces'} ${list(pieces.map(String))}: no other place holds. Trim ${one ? 'it' : 'them'} flush, or the pieces do not close.`
    }
    case 'sliver':
      return `${piece} is a sliver: ${L(p['narrow'])} at its narrowest, ${Math.round(num(p['share']) * 1000) / 10} % of the part. Move or remove a split.`
    case 'thinFrame':
      return `The outline’s slot (${L(p['slot'])}) in a margin of ${L(p['margin'])} leaves ${num(p['frame']) > 0 ? `a frame of ${L(p['frame'])}` : 'no frame'} round the pieces, so their tabs hold on to ${num(p['frame']) > 0 ? 'little' : 'nothing'}. Set the margin to ${L(p['least'])} or more.`
    case 'noStock':
      return `${piece}: its blank ${size(p['blank'])} fits no library stock; ${String(p['nearest'])} is ${L(p['short'])} short. It uses its own blank.`
    case 'outsideTravel':
      return `${piece}: its blank ${size(p['blank'])} is larger than the travel of ${list(((p['machines'] as string[] | undefined) ?? []).map(String))}. Add a split.`
    case 'fitsWhole':
      return `The whole part (${size(p['size'])} with margins) fits ${String(p['stock'])} and the machine: the split may be unnecessary.`
  }
  return 'A split finding on this part.'
}

/** Hole feature size fields in `dfm.holeCustomSize`. */
const HOLE_FIELD: Readonly<Record<string, string>> = {
  diameter: 'Hole Ø',
  cbDiameter: 'Counterbore Ø',
  cbDepth: 'Counterbore depth',
  csDiameter: 'Countersink Ø',
  csAngle: 'Countersink angle',
}

/** What a tool type rule asks for (`params.needs` of `dfm.toolUnfit`). */
const NEEDS: Readonly<Record<string, string>> = {
  flatEndMill: 'a flat end mill',
  endMill: 'a flat or bull-nose end mill',
  drillOrFlat: 'a drill or a flat end mill',
  // DF1294
  spotVBit: 'a V-bit (the hole is a spot)',
  drillOrSpot: 'a drill or a flat end mill, or the bottom Spot for a V-bit',
  // DF1198: a Line that is cut
  lineCutTool: 'a flat end mill (a cut Line is a slot with straight walls)',
}

/**
 * `dfm.toolUnfit` by its failed fit rule, from the rule's values (mm) in the project units
 * (design-v0.2.md § DFM with the tool; values: src/core/geometry/tool-fit.ts `ToolUnfit.values`).
 */
function toolUnfitText(p: DfmWarning['params'], L: (mm: unknown) => string): string {
  const tool = String(p['tool'])
  const has = (k: string) => typeof p[k] === 'number'
  switch (p['rule']) {
    case 'cornerRadius':
      if (has('cornerRadius'))
        return `Corner radius ${L(p['cornerRadius'])} is smaller than the radius of the ${tool} (${L(p['toolRadius'])}).`
      break
    case 'width':
      if (has('size'))
        return p['feature'] === 'slot'
          ? `The ${tool} is wider than the slot (${L(p['size'])}).`
          : `The ${tool} is wider than the pocket at its narrowest (${L(p['size'])}).`
      break
    case 'floorRadius':
      if (has('floorRadius'))
        return num(p['floorRadius']) > 0
          ? `Floor radius ${L(p['floorRadius'])} needs a bull-nose end mill with corner radius ${L(p['floorRadius'])}; the ${tool} does not have it.`
          : `The ${tool} leaves a ${L(p['toolCornerRadius'])} fillet on the floor; the floor radius is 0.`
      break
    case 'diameter':
      if (has('spotDiameter'))
        return `The ${tool} (Ø ${L(p['toolDiameter'])}) is narrower than the Ø ${L(p['spotDiameter'])} spot. Use a wider V-bit or a smaller spot.`
      if (has('holeDiameter'))
        return p['boring'] === true
          ? `Helical boring of the Ø ${L(p['holeDiameter'])} hole needs a flat end mill ${boreRange(num(p['holeDiameter']), L)}; the ${tool} is not.`
          : `The ${tool} does not match the Ø ${L(p['holeDiameter'])} hole.`
      if (has('edgeDiameter'))
        return `A stepped countersink needs an end mill smaller than the Ø ${L(p['edgeDiameter'])} hole; the ${tool} is not.`
      break
    case 'type': {
      const needs = String(p['needs'])
      if (needs === 'notDrill') return 'A drill cannot make a flat bottom: use a flat end mill.'
      if (needs === 'drill') return 'An end mill cannot make a drill-point bottom: use a drill.'
      if (NEEDS[needs] !== undefined)
        return `The ${tool} cannot make this operation: it needs ${NEEDS[needs]}.`
      break
    }
    case 'reach':
      if (has('reach'))
        return `The ${tool} reaches ${L(p['reach'])}; the operation is ${L(p['depth'])} deep.`
      break
    // DF89: the walls are deeper than the flutes and the shank is not narrower than the cutter
    case 'flutes':
      if (has('fluteLength') && p['margin'] === 0)
        return `The ${tool} has ${L(p['fluteLength'])} flutes; the spot is ${L(p['depth'])} deep. Use a smaller spot.`
      if (has('fluteLength'))
        return `The ${tool} has ${L(p['fluteLength'])} flutes; the walls are ${L(p['depth'])} deep (${L(p['margin'])} kept spare) and its shank ${has('shankDiameter') ? `(Ø ${L(p['shankDiameter'])}) is not narrower than the cutter` : 'Ø is not in the library'}, so the shank would rub the wall. Use a tool with longer flutes.`
      break
    // chamfers (design-v0.4.md § Chamfer operation, Fit; DF142 levels)
    case 'angle':
      if (has('toolAngle'))
        return `The ${tool} is ${num(p['toolAngle'])}°; the ${p['spot'] === undefined ? 'chamfer' : 'spot'} is ${num(p['angle'])}°.`
      break
    case 'tip':
      if (has('spotDiameter'))
        return `The flat tip of the ${tool} (Ø ${L(p['tipDiameter'])}) is not smaller than the Ø ${L(p['spotDiameter'])} spot. Use a more pointed V-bit or a larger spot.`
      if (has('tipDiameter'))
        return `The tip of the ${tool} (Ø ${L(p['tipDiameter'])}) is not smaller than the Ø ${L(p['edgeDiameter'])} edge.`
      break
    case 'slant':
      return `The ${tool} has no cutting edge for this chamfer.`
    case 'shank':
      if (has('shankDiameter'))
        return `The ${tool} is too small to cut the chamfer in one pass, and its shank (Ø ${L(p['shankDiameter'])}) is wider than its cone (Ø ${L(p['toolDiameter'])}): in levels the shank would rub the bevel.`
      break
    case 'bore':
      return `The ${tool} is smaller than the Ø ${L(p['diameter'])} chamfer, and cutting it in levels needs the hole's core removed first: the edge leaves it, so the shank would enter it.`
    // DF429, DF679: the chamfer's tool and a wall around it
    case 'recess':
      if (p['spot'] !== undefined)
        return `The ${tool} would cut into the wall beside the spot: it is ${L(p['coneReach'])} wide from its axis, and the wall is ${L(p['clearance'])} away. Use a narrower V-bit or make the spot before the pocket.`
      if (has('coneReach'))
        return `The ${tool} would cut into the wall around the chamfer: it reaches ${L(p['coneReach'])} past the chamfer's edge, and the wall is ${L(p['clearance'])} away. Use a smaller tool or widen the recess.`
      break
    // DF678: the chamfer itself is deeper than the board
    case 'through':
      if (has('limit'))
        return `The ${tool} would cut into what lies under the board: the chamfer is ${L(p['depth'])} deep, and the tip may go ${L(p['limit'])} below its face. Use a smaller chamfer or thicker stock.`
      break
    // DF108: a pattern's roughing tool clears the cells' middles, so it is well under their width
    case 'letters':
      return `The ${tool} leaves ${Math.round(num(p['share']) * 100)} % of the letters uncut.`
    case 'roughingWidth':
      if (has('size'))
        return `The ${tool} is too wide to rough the cells: at most ${L(num(p['size']) * num(p['share']))} (${num(p['share'])} × the widest cell, ${L(p['size'])}).`
      break
  }
  return `The ${tool} does not fit.`
}

/** Parameters whose value is a count, not a length (suggestions are plain numbers). */
const COUNT_PARAMETERS = new Set(['tabs.count'])

/**
 * Hardening DF228 RL10 (labels, not sentences): a DFM warning's short title where it shows at its
 * field (the support area under the field: the title, the sentence behind its (i)); one per code,
 * typed as a `Record` so a new code fails the typecheck until it has one. No full stop, at most 40
 * characters (messages/copy.test.ts).
 */
export const DFM_TITLES: Readonly<Record<DfmWarningCode, string>> = {
  'dfm.loosePiece': 'Piece comes loose',
  'dfm.retainedRemoved': 'Tabs cut away',
  'dfm.surfaceCutAway': 'Starts from a cut-away surface',
  'dfm.modelDiffers': 'Differs from the model',
  'dfm.facingDeep': 'Deep facing',
  'dfm.pocketNoToolFits': 'No tool fits',
  'dfm.pocketDeepNarrow': 'Deep, narrow pocket',
  'dfm.cornerSharp': 'Sharp inside corner',
  'dfm.cornerTooSmall': 'Corner tighter than any tool',
  'dfm.floorRadiusNoTool': 'No tool for the floor radius',
  'dfm.holeOutsideStock': 'Hole outside the stock',
  'dfm.holeNoTool': 'No tool for the hole',
  'dfm.holeDeep': 'Deep hole',
  'dfm.slotLeavesStock': 'Tabs hold nothing',
  'dfm.slotOpensStock': 'Slot runs out of the stock',
  'dfm.slotNoTool': 'Slot narrower than any tool',
  'dfm.tabsNone': 'No tabs',
  'dfm.tabsOne': 'Held by one tab',
  'dfm.tabsUnused': 'Tabs not built',
  'dfm.tabsThin': 'Tabs too thin',
  'dfm.tabsThick': 'Tabs reach the stock face',
  'dfm.tabsTall': 'Tabs too tall',
  'dfm.tabsMerge': 'Tabs merge',
  'dfm.profileBandLeft': 'Stock left outside the slot',
  'dfm.skinThin': 'Skin too thin',
  'dfm.skinThick': 'Skin too thick',
  'dfm.reliefNoTool': 'Corner reliefs without a tool',
  'dfm.reliefBreaks': 'Thin wall at a corner relief',
  'dfm.reliefGone': 'Picked corners gone',
  'dfm.reliefUnneeded': 'No corner to relieve',
  'dfm.reach': 'No tool reaches',
  'dfm.setups': 'Several setups',
  'dfm.toolUnfit': 'Tool does not fit',
  'dfm.toolNotInLibrary': 'Tool not in the library',
  'dfm.noFittingTool': 'No tool fits',
  'dfm.stockLimit': 'Stock changed',
  'dfm.restMaterial': 'Material left uncut',
  'dfm.shapeOutsideFace': 'Shape outside the face',
  'dfm.shapeHeavy': 'Heavy shape',
  'dfm.markCutAway': 'Mark cut away',
  'dfm.finishCutAway': 'Finish cut away',
  'dfm.markFillOpen': 'Nothing to fill',
  'dfm.roughingNoGain': 'Roughing gains nothing',
  'dfm.holeCustomSize': 'Size differs from the table',
  'dfm.countersinkStepped': 'Stepped countersink',
  'dfm.chamferTooDeep': 'Chamfer too deep',
  'dfm.chamferNoTool': 'No chamfer mill fits',
  'dfm.chamferMeets': 'Bevels meet',
  'dfm.chamferIncomplete': 'Chamfer incomplete',
  'dfm.filletTooDeep': 'Fillet too deep',
  'dfm.filletNoTool': 'No rounding tool',
  'dfm.filletMeets': 'Rounds meet',
  'dfm.filletIncomplete': 'Fillet incomplete',
  'dfm.edgeBreakEmpty': 'No edges',
  'dfm.edgeBreakTarget': 'Edge not chamfered',
  'dfm.edgeBreakStale': 'Edge gone',
  'dfm.edgeBreakCutAway': 'Edge cut away later',
  'dfm.edgeBreakNotCut': 'Not cut in Plan',
  'dfm.edgeBreakPartly': 'Edge partly sharp',
  'dfm.edgeBreakBeside': 'Bevel ends at a wall',
  'dfm.edgeBreakLeft': 'Edge not cut whole',
  'dfm.edgeBreakInto': 'Bevel cuts into the part',
  'dfm.jointWallThin': 'Wall too thin',
  'dfm.chamferTabs': 'Bevel stops at the tabs',
  'dfm.cloneOutsideStock': 'Clones outside the stock',
  'dfm.cloneDuplicate': 'Duplicate positions',
  'dfm.cloneMisplaced': 'Copies in the wrong place',
  'dfm.cloneOverlap': 'Instances overlap',
  'dfm.clonesHeavy': 'Many cloned operations',
  'dfm.slotIntoOutline': 'Slot cuts into another part',
  'dfm.slotCutsTabs': 'Slot cuts off tabs',
  'dfm.slotWebThin': 'Thin web between slots',
  'dfm.tabsRelocated': 'Tabs moved',
  'dfm.tabsNoHold': 'Tabs hold nothing',
  'dfm.lineTooDeep': 'Line deeper than the tool',
  'dfm.lineShallow': 'Shallow line',
  'dfm.lineMerge': 'Grooves merge',
  'dfm.engravingEmpty': 'No line inside',
  'dfm.shapeItemGone': 'Shape item cut away whole',
  'dfm.engravingHeavy': 'Heavy engraving',
  'dfm.engravingCutsInto': 'Grooves cut into a feature',
  'dfm.textMissingGlyphs': 'Characters missing in the font',
  'dfm.textFont': 'Font cannot be read',
  'dfm.textNarrow': 'Letters fill in',
  'dfm.patternEmpty': 'No cell fits',
  'dfm.patternHeavy': 'Heavy pattern',
  'dfm.patternThinWeb': 'Thin web',
  'dfm.patternCutsInto': 'Cells cut into a feature',
  'dfm.patternTallWeb': 'Tall web',
  'design.split': 'Near a split',
  'dfm.partOutsideStock': 'Part outside the stock',
  'dfm.outsideBar': 'Part outside the bar',
  'dfm.outsidePart': 'Cut outside the part',
  'dfm.outlineMismatch': 'Outline does not match the part',
  'dfm.notCutFree': 'Part not cut free',
  'dfm.partsOverlap': 'Parts overlap',
  'dfm.cutsOtherPart': 'Cuts another part',
}
export const UNKNOWN_DFM_TITLE = 'Check'

/**
 * Hardening DF228 RL10 (DFM cards): `design.split` covers a dozen checks (`splitText`), so it is
 * titled by its rule (and, where one rule covers several, its `what`, `joint` or `reason`); a rule
 * not listed keeps `DFM_TITLES['design.split']`. Same limits as `DFM_TITLES`.
 */
export const SPLIT_TITLES: Readonly<Record<string, string>> = {
  noOutline: 'No through outline',
  cutsFeature: 'Split cuts a feature',
  featureNear: 'Feature near a split',
  acrossJoint: 'Feature across the joint',
  'thinJoint.fingerWidth': 'Weak fingers',
  'thinJoint.keyNeck': 'Weak key',
  thinJoint: 'Thin glue face',
  'keyFit.halfLap': 'No half lap',
  'keyFit.finger': 'No fingers',
  keyFit: 'No key',
  'dowelFit.outside': 'Dowel off the glue face',
  'dowelFit.depth': 'Dowels cut shallower',
  dowelFit: 'Too few dowels',
  dowelNear: 'Dowel near an edge',
  tabsOnJoint: 'Tabs on a joint',
  sliver: 'Sliver piece',
  thinFrame: 'Thin frame round the pieces',
  splitFramed: 'Pieces in the wrong place',
  splitBar: 'Split round bar',
  splitSlope: 'Pieces lack the slope',
  noStock: 'No stock fits the piece',
  outsideTravel: 'Piece exceeds the travel',
  fitsWhole: 'Split may be unnecessary',
}

function splitTitle(p: DfmWarning['params']): string | undefined {
  const rule = String(p['rule'])
  const sub =
    rule === 'thinJoint'
      ? p['what']
      : rule === 'keyFit'
        ? p['joint']
        : rule === 'dowelFit'
          ? p['reason']
          : undefined
  return (
    (typeof sub === 'string' ? SPLIT_TITLES[`${rule}.${sub}`] : undefined) ?? SPLIT_TITLES[rule]
  )
}

/** DFM warnings are soft or hard; the error tier is for plan errors (task 3.7). */
export type WarningTier = 'soft' | 'hard' | 'error'

export const dfmMessages = {
  /** The warning's sentence in the project unit system (fallback: the core's English text). */
  text(w: DfmWarning, units: UnitSystem, name: DfmNames): string {
    const render = TEXT[w.code]
    const L = (mm: unknown) => {
      const n = num(mm)
      return Number.isFinite(n) ? lengthSource(n, units) : '?'
    }
    return render === undefined ? w.message : render(w.params, L, name, units)
  },
  /**
   * The warning's short title, at its field and on its card (DF228 RL10; `design.split` by its
   * rule, `SPLIT_TITLES`; a newer core's code: "Check").
   */
  title: (w: DfmWarning): string =>
    (w.code === 'design.split' ? splitTitle(w.params) : undefined) ??
    // DF545: no tabs and no frame: the part is held from below
    (w.code === 'dfm.slotLeavesStock' && w.params['tabs'] === 0 ? 'Held from below' : undefined) ??
    // DF544: the offcuts a profile leaves loose, counted
    (w.code === 'dfm.loosePiece' && typeof w.params['count'] === 'number' && w.params['count'] > 1
      ? `${w.params['count']} offcuts come loose`
      : undefined) ??
    (DFM_TITLES as Readonly<Record<string, string | undefined>>)[w.code] ??
    UNKNOWN_DFM_TITLE,
  tier: (w: DfmWarning): 'soft' | 'hard' => (w.severity === 'info' ? 'soft' : 'hard'),
  /**
   * The value a suggestion applies, as a source for the parameter, rounded so it satisfies the
   * suggestion; undefined when it cannot be applied to one field.
   */
  suggestionSource(w: DfmWarning, units: UnitSystem): string | undefined {
    const s = w.suggestion
    if (s === undefined || w.parameter === undefined) return undefined
    if (COUNT_PARAMETERS.has(w.parameter))
      return String(s.relation === 'atLeast' ? Math.ceil(s.value) : Math.floor(s.value))
    // `tool`: the size the operation would need, not a value of the field (F5 offers tools)
    if (
      w.parameter === 'shape' ||
      w.parameter === 'center' ||
      w.parameter === 'tabs' ||
      w.parameter === 'tool'
    )
      return undefined
    return lengthSource(s.value, units, s.relation === 'atLeast' ? 'up' : 'down')
  },
  /** Fix button: "Use ≥ 3.2 mm" ("Apply" names only project Apply, apply.md#keyboard). */
  useValue: (relation: 'atLeast' | 'atMost', source: string): string =>
    `Use ${relation === 'atLeast' ? '≥' : '≤'} ${source}`,
  /** The fix button of `w` for its `suggestionSource`: tabs down to 0 are "No tabs" (DF1616). */
  fixLabel(w: DfmWarning, source: string): string {
    return w.parameter === 'tabs.count' && source === '0'
      ? 'No tabs'
      : dfmMessages.useValue(w.suggestion?.relation ?? 'atLeast', source)
  },
  /** PFQ5 (stock and part PF5): `notCutFree`'s fix, an outside profile on the part's border. */
  addOutline: 'Add outline',
  /** Alpha UXD-05: `outlineMismatch`'s fix, the outline put on the part's border. */
  matchPart: 'Match the part',
  listTitle: 'Warnings',
  none: 'No warnings',
  checksPending: 'Geometry checks pending',
  dismiss: 'Dismiss',
  restore: 'Restore',
  compareModel: 'Compare',
  dismissed: (n: number) => `${n} dismissed`,
  /** DF182: one row for a finding repeated on every position of a clone group. */
  group: {
    subject: (of: string, n: number) => `${of} — ${n} instances`,
    show: (n: number) => `Show the ${n} instances`,
    hide: 'Hide the instances',
    list: (of: string) => `Instances of ${of}`,
    /** A field's message repeated for each instance of a clone group, once. */
    repeated: (text: string, n: number) => `${text} (${n} instances)`,
  },
  show: 'Show',
  hide: 'Hide',
  /** A list's count: its warnings; with none, its notes (UXD-15: "0 warnings" over two rows). */
  count: (n: number, notes = 0) =>
    n === 0 && notes > 0
      ? notes === 1
        ? '1 note'
        : `${notes} notes`
      : n === 1
        ? '1 warning'
        : `${n} warnings`,
  severity: { soft: 'Note', hard: 'Warning', error: 'Error' } satisfies Record<WarningTier, string>,
} as const
