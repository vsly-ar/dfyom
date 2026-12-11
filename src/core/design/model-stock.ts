// The stock sized to a model (UX audit 3 H1, H2): one rule for every "stock from the model" path
// (a reference-first start, the model dialog's "Size to model", the Reference panel's "Size
// stock to model", a STEP body's new part). Length and width are the model's box plus a margin
// on each side, rounded up to 0.1 mm; the thickness is the model's height unless the real board
// is given. The margin leaves room for an outline profile: the smallest flat end mill of the
// library plus 4 mm, or 10 mm without one. Pure; the library lookup takes the command context.
// Doc: docs/modes/reference-model.md#stock-to-model
import { Tool } from '../library/tool'
import type { QueryContext } from '../commands/context'
import type { StockSize } from './reference'

/** The margin (mm per side, X and Y) when the library has no flat end mill. */
export const MODEL_MARGIN_NO_TOOL_MM = 10
/** Kept beside the outline's slot (mm): the margin is the end mill Ø plus this. */
export const MODEL_MARGIN_TOOL_EXTRA_MM = 4

/** A margin below this (mm) reads as 0: the model touches the stock's side. */
export const MARGIN_EPS_MM = 1e-3

export interface Extent {
  readonly x: number
  readonly y: number
  readonly z: number
}

/** The default margin per side (mm): the end mill Ø + 4 mm rounded up to 1 mm, else 10 mm. */
export function modelStockMargin(smallestEndMill: number | undefined): number {
  if (smallestEndMill === undefined || !(smallestEndMill > 0)) return MODEL_MARGIN_NO_TOOL_MM
  return Math.ceil(smallestEndMill + MODEL_MARGIN_TOOL_EXTRA_MM - 1e-6)
}

/** The smallest flat end mill of the library (mm), if any. */
export function smallestFlatEndMill(ctx: Pick<QueryContext, 'services'>): number | undefined {
  const library = ctx.services.library
  if (library === undefined) return undefined
  let best: number | undefined
  for (const item of library.list('tool').items) {
    const t = item.values
    if (!(t instanceof Tool) || t.type !== 'flatEndMill') continue
    const d = t.diameter.canonical
    if (d > 0 && (best === undefined || d < best)) best = d
  }
  return best
}

/** Rounded up to 0.1 mm (a meshed round side reads a few µm short). */
export const upToTenth = (mm: number): number => Math.ceil(mm * 10 - 1e-6) / 10

/**
 * The stock for a model of `extent` (mm): length and width = extent + 2 × margin, up to 0.1 mm;
 * thickness = `thickness` or the model's height.
 */
export function stockForModel(extent: Extent, margin: number, thickness?: number): StockSize {
  return {
    length: upToTenth(extent.x + 2 * margin),
    width: upToTenth(extent.y + 2 * margin),
    thickness: thickness ?? extent.z,
  }
}

/** How a model of `extent` sits on `stock` when centred (the default fit). */
export interface CentredFit {
  /** Inside the stock in X, Y and Z. */
  readonly fits: boolean
  /** The smaller free side in X and Y (mm, 0 when touching; negative when it sticks out). */
  readonly margin: number
  /** By how much it sticks out per axis (mm, both sides added; 0 inside). */
  readonly over: Extent
}

export function centredFit(extent: Extent, stock: StockSize): CentredFit {
  const over = {
    x: Math.max(0, extent.x - stock.length),
    y: Math.max(0, extent.y - stock.width),
    z: Math.max(0, extent.z - stock.thickness),
  }
  const fits = over.x <= MARGIN_EPS_MM && over.y <= MARGIN_EPS_MM && over.z <= MARGIN_EPS_MM
  const margin = Math.min(stock.length - extent.x, stock.width - extent.y) / 2
  return { fits, margin: Math.abs(margin) < MARGIN_EPS_MM ? 0 : margin, over }
}

/** The smaller free side in X and Y of a placed box on the stock (mm; negative when outside). */
export function placedMargin(placed: { min: Extent; max: Extent }, stock: StockSize): number {
  const m = Math.min(
    placed.min.x,
    placed.min.y,
    stock.length - placed.max.x,
    stock.width - placed.max.y,
  )
  return Math.abs(m) < MARGIN_EPS_MM ? 0 : m
}

/** The fitted height: on the stock bottom when the stock is the model's height, else at the top. */
export const fitZFor = (thickness: number, height: number): 'bottom' | 'top' =>
  Math.abs(thickness - height) < MARGIN_EPS_MM ? 'bottom' : 'top'

/** The extent (mm) of a box. */
export const extentOfBox = (b: { min: Extent; max: Extent }): Extent => ({
  x: b.max.x - b.min.x,
  y: b.max.y - b.min.y,
  z: b.max.z - b.min.z,
})

/**
 * "Size stock to model" for a placed reference (UX audit 3 H2): the stock for its placed box and
 * how to fit it. The stock's thickness is kept while the model's height fits in it (a measured
 * board), else it becomes the model's height.
 */
export function stockToPlaced(
  placed: { min: Extent; max: Extent },
  margin: number,
  thickness: number,
): { readonly stock: StockSize; readonly z: 'bottom' | 'top' } {
  const e = extentOfBox(placed)
  const t = e.z <= thickness + MARGIN_EPS_MM ? thickness : e.z
  return { stock: stockForModel(e, margin, t), z: fitZFor(t, e.z) }
}
