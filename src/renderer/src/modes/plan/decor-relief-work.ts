// PW15b: the relief worker's messages and work (`decor-relief.worker.ts` runs it, the client
// `decor-relief-client.ts` runs it on its own thread without `Worker`): the toolpath's moves
// packed as the relief reads them, the relief (core `toolpath/decor-relief.ts`) and its two
// images (the worker then encodes the drawing's to a PNG data URL where it can).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw15b
import { decorRelief, reliefMultiply, reliefPixels } from '../../../../core/toolpath/decor-relief'
import type { FeedRole, Move, Toolpath, ToolpathTool } from '../../../../core/toolpath/model'

/** A packed move: its kind (0 a feed, 1 anything else: where it ends), role, x, y, z. */
const STRIDE = 5
const ROLES: readonly FeedRole[] = ['link', 'approach', 'cut', 'plunge']

export interface ReliefRequest {
  readonly id: number
  /** `packMoves`. */
  readonly moves: Float64Array
  /** `Toolpath.decorated`, of one cut to a tile. */
  readonly decorated?: number | undefined
  readonly tool: ToolpathTool
}

export interface ReliefReply {
  readonly id: number
  readonly relief?: {
    readonly x0: number
    readonly y0: number
    readonly x1: number
    readonly y1: number
    readonly nu: number
    readonly nv: number
    readonly z: number
    /** The drawing's image as a PNG data URL, where the worker could encode it. */
    readonly href?: string
    /** Else its RGBA pixels (the first row the top). */
    readonly draw?: Uint8ClampedArray
    readonly multiply: Uint8ClampedArray
    readonly ms: number
  }
}

/** The toolpath's moves as the relief reads them: a feed's end and role, elsewhere the end. */
export function packMoves(tp: Toolpath): Float64Array {
  let n = 0
  for (const p of tp.passes) n += p.moves.length
  const out = new Float64Array(n * STRIDE)
  let o = 0
  for (const p of tp.passes)
    for (const m of p.moves) {
      const to = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
      const role = m.kind === 'line' ? Math.max(0, ROLES.indexOf(m.role)) : 0
      out[o] = m.kind === 'line' ? 0 : 1
      out[o + 1] = role
      out[o + 2] = to[0]!
      out[o + 3] = to[1]!
      out[o + 4] = to[2]!
      o += STRIDE
    }
  return out
}

/** The packed moves as moves again (feeds at 0: the relief reads only where they go). */
export function unpackMoves(moves: Float64Array): Move[] {
  const out: Move[] = []
  for (let o = 0; o + STRIDE <= moves.length; o += STRIDE) {
    const to = [moves[o + 2]!, moves[o + 3]!, moves[o + 4]!] as const
    out.push(
      moves[o] === 0
        ? { kind: 'line', to, feed: 0, role: ROLES[moves[o + 1]!] ?? 'link' }
        : { kind: 'rapid', to, role: 'traverse' },
    )
  }
  return out
}

/** The relief of a request and its images, with the buffers to transfer back. */
export function handleRelief(
  request: ReliefRequest,
): ReliefReply & { readonly transfer: Transferable[] } {
  const t0 = performance.now()
  const r = decorRelief(
    {
      passes: [{ kind: 'finish', moves: unpackMoves(request.moves) }],
      ...(request.decorated === undefined ? {} : { decorated: request.decorated }),
    },
    request.tool,
  )
  if (r === undefined) return { id: request.id, transfer: [] }
  const draw = reliefPixels(r)
  const multiply = reliefMultiply(r)
  return {
    id: request.id,
    relief: {
      x0: r.x0,
      y0: r.y0,
      x1: r.x0 + r.nu * r.cell,
      y1: r.y0 + r.nv * r.cell,
      nu: r.nu,
      nv: r.nv,
      z: r.surface,
      draw,
      multiply,
      ms: performance.now() - t0,
    },
    transfer: [draw.buffer, multiply.buffer],
  }
}
