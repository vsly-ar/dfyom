// PW15b: the decorative passes' reliefs (core `toolpath/decor-relief.ts`) computed off the
// window's main thread: a Web Worker of the window (`decor-relief.worker.ts`) stamps the
// toolpath, shades it twice (the drawing's grey image, encoded to a PNG data URL there, and the
// 3D/simulation overlay's multiply texture) and sends both back. The toolpath goes over as a
// packed array of the moves the relief reads; a relief is kept by a key of that array and the
// tool (the drawing and the scene read the same toolpath as different objects), the last
// `KEEP` of them. Without `Worker` (unit tests) the same work runs on this thread.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw15b,
// docs/architecture/workers.md#hosting
import type { Toolpath, ToolpathTool } from '../../../../core/toolpath/model'
import { handleRelief, packMoves, type ReliefReply, type ReliefRequest } from './decor-relief-work'

/** A relief made: where it lies (the toolpath's frame, mm), its images and how long it took. */
export interface ReliefMade {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  readonly nu: number
  readonly nv: number
  /** The decorated surface's z. */
  readonly z: number
  /** The drawing's shaded image (a PNG data URL); undefined where nothing can encode it. */
  readonly href: string | undefined
  /** The overlay's multiply texture (RGBA, row 0 at `y0`). */
  readonly multiply: Uint8ClampedArray
  /** The worker's time for the relief and its images (ms). */
  readonly ms: number
}

/** How many reliefs are kept. */
const KEEP = 16

/** The part of a Web `Worker` the client uses (tests pass a fake). */
export interface ReliefWorkerLike {
  postMessage(message: ReliefRequest, transfer: Transferable[]): void
  onmessage: ((e: { readonly data: ReliefReply }) => void) | null
  onerror: ((e: unknown) => void) | null
  terminate(): void
}

export interface ReliefClient {
  /** The relief of `toolpath` cut by `tool` (undefined without a cut); kept by its key. */
  relief(toolpath: Toolpath, tool: ToolpathTool): Promise<ReliefMade | undefined>
  /** The relief already made for `toolpath` and `tool`, if any (no work). */
  ready(toolpath: Toolpath, tool: ToolpathTool): ReliefMade | undefined
}

/** A client over the worker `spawn` makes (when first needed; again after it fails). */
export function createReliefClient(spawn: (() => ReliefWorkerLike) | undefined): ReliefClient {
  const kept = new Map<string, Promise<ReliefMade | undefined>>()
  const done = new Map<string, ReliefMade | undefined>()
  const keys = new WeakMap<Toolpath, { tool: string; key: string; moves: Float64Array }>()
  const waiting = new Map<number, (r: ReliefMade | undefined) => void>()
  let worker: ReliefWorkerLike | undefined
  let nextId = 1

  const fail = () => {
    worker?.terminate()
    worker = undefined
    for (const resolve of waiting.values()) resolve(undefined)
    waiting.clear()
  }
  const start = (make: () => ReliefWorkerLike): ReliefWorkerLike => {
    const w = make()
    w.onmessage = (e) => {
      const r = e.data
      const resolve = waiting.get(r.id)
      if (resolve === undefined) return
      waiting.delete(r.id)
      resolve(
        r.relief === undefined ? undefined : { ...r.relief, href: r.relief.href ?? canvasHref(r) },
      )
    }
    w.onerror = fail
    return w
  }
  const keyOf = (tp: Toolpath, tool: ToolpathTool) => {
    const t = JSON.stringify(tool)
    const hit = keys.get(tp)
    if (hit?.tool === t) return hit
    const moves = packMoves(tp)
    const k = { tool: t, key: `${t}|${tp.decorated ?? ''}|${moves.length}|${hashOf(moves)}`, moves }
    keys.set(tp, k)
    return k
  }
  return {
    ready(tp, tool) {
      return done.get(keyOf(tp, tool).key)
    },
    relief(tp, tool) {
      const { key, moves } = keyOf(tp, tool)
      const hit = kept.get(key)
      if (hit !== undefined) {
        // the most recent last
        kept.delete(key)
        kept.set(key, hit)
        return hit
      }
      const id = nextId++
      const request: ReliefRequest = {
        id,
        moves: moves.slice(),
        tool,
        decorated: tp.decorated,
      }
      const made: Promise<ReliefMade | undefined> =
        spawn === undefined
          ? Promise.resolve().then(() => {
              const r = handleRelief(request)
              return r.relief === undefined
                ? undefined
                : { ...r.relief, href: r.relief.href ?? canvasHref(r) }
            })
          : new Promise((resolve) => {
              waiting.set(id, resolve)
              worker ??= start(spawn)
              worker.postMessage(request, [request.moves.buffer])
            })
      const recorded = made.then((r) => {
        if (kept.has(key)) done.set(key, r)
        return r
      })
      kept.set(key, recorded)
      while (kept.size > KEEP) {
        const old = kept.keys().next().value as string
        kept.delete(old)
        done.delete(old)
      }
      return recorded
    },
  }
}

/** FNV-1a over the packed moves' bytes (a key, not a proof). */
function hashOf(moves: Float64Array): string {
  const bytes = new Uint32Array(moves.buffer, moves.byteOffset, moves.length * 2)
  let h = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

/** The drawing's image encoded on this thread (no `OffscreenCanvas` in the worker); none in jsdom. */
function canvasHref(r: ReliefReply): string | undefined {
  const rel = r.relief
  if (rel === undefined || rel.draw === undefined || typeof document === 'undefined')
    return undefined
  const canvas = document.createElement('canvas')
  canvas.width = rel.nu
  canvas.height = rel.nv
  let ctx: CanvasRenderingContext2D | null
  try {
    ctx = canvas.getContext('2d')
  } catch {
    return undefined
  }
  if (ctx === null) return undefined
  const img = ctx.createImageData(rel.nu, rel.nv)
  img.data.set(rel.draw)
  ctx.putImageData(img, 0, 0)
  return canvas.toDataURL('image/png')
}

/** The window's client: the relief worker where `Worker` exists, else this thread. */
export const reliefClient: ReliefClient = createReliefClient(
  typeof Worker === 'undefined'
    ? undefined
    : () =>
        new Worker(new URL('./decor-relief.worker.ts', import.meta.url), {
          type: 'module',
          name: 'decor-relief',
        }) as unknown as ReliefWorkerLike,
)
