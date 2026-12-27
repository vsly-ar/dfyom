/**
 * Which functions a query means: every word is looked up in a function's name, the words people
 * use for it (`search-words.ts`), its summary, and its arguments (names, values, descriptions).
 * No word is required: functions rank by how much of the query they answer, rare words counting
 * more, so a word the API does not know costs places and never the whole answer.
 * Doc: docs/architecture/llm-api.md#search
 */
import { SEARCH_WORDS } from './search-words'
import type { AgentTool, JsonObject } from './tools'

/**
 * Most `.d.ts` chars one `api_search` returns (`detail: "types"`): types are added in match order
 * while they fit (the first always), the rest come as summaries with a `note` (C7 M2).
 */
export const SEARCH_TYPES_BUDGET_CHARS = 12_000

/** How much a word counts by where it stands. */
const WEIGHT = { name: 8, word: 7, summary: 4, value: 2, description: 1 } as const
/** A word that only begins like the one asked for (`helic` for `helical`). */
const PREFIX_SHARE = 0.6
/** Below this share of the best score, a function that misses a word is noise. */
const NOISE = 0.35
/** Words that say nothing about the function. */
const STOP = new Set(
  'a an and are at be by can do does for from get how i in into is it its me my of on or that the their this to up use want what when where which with you'.split(
    ' ',
  ),
)

export interface SearchHits {
  /** Best first: indices into the tools. */
  readonly found: readonly number[]
  /** Words of the query that no function has anywhere. */
  readonly unmatched: readonly string[]
  /** The best answer has every word of the query. */
  readonly complete: boolean
}

const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** The words of a text, camelCase and digits apart from letters kept together (`g54`, `m6`). */
export function searchWords(text: string): string[] {
  return text
    .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9$]+/)
    .filter((w) => w.length > 0)
}

/** One form for `tabs`/`tab`, `roughing`/`rough`, `threaded`/`thread`, `cutter`/`cut`. */
export function stem(word: string): string {
  if (word.length <= 3 || /\d/.test(word)) return word
  let w = word
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`
  if (/(ss|sh|ch|x)es$/.test(w)) w = w.slice(0, -2)
  else if (w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1)
  for (const end of ['ing', 'ed'])
    if (w.endsWith(end) && w.length - end.length >= 3) {
      w = w.slice(0, -end.length)
      // cutting → cut, but milling → mill
      if (/([bdgmnprt])\1$/.test(w)) w = w.slice(0, -1)
      break
    }
  return w.length > 3 && w.endsWith('e') ? w.slice(0, -1) : w
}

type Weights = Map<string, number>

function put(into: Weights, text: string, weight: number): void {
  for (const raw of searchWords(text)) {
    const w = stem(raw)
    if ((into.get(w) ?? 0) < weight) into.set(w, weight)
  }
}

/** Argument names, enum values and descriptions, wherever they stand in the schema. */
function putSchema(into: Weights, node: unknown): void {
  if (Array.isArray(node)) {
    for (const n of node) putSchema(into, n)
    return
  }
  if (!isObject(node)) return
  for (const [k, v] of Object.entries(node)) {
    if (k === 'description' && typeof v === 'string') put(into, v, WEIGHT.description)
    else if (k === 'const' && typeof v === 'string') put(into, v, WEIGHT.value)
    else if (k === 'enum' && Array.isArray(v)) put(into, v.join(' '), WEIGHT.value)
    else if ((k === 'properties' || k === '$defs') && isObject(v)) {
      if (k === 'properties') put(into, Object.keys(v).join(' '), WEIGHT.value)
      for (const c of Object.values(v)) putSchema(into, c)
    } else putSchema(into, v)
  }
}

function weightsOf(t: AgentTool): Weights {
  const out: Weights = new Map()
  putSchema(out, t.fullInputSchema)
  put(out, t.description, WEIGHT.summary)
  for (const [key, words] of Object.entries(SEARCH_WORDS))
    if (key === t.name || (key.endsWith('.') && t.name.startsWith(key)))
      put(out, words, WEIGHT.word)
  put(out, t.name, WEIGHT.name)
  return out
}

/** The search of `tools`; the index is made on the first query. */
export function functionSearch(tools: readonly AgentTool[]): (query: string) => SearchHits {
  let index: Weights[] | undefined
  return (query) => {
    index ??= tools.map(weightsOf)
    const all = [...new Set(searchWords(query))]
    const telling = all.filter((w) => !STOP.has(w))
    const terms = telling.length > 0 ? telling : all
    const scores = new Array<number>(tools.length).fill(0)
    const has = new Array<number>(tools.length).fill(0)
    const unmatched: string[] = []
    for (const term of terms) {
      const s = stem(term)
      const hits = index.map((weights) => {
        const exact = weights.get(s) ?? 0
        let begins = 0
        for (const [w, weight] of weights)
          if (weight > begins && w.length > s.length && w.startsWith(s)) begins = weight
        return Math.max(exact, begins * PREFIX_SHARE)
      })
      const count = hits.filter((h) => h > 0).length
      if (count === 0) {
        unmatched.push(term)
        continue
      }
      const rare = Math.log(1 + tools.length / count)
      hits.forEach((h, i) => {
        if (h === 0) return
        scores[i] = scores[i]! + h * rare
        has[i] = has[i]! + 1
      })
    }
    // a function with half of the words counts half: one strong word does not beat them all
    const score = scores.map((s, i) => (s * has[i]!) / terms.length)
    const best = Math.max(0, ...score)
    const found = score
      .map((s, i) => ({ s, i }))
      .filter(({ s, i }) => s > 0 && (has[i] === terms.length || s >= best * NOISE))
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map(({ i }) => i)
    return { found, unmatched, complete: found.length > 0 && has[found[0]!] === terms.length }
  }
}
