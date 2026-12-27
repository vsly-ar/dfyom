/**
 * In-memory toolpath cache of one project (per dispatcher), keyed by the content hash
 * `inputHash` of `planOperationInputs`; LRU by estimated size. Not persisted.
 * Doc: docs/architecture/workers.md#toolpath-cache
 */
import type { Toolpath } from './model'

/** Estimated bytes per move (objects cloned from the worker). */
export const MOVE_BYTES = 64
export const TOOLPATH_CACHE_MAX_BYTES = 128 * 2 ** 20

export interface ToolpathCache {
  /**
   * DF1157: the app's mode now: setups are trusted, what is not in one is air (`trustSetup`). Its
   * toolpaths have their own keys. Doc: docs/modes/safe-links.md#nothing-but-the-setup-df1157
   */
  readonly trustSetup: boolean
  /** This cache, its mode fixed as it is now: a generation or an export runs in one mode. */
  pinned(): ToolpathCache
  /**
   * DF1121: this cache in the mode `trusted`, to read or generate a toolpath beside the plan's own:
   * what is stored through it is no plan operation's last toolpath.
   */
  aside(trusted: boolean): ToolpathCache
  /** The toolpath generated for `inputHash` (marks it recently used). */
  get(inputHash: string): Toolpath | undefined
  /** Stores a generated toolpath and remembers it as the plan operation's last one. */
  set(planId: string, planOperationId: string, inputHash: string, toolpath: Toolpath): void
  /** Remembers a cache hit as the plan operation's last toolpath. */
  remember(planId: string, planOperationId: string, inputHash: string): void
  /** The plan operation's last generated toolpath and its hash, while still cached. */
  last(
    planId: string,
    planOperationId: string,
  ): { inputHash: string; toolpath: Toolpath } | undefined
  /** Whether `inputHash` is cached (does not mark it used). */
  has(inputHash: string): boolean
  /**
   * Whether a toolpath was ever generated (or a cache hit remembered) for one of the plan's
   * operations: the plan is kept current by Apply (docs/architecture/apply.md#apply-jobs).
   */
  generated(planId: string): boolean
  /**
   * DF1351: what a step (the generation, the air trim, the tool's caps) made of exactly the input
   * `key` names (`contentKey`), whatever the plan's `inputHash` is now. The same object, so what
   * is remembered by toolpath stays.
   */
  content(key: string): Toolpath | undefined
  keepContent(key: string, toolpath: Toolpath): void
  /**
   * DF1335: whether the last generation for `inputHash` failed (not one that was aborted), so
   * "cannot be generated" and "not generated yet" are told apart; `set` ends it.
   */
  failed(inputHash: string): boolean
  setFailed(inputHash: string): void
  /** Estimated size of the cached toolpaths (bytes). */
  readonly bytes: number
  /** Rises whenever `has`, `last`, `generated` or `failed` may answer differently (DF1259). */
  readonly version: number
  clear(): void
}

/**
 * DF1157: ends the `inputHash` of an operation whose setup states a clamp height above 0 without
 * modelled workholding: something unmodelled stands there, so the setup is not trusted.
 */
export const CLAMPS_STATED = ':clamps'

/** An `inputHash` without that mark: what is cut does not depend on it. */
export const withoutClampsMark = (inputHash: string): string =>
  inputHash.endsWith(CLAMPS_STATED) ? inputHash.slice(0, -CLAMPS_STATED.length) : inputHash

export function toolpathBytes(tp: Toolpath): number {
  let moves = 0
  for (const p of tp.passes) moves += p.moves.length
  return Math.max(1, moves) * MOVE_BYTES
}

/**
 * A cache for toolpaths nobody may ask for again (the trials of **Optimize**, DF1155): it reads
 * what `shared` has and keeps what is made to itself, so many trials neither push the plan's own
 * toolpaths out nor leave anything behind. In `shared`'s mode.
 */
export function asideCache(shared: ToolpathCache, maxBytes?: number): ToolpathCache {
  return layered(
    createToolpathCache(maxBytes, () => shared.trustSetup),
    shared,
  )
}

/** Reads `own`, then `shared`; writes to `own` alone, in every mode (`aside`). */
function layered(own: ToolpathCache, shared: ToolpathCache): ToolpathCache {
  const view: ToolpathCache = {
    get trustSetup() {
      return own.trustSetup
    },
    pinned: () => view,
    aside: (trusted) => layered(own.aside(trusted), shared.aside(trusted)),
    get: (hash) => own.get(hash) ?? shared.get(hash),
    set: (planId, id, hash, toolpath) => own.set(planId, id, hash, toolpath),
    remember(planId, id, hash) {
      // held here too: what the trials read stays while they run
      const toolpath = own.get(hash) ?? shared.get(hash)
      if (toolpath !== undefined) own.set(planId, id, hash, toolpath)
    },
    last: (planId, id) => own.last(planId, id) ?? shared.last(planId, id),
    has: (hash) => own.has(hash) || shared.has(hash),
    generated: (planId) => own.generated(planId) || shared.generated(planId),
    content: (key) => own.content(key) ?? shared.content(key),
    keepContent: (key, toolpath) => own.keepContent(key, toolpath),
    failed: (hash) => own.failed(hash) || shared.failed(hash),
    setFailed: (hash) => own.setFailed(hash),
    get bytes() {
      return own.bytes
    },
    get version() {
      return own.version + shared.version
    },
    clear: () => own.clear(),
  }
  return view
}

/** `services` in the mode of now, for all a command makes of them over several waits. */
export const inOneMode = <S extends { readonly toolpaths?: ToolpathCache }>(services: S): S =>
  services.toolpaths === undefined
    ? services
    : { ...services, toolpaths: services.toolpaths.pinned() }

/** `trustSetup`: the app setting, read at every call; absent (tests, the CLI): off. */
export function createToolpathCache(
  maxBytes = TOOLPATH_CACHE_MAX_BYTES,
  trustSetup: () => boolean = () => false,
): ToolpathCache {
  /** Insertion order = LRU order (oldest first). */
  const entries = new Map<string, { toolpath: Toolpath; bytes: number }>()
  const lastHash = new Map<string, string>()
  const plans = new Set<string>()
  const failures = new Set<string>()
  let bytes = 0
  let version = 0
  // SM-13, DF1351: one toolpath may be cached under several keys (its content's, a trimmable
  // operation's generation, the served one when nothing changed it): its size counts once
  const refs = new Map<Toolpath, number>()
  const hold = (e: { toolpath: Toolpath; bytes: number }) => {
    const n = refs.get(e.toolpath) ?? 0
    if (n === 0) bytes += e.bytes
    refs.set(e.toolpath, n + 1)
  }
  const release = (e: { toolpath: Toolpath; bytes: number }) => {
    const n = (refs.get(e.toolpath) ?? 1) - 1
    if (n > 0) refs.set(e.toolpath, n)
    else {
      refs.delete(e.toolpath)
      bytes -= e.bytes
    }
  }
  const key = (planId: string, planOperationId: string) => `${planId}\0${planOperationId}`
  const evict = () => {
    for (const [hash, e] of entries) {
      if (bytes <= maxBytes || entries.size <= 1) return
      entries.delete(hash)
      release(e)
    }
  }
  const put = (hash: string, toolpath: Toolpath) => {
    version++
    const old = entries.get(hash)
    if (old !== undefined) {
      entries.delete(hash)
      release(old)
    }
    const e = { toolpath, bytes: toolpathBytes(toolpath) }
    entries.set(hash, e)
    hold(e)
    evict()
  }
  const keyIn = (trusted: boolean, hash: string) => {
    const plain = withoutClampsMark(hash)
    return trusted && plain === hash ? `${plain}:trusted` : plain
  }
  /** One pinned view per mode, so that what goes by the cache object knows it again. */
  const pins = new Map<boolean, ToolpathCache>()
  /** The cache in the mode `trust` gives; `of`: a trusted setup's toolpaths under their own keys. */
  const view = (trust: () => boolean): ToolpathCache => {
    const of = (hash: string) => keyIn(trust(), hash)
    return {
      get trustSetup() {
        return trust()
      },
      pinned() {
        const now = trust()
        const kept = pins.get(now) ?? view(() => now)
        pins.set(now, kept)
        return kept
      },
      aside(trusted) {
        const own = view(() => trusted)
        return {
          ...own,
          trustSetup: trusted,
          pinned: () => own.aside(trusted),
          set: (_plan, _id, hash, toolpath) => {
            failures.delete(keyIn(trusted, hash))
            put(keyIn(trusted, hash), toolpath)
          },
          remember: () => undefined,
          get bytes() {
            return store.bytes
          },
          get version() {
            return store.version
          },
        }
      },
      get: (hash) => store.get(of(hash)),
      set: (planId, id, hash, toolpath) => store.set(planId, id, of(hash), toolpath),
      remember: (planId, id, hash) => store.remember(planId, id, of(hash)),
      last: (planId, id) => store.last(planId, id),
      has: (hash) => store.has(of(hash)),
      generated: (planId) => store.generated(planId),
      // (the key is the hash of the whole request, its mode included)
      content: (key) => store.content(key),
      keepContent: (key, toolpath) => store.keepContent(key, toolpath),
      failed: (hash) => store.failed(of(hash)),
      setFailed: (hash) => store.setFailed(of(hash)),
      get bytes() {
        return store.bytes
      },
      get version() {
        return store.version
      },
      clear: () => store.clear(),
    }
  }
  const store: Omit<ToolpathCache, 'trustSetup' | 'pinned' | 'aside'> = {
    get(inputHash) {
      const e = entries.get(inputHash)
      if (e === undefined) return undefined
      entries.delete(inputHash)
      entries.set(inputHash, e)
      return e.toolpath
    },
    set(planId, planOperationId, inputHash, toolpath) {
      failures.delete(inputHash)
      lastHash.set(key(planId, planOperationId), inputHash)
      plans.add(planId)
      put(inputHash, toolpath)
    },
    remember(planId, planOperationId, inputHash) {
      version++
      lastHash.set(key(planId, planOperationId), inputHash)
      plans.add(planId)
    },
    has(inputHash) {
      return entries.has(inputHash)
    },
    generated(planId) {
      return plans.has(planId)
    },
    last(planId, planOperationId) {
      const hash = lastHash.get(key(planId, planOperationId))
      const e = hash === undefined ? undefined : entries.get(hash)
      return hash === undefined || e === undefined
        ? undefined
        : { inputHash: hash, toolpath: e.toolpath }
    },
    content(key) {
      return store.get(key)
    },
    keepContent(key, toolpath) {
      put(key, toolpath)
    },
    failed(inputHash) {
      return failures.has(inputHash)
    },
    setFailed(inputHash) {
      version++
      failures.add(inputHash)
    },
    get bytes() {
      return bytes
    },
    get version() {
      return version
    },
    clear() {
      version++
      entries.clear()
      lastHash.clear()
      plans.clear()
      failures.clear()
      refs.clear()
      bytes = 0
    },
  }
  return view(trustSetup)
}
