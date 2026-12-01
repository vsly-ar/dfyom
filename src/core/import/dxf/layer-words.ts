/**
 * What a DXF layer's name says (IM3, IQ7): a number is a depth or a thickness, words from a small
 * language-neutral table refine the role. Hints only: they are shown "from the layer name" and
 * never applied without the user's (or agent's) send. The table is data, extended on request.
 * Doc: docs/modes/import.md#layer-mapping
 */

/** A layer's machining role (import.md § Layer mapping). */
export type LayerRole =
  'outline' | 'opening' | 'pocket' | 'step' | 'groove' | 'drill' | 'info' | 'ignore'

/** The word table: whole name tokens (upper case, split at anything but letters and digits). */
export const LAYER_WORDS = {
  through: ['THROUGH', 'THRU', 'CUT', 'PASANTE', 'DURCH', 'TRAVERSANT'],
  pocket: ['POCKET', 'PROF', 'DEPTH', 'REBAJE', 'TASCHE', 'POCHE'],
  outline: ['OUTLINE', 'CONTOUR', 'CONTORNO', 'KONTUR'],
  groove: ['ENGRAVE', 'GROOVE', 'MUESCA', 'EJE', 'CENTER', 'CENTRE'],
  thickness: ['THICK', 'ESPESOR', 'STARKE', 'EPAISSEUR', 'ALTO', 'HEIGHT'],
  info: ['REF', 'REFERENCIA', 'INFO'],
  // IM10: an edge to round over is not 2.5D (IQ11): reported, never cut from the drawing
  roundOver: ['REDONDEAR', 'ROUND', 'ROUNDOVER', 'FILLET', 'ABRUNDEN', 'ARRONDIR', 'CONGE'],
} as const

export type LayerWord = keyof typeof LAYER_WORDS

export interface NameHint {
  /** The word groups found, in table order. */
  readonly words: readonly LayerWord[]
  /** The name's number read as a depth (no thickness word), mm. */
  readonly depth?: number
  /** The name's number read as a thickness (a thickness word or `H<number>`), mm. */
  readonly thickness?: number
  /** `R<number>`: a radius (a round-over's), mm; never a depth. */
  readonly radius?: number
}
/**
 * Numbers standing alone between separators: `17_00`, `2,00` (`_` or `,` as the decimal mark
 * only before exactly two digits), `3.5`, `40`; `H` before one (`H9_00`) makes it a thickness,
 * `R` a radius (`R2_00`). Digits glued to other letters (`LAYER1`) are no number, nor are the
 * decimals after them (`LAYER1_50`'s `50`, IM10).
 */
const NUMBER =
  /(?:^|[^A-Z0-9])(?<![A-Z][0-9]+[_,])([HR]?)(\d+)(?:[_,](\d{2})(?![0-9])|\.(\d+))?(?=$|[^A-Z0-9])/g

/** The hint of a layer name. */
export function nameHint(name: string): NameHint {
  const upper = name.toUpperCase()
  const tokens = upper.split(/[^A-Z0-9]+/).filter((t) => t.length > 0)
  const words = (Object.keys(LAYER_WORDS) as LayerWord[]).filter((w) =>
    tokens.some((t) => (LAYER_WORDS[w] as readonly string[]).includes(t)),
  )
  // the last number stands for the layer (LAYER1_ABAJO_REBAJE_2_00 → 2)
  let value: number | undefined
  let thickness: number | undefined
  let radius: number | undefined
  for (const m of upper.matchAll(NUMBER)) {
    const frac = m[3] ?? m[4]
    const v = Number(frac === undefined ? m[2]! : `${m[2]!}.${frac}`)
    if (!Number.isFinite(v)) continue
    if (m[1] === 'H') thickness = v
    else if (m[1] === 'R') radius = v
    else value = v
  }
  if (value !== undefined && words.includes('thickness')) thickness = value
  return {
    words,
    ...(value !== undefined && thickness === undefined ? { depth: value } : {}),
    ...(thickness === undefined ? {} : { thickness }),
    ...(radius === undefined ? {} : { radius }),
  }
}

/** An information layer by its name (reference words, a round-over): never cut, never a part. */
export function isInfoLayer(name: string): boolean {
  const { words } = nameHint(name)
  return words.includes('info') || words.includes('roundOver')
}

/** A number token, also with a thickness or radius letter (`17`, `00`, `H9`, `R2`). */
const NUMBER_TOKEN = /^[HR]?\d+$/i

/**
 * A readable part name from a layer name (IM10 F10, DF190): the name's words without the table's
 * words (thickness, depth, role) and its numbers, `DIVISION_TRASERA_ESPESOR_4_00` → "Division
 * trasera"; an all-capitals name goes to sentence case. A name that is nothing but table words
 * and numbers stays as it is.
 */
export function readableLayerName(name: string): string {
  const words = new Set<string>(Object.values(LAYER_WORDS).flat())
  const kept = name
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0 && !NUMBER_TOKEN.test(t) && !words.has(t.toUpperCase()))
  if (kept.length === 0) return name
  const joined = kept.join(' ')
  if (joined !== joined.toUpperCase()) return joined
  const lower = joined.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}
