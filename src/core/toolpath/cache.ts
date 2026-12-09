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
  /** Estimated size of the cached toolpaths (bytes). */
  readonly bytes: number
  clear(): void
}

export function toolpathBytes(tp: Toolpath): number {
  let moves = 0
  for (const p of tp.passes) moves += p.moves.length
  return Math.max(1, moves) * MOVE_BYTES
}

export function createToolpathCache(maxBytes = TOOLPATH_CACHE_MAX_BYTES): ToolpathCache {
  /** Insertion order = LRU order (oldest first). */
  const entries = new Map<string, { toolpath: Toolpath; bytes: number }>()
  const lastHash = new Map<string, string>()
  const plans = new Set<string>()
  const views = new Map<string, string>()
  let bytes = 0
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
  return {
    get(inputHash) {
      const e = entries.get(inputHash)
      if (e === undefined) return undefined
      entries.delete(inputHash)
      entries.set(inputHash, e)
      return e.toolpath
    },
    set(planId, planOperationId, inputHash, toolpath) {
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
    get bytes() {
      return bytes
    },
    clear() {
      entries.clear()
      lastHash.clear()
      plans.clear()
      views.clear()
      refs.clear()
      bytes = 0
    },
  }
}
