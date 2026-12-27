/**
 * The exported programs kept by their content (alpha PF3): "Start run?" checks a program, and Start
 * runs the one that was checked instead of making it again.
 *
 * A stale program on the machine is far worse than a slow dialog, so the key is not a list of what
 * matters but all `exportPlan` gets: the whole document as text, every option (a new one is in it by
 * itself), the app's version and mode, the evaluation of the plan's part, and the services by their
 * object. The text is compared, not a hash of it. What cannot be written as text is not kept, nor
 * what was made while something failed for the moment.
 * Doc: docs/architecture/grbl.md#a-program-is-made-once-alpha-pf3
 *
 * Headless.
 */
import type { Services } from '../commands/context'
import { Ok, type AsyncAppResult } from '../../shared/result'
import { keepable, trapCount } from '../geometry/2d/traps'
import { keptAnswers } from '../plan/kept-by-content'
import type { ProjectDoc } from '../project/document'
import type { ToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanExport, PlanExportOptions } from './plan-export'

/** What `exportPlan` reads of the services. */
export type ExportServices = Pick<
  Services,
  'workers' | 'toolpaths' | 'region2d' | 'appVersion' | 'evaluations' | 'overcut' | 'programs'
>

/** A program and what it was made of. */
export interface KeptProgram {
  readonly made: PlanExport
  /** The toolpaths it read, by hash: it stands only while the cache still has them. */
  readonly toolpaths: ReadonlySet<string>
  /** Which operation it left each toolpath to, as Plan shows them (`ToolpathCache.remember`). */
  readonly shown: readonly (readonly [plan: string, operation: string, hash: string])[]
}

export interface KeptPrograms {
  /** The program kept for `key`, if it is `usable` now. */
  get(key: string, usable: (p: KeptProgram) => boolean): KeptProgram | undefined
  set(key: string, program: KeptProgram): void
  /** Programs handed out so far (tests count them). */
  readonly hits: number
}

/** With and without the wait at the first tool, the saved file's, and one of the setup before. */
const PROGRAMS = 4
/** Characters of the keys and programs together. */
const CHARS = 64_000_000

/** The programs of one project, the least recently used dropped first. */
export function createKeptPrograms(programs = PROGRAMS, chars = CHARS): KeptPrograms {
  const kept = new Map<string, KeptProgram>()
  const size = (key: string, p: KeptProgram) => key.length + p.made.text.length
  let used = 0
  let hits = 0
  const drop = (key: string) => {
    const p = kept.get(key)
    if (p === undefined) return
    used -= size(key, p)
    kept.delete(key)
  }
  return {
    get(key, usable) {
      const p = kept.get(key)
      if (p === undefined || !usable(p)) return undefined
      hits++
      kept.delete(key)
      kept.set(key, p)
      return p
    },
    set(key, program) {
      drop(key)
      if (size(key, program) > chars) return
      kept.set(key, program)
      used += size(key, program)
      for (const oldest of kept.keys()) {
        if (kept.size <= programs && used <= chars) break
        drop(oldest)
      }
    },
    get hits() {
      return hits
    },
  }
}

const objects = new WeakMap<object, number>()
let lastObject = 0

/** An object by its identity: what is not data (a service, an evaluation). */
function idOf(o: object | undefined): number {
  if (o === undefined) return 0
  let id = objects.get(o)
  if (id === undefined) objects.set(o, (id = ++lastObject))
  return id
}

class NotData extends Error {}

/** What JSON would drop or change gets a name of its own; what is not data throws. */
function named(this: unknown, key: string, given: unknown): unknown {
  // (`given` has been through toJSON already)
  const v = (this as Record<string, unknown>)[key]
  if (v === undefined) return { '\0': 'undefined' }
  if (typeof v === 'number')
    return Number.isFinite(v) && !Object.is(v, -0) ? v : { '\0': Object.is(v, -0) ? '-0' : `${v}` }
  if (v instanceof Set) return { '\0set': [...(v as Set<unknown>)] }
  if (v instanceof Map) return { '\0map': [...(v as Map<unknown, unknown>)] }
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    const proto: unknown = Object.getPrototypeOf(v)
    if (proto !== Object.prototype && proto !== null) throw new NotData()
  }
  if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') throw new NotData()
  return given
}

/** The part is still being evaluated: which evaluation the program is made with shows only then. */
export const PENDING = Symbol('pending')

/**
 * The key of `exportPlan`'s program; undefined: it is made anew and not kept. `acceptOvercut` is
 * not in it: it changes no program, only whether one that cuts into the part is refused
 * (`keptProgram`).
 */
export function programKey(
  doc: ProjectDoc,
  planId: string,
  services: ExportServices,
  opts: PlanExportOptions,
): string | typeof PENDING | undefined {
  // (neither changes what is made; an aborted export goes its own way)
  const { signal, progress: _, acceptOvercut: _accept, ...asked } = opts
  if (!keptAnswers.on || signal?.aborted === true || services.toolpaths === undefined)
    return undefined
  const { toolpaths, workers, region2d, evaluations, overcut, appVersion } = services
  const part = evaluations?.planState?.(doc, planId)
  if (part?.status === 'pending') return PENDING
  try {
    return JSON.stringify(
      {
        doc,
        planId,
        asked,
        appVersion,
        trustSetup: toolpaths.trustSetup,
        part:
          part === undefined
            ? undefined
            : [part.status, part.inputHash, idOf(part.evaluation), idOf(part.error)],
        services: [toolpaths.pinned(), workers, region2d, evaluations, overcut].map(idOf),
      },
      named,
    )
  } catch (e) {
    if (e instanceof NotData) return undefined
    throw e
  }
}

/**
 * The program kept for `key` as a new export would answer now, or undefined. Its toolpaths must
 * still be cached: the answers beside a program (the plan's open warnings) read them.
 */
function keptProgram(
  key: string,
  services: ExportServices,
  acceptOvercut: boolean,
): PlanExport | undefined {
  const cache = services.toolpaths?.pinned()
  if (cache === undefined) return undefined
  const kept = services.programs?.get(
    key,
    // (an overcut's refusal is the export's own)
    (p) =>
      (p.made.overcut === 'none' || acceptOvercut) &&
      [...p.toolpaths].every((hash) => cache.has(hash)),
  )
  if (kept === undefined) return undefined
  for (const hash of kept.toolpaths) cache.get(hash)
  for (const [plan, operation, hash] of kept.shown) cache.remember(plan, operation, hash)
  return { ...kept.made, regenerated: [] }
}

/**
 * Keeps what `make` answers over a watched cache, or gives the kept one. Kept only when the inputs
 * read the same after as before (the part's evaluation may end meanwhile: then as it ended), no
 * trap of the 2D library fell in between, and the comparison with the design was made.
 */
export async function keepingProgram(
  doc: ProjectDoc,
  planId: string,
  services: ExportServices,
  opts: PlanExportOptions,
  make: (services: ExportServices) => AsyncAppResult<PlanExport>,
): AsyncAppResult<PlanExport> {
  const { programs, toolpaths, region2d } = services
  if (programs === undefined || toolpaths === undefined) return make(services)
  const before = programKey(doc, planId, services, opts)
  if (before === undefined) return make(services)
  const kept =
    before === PENDING ? undefined : keptProgram(before, services, opts.acceptOvercut === true)
  if (kept !== undefined) return Ok(kept)
  const traps = trapCount(region2d)
  const seen = watched(toolpaths.pinned())
  const made = await make({ ...services, toolpaths: seen.cache })
  if (made.isErr() || made.unwrap().overcut === 'unknown' || !keepable(region2d, traps)) return made
  const after = programKey(doc, planId, services, opts)
  if (typeof after !== 'string' || (before !== PENDING && before !== after)) return made
  // what is handed out twice is changed by nobody
  Object.freeze(made.unwrap().lines)
  programs.set(after, {
    made: made.unwrap(),
    toolpaths: new Set(seen.toolpaths),
    shown: [...seen.shown],
  })
  return made
}

/** `cache`, noting what an export reads from it and shows with it. */
function watched(cache: ToolpathCache): {
  readonly cache: ToolpathCache
  readonly toolpaths: Set<string>
  readonly shown: [string, string, string][]
} {
  const toolpaths = new Set<string>()
  const shown: [string, string, string][] = []
  const note = (hash: string, tp: Toolpath | undefined) => {
    if (tp !== undefined) toolpaths.add(hash)
    return tp
  }
  const view: ToolpathCache = {
    get trustSetup() {
      return cache.trustSetup
    },
    pinned: () => view,
    // (beside the plan's own: read again from the program's functions, nothing it shows)
    aside: (trusted) => cache.aside(trusted),
    get: (hash) => note(hash, cache.get(hash)),
    set(planId, id, hash, toolpath) {
      toolpaths.add(hash)
      shown.push([planId, id, hash])
      cache.set(planId, id, hash, toolpath)
    },
    remember(planId, id, hash) {
      shown.push([planId, id, hash])
      cache.remember(planId, id, hash)
    },
    last: (planId, id) => cache.last(planId, id),
    has: (hash) => cache.has(hash),
    generated: (planId) => cache.generated(planId),
    content: (key) => cache.content(key),
    keepContent: (key, toolpath) => {
      cache.keepContent(key, toolpath)
    },
    failed: (hash) => cache.failed(hash),
    setFailed: (hash) => {
      cache.setFailed(hash)
    },
    get bytes() {
      return cache.bytes
    },
    get version() {
      return cache.version
    },
    clear: () => {
      cache.clear()
    },
  }
  return { cache: view, toolpaths, shown }
}
