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
   * SM-8 early cutoff: the `inputHash` a pass that reads the truth was last generated under for
   * `key` (its seeded request's hash), stored by `setView`. Doc:
   * docs/architecture/stock-model.md#adaptive-seeding-sm-8
   */
  view(key: string): string | undefined
  setView(key: string, inputHash: string): void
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

/** `trustSetup`: the app setting, read at every call; absent (tests, the CLI): off. */
export function createToolpathCache(
  maxBytes = TOOLPATH_CACHE_MAX_BYTES,
  trustSetup: () => boolean = () => false,
): ToolpathCache {
  /** Insertion order = LRU order (oldest first). */
  const entries = new Map<string, { toolpath: Toolpath; bytes: number }>()
  const lastHash = new Map<string, string>()
  const plans = new Set<string>()
  const views = new Map<string, string>()
  const failures = new Set<string>()
  let bytes = 0
  let version = 0
  // SM-13: one toolpath may be cached under two keys (a trimmable operation's generation and its
  // served toolpath when the trim changed nothing): its size counts once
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
  /** The cache in the mode `trust` gives; `of`: a trusted setup's toolpaths under their own keys. */
  const view = (trust: () => boolean): ToolpathCache => {
    const of = (hash: string) => {
      const plain = withoutClampsMark(hash)
      return trust() && plain === hash ? `${plain}:trusted` : plain
    }
    return {
      get trustSetup() {
        return trust()
      },
      pinned() {
        const now = trust()
        return view(() => now)
      },
      get: (hash) => store.get(of(hash)),
      set: (planId, id, hash, toolpath) => store.set(planId, id, of(hash), toolpath),
      remember: (planId, id, hash) => store.remember(planId, id, of(hash)),
      last: (planId, id) => store.last(planId, id),
      has: (hash) => store.has(of(hash)),
      generated: (planId) => store.generated(planId),
      // (the key is the hash of the whole request, its mode included)
      view: (key) => store.view(key),
      setView: (key, hash) => store.setView(key, hash),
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
  const store: Omit<ToolpathCache, 'trustSetup' | 'pinned'> = {
    get(inputHash) {
      const e = entries.get(inputHash)
      if (e === undefined) return undefined
      entries.delete(inputHash)
      entries.set(inputHash, e)
      return e.toolpath
    },
    set(planId, planOperationId, inputHash, toolpath) {
      failures.delete(inputHash)
      version++
      const old = entries.get(inputHash)
      if (old !== undefined) {
        entries.delete(inputHash)
        release(old)
      }
      const e = { toolpath, bytes: toolpathBytes(toolpath) }
      entries.set(inputHash, e)
      hold(e)
      lastHash.set(key(planId, planOperationId), inputHash)
      plans.add(planId)
      evict()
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
    view(key) {
      return views.get(key)
    },
    setView(key, inputHash) {
      views.set(key, inputHash)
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
      views.clear()
      failures.clear()
      refs.clear()
      bytes = 0
    },
  }
  return view(trustSetup)
}
