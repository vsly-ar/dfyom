/**
 * The function someone meant by a name that is none: `design.pocket.create` → `design.pocket.add`.
 * Doc: docs/architecture/llm-api.md#refusals-with-the-next-step
 */
import { closest } from '../commands/args'

/** Verbs of other APIs and the ones used here for them. */
const VERBS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries({
    create: ['add', 'set', 'create'],
    new: ['add', 'create'],
    insert: ['add'],
    make: ['add', 'create'],
    edit: ['update', 'set'],
    modify: ['update', 'set'],
    change: ['update', 'set'],
    set: ['set', 'update'],
    delete: ['remove'],
    read: ['get', 'list'],
    show: ['get', 'list'],
    find: ['find', 'list', 'suggest'],
    search: ['list', 'suggest'],
    run: ['start', 'generate'],
    generate: ['generate', 'export'],
  }),
)
const MOST = 4

const segments = (name: string) => name.split('.')
const last = (name: string) => segments(name).at(-1)!

/** Up to four names of `names` that `name` may mean, best first; none when nothing is near. */
export function nearestFunctions(name: string, names: readonly string[]): string[] {
  const asked = segments(name.replaceAll('_', '.'))
  const verb = asked.at(-1)!
  const verbs = [verb, ...(VERBS.get(verb.toLowerCase()) ?? [])]
  const area = asked.slice(0, -1).join('.')
  const verbRank = (n: string) => {
    const i = verbs.indexOf(last(n))
    return i < 0 ? verbs.length : i
  }
  // the same thing with another verb; the name as the front of longer ones
  const siblings = names.filter(
    (n) => segments(n).slice(0, -1).join('.') === area || n.startsWith(`${asked.join('.')}.`),
  )
  if (siblings.length > 0)
    return [...siblings].sort((a, b) => verbRank(a) - verbRank(b)).slice(0, MOST)
  // the thing under another area (`dfyom.pocket.add`), then a misspelt name
  const thing = asked.length > 1 ? asked.at(-2)! : verb
  const same = names.filter((n) => segments(n).includes(thing))
  if (same.length > 0) return same.sort((a, b) => verbRank(a) - verbRank(b)).slice(0, MOST)
  const near = closest(asked.join('.'), names)
  return near === undefined ? [] : [near]
}

/** `design.pocket.create is no function; did you mean design.pocket.add, …?` */
export function unknownName(name: string, nearest: readonly string[]): string {
  return nearest.length > 0
    ? `${name} is no function; did you mean ${nearest.join(', ')}?`
    : `${name} is no function; api_search { query } finds functions by ordinary words`
}
