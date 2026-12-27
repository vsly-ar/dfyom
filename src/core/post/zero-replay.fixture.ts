// Test-only: an exported program replayed on the stock as the operator would run it (DF1562): the
// text's own moves, with Z0 of every tool physically on the surface the program names for it (that
// surface's true height at the touch-off spot, from its geometry), swept into the stock and compared
// with what the plan cuts. Not app code.
// Doc: docs/modes/z-reference.md#a-tilted-setup-df1562
import { expectOk } from '../../shared/testing/result'
import type { Dispatcher } from '../commands/dispatcher'
import { uiSource } from '../commands/testing'
import { DIRECTIONS, faceFrame, STOCK_FACE } from '../geometry/face'
import { applyPlacement, type Placement, type Vec3 } from '../geometry/model'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { loadPlan } from '../plan/plan'
import { partGeometry } from '../plan/part-geometry'
import { setupFrameOf, setupTilt } from '../plan/setup-frame'
import { setupDirection } from '../plan/setups'
import { dexelMesh } from '../stock/dexel-mesh'
import { meshVolume } from '../stock/mesh'
import { simulateStock } from '../stock/simulate-stock'
import { toolpathTool } from '../toolpath/inputs'
import type { Move, Toolpath } from '../toolpath/model'
import { simulateTilt, type SimulateSetup } from '../toolpath/simulate'

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** One tool of a program as the operator zeroes it. */
export interface ZeroedTool {
  readonly tool: number
  /** The surface the program names; absent: the setup's own Z0 (the up face or the plane). */
  readonly surface?: string
  /** Physical Z0 less the Z0 the program was written for (mm); below 0: everything is cut deeper. */
  readonly off: number
  /** The touch-off spot is on the stock. */
  readonly onStock: boolean
}

/** The surface `id` (`stock.top`, `<design id>.floor`) as a frame with it at n = 0. */
type SurfaceFrame = (label: string) => Placement

/** The height of `surface` along the setup's Z at WCS X Y. */
function heightAt(setup: Placement, surface: Placement, at: readonly [number, number]) {
  const p = applyPlacement(setup, [at[0], at[1], 0])
  const to = surface.origin.map((v, i) => v - p[i]!) as unknown as Vec3
  const z = dot(to, surface.n) / dot(setup.n, surface.n)
  return { z, point: p.map((v, i) => v + z * setup.n[i]!) as unknown as Vec3 }
}

interface Section {
  readonly tool: number
  readonly moves: Move[]
  readonly named?: { label: string; level: number; at: readonly [number, number] }
}

/** The program's tool sections: what it says of Z0 and its moves (WCS, lines). */
function sections(text: string): Section[] {
  const out: Section[] = []
  let named: Section['named']
  let label: { label: string; level: number } | undefined
  let pos: [number, number, number] = [0, 0, 60]
  let g = 0
  for (const raw of text.split('\n')) {
    const zero = /^\(Z0 for tool \d+: (.*), ([\d.]+) below the stock top\)$/.exec(raw)
    if (zero !== null) label = { label: zero[1]!, level: -Number(zero[2]) }
    const here = /^\(Touch off Z here, X(-?[\d.]+) Y(-?[\d.]+): set Z0 on that surface\)$/.exec(raw)
    if (here !== null && label !== undefined)
      named = { ...label, at: [Number(here[1]), Number(here[2])] }
    const marker = /^\(DFYOM TOOL CHANGE (\d+): /.exec(raw)
    if (marker !== null) {
      out.push({ tool: Number(marker[1]), moves: [], ...(named === undefined ? {} : { named }) })
      named = undefined
      label = undefined
      pos = [pos[0], pos[1], 60]
    }
    const code = raw.replace(/\(.*?\)/g, '').replace(/;.*/, '')
    if (/G53/.test(code)) {
      pos = [pos[0], pos[1], 60]
      continue
    }
    const words = [...code.matchAll(/([A-Z])(-?[\d.]+)/g)].map(
      (m) => [m[1]!, Number(m[2])] as const,
    )
    const val = (l: string) => words.find((w) => w[0] === l)?.[1]
    for (const [l, v] of words) if (l === 'G' && v <= 3) g = v
    if (!['X', 'Y', 'Z', 'I', 'J'].some((l) => val(l) !== undefined)) continue
    const from = pos
    pos = [val('X') ?? pos[0], val('Y') ?? pos[1], val('Z') ?? pos[2]]
    const moves = out.at(-1)?.moves
    if (moves === undefined) continue
    const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 100, role: 'cut' })
    if (g < 2) moves.push(line(pos))
    else {
      const c = [from[0] + (val('I') ?? 0), from[1] + (val('J') ?? 0)] as const
      const r = Math.hypot(from[0] - c[0], from[1] - c[1])
      const a = Math.atan2(from[1] - c[1], from[0] - c[0])
      let sweep = Math.atan2(pos[1] - c[1], pos[0] - c[0]) - a
      if (g === 3 && sweep <= 1e-9) sweep += 2 * Math.PI
      if (g === 2 && sweep >= -1e-9) sweep -= 2 * Math.PI
      const n = Math.max(2, Math.ceil(Math.abs(sweep) / 0.1))
      for (let k = 1; k < n; k++) {
        const t = a + (sweep * k) / n
        const z = from[2] + ((pos[2] - from[2]) * k) / n
        moves.push(line([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t), z]))
      }
      moves.push(line(pos))
    }
  }
  return out
}

/**
 * `texts`: a setup's program by setup id. The plan's setups have no turn and no moved zero.
 * `deeper`: the volume the replay takes and the plan leaves (mm³).
 */
export function replayZeros(
  d: Dispatcher,
  planId: string,
  texts: ReadonlyMap<string, string>,
  cell = 0.5,
): { readonly tools: ReadonlyMap<string, readonly ZeroedTool[]>; readonly deeper: number } {
  const plan = expectOk(loadPlan(d.doc, planId, 'test'))
  const stock = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const operations = partGeometry(plan, nodeRegion2d())!.operations
  const surface: SurfaceFrame = (label) => {
    const face = DIRECTIONS.find(
      (x) => STOCK_FACE[x] === `stock.${label.toLowerCase().split(' ')[0]!}`,
    )
    if (/ face$/.test(label) && face !== undefined) return faceFrame(face, stock)
    const name = label.replace(/ floor$/, '')
    const id = name.replace(' ', '').toLowerCase()
    const op = operations.find((o) => o.id === id)
    if (op === undefined || !('depth' in op) || op.depth === undefined)
      throw new Error(`no surface ${label}`)
    const f = op.plane?.frame ?? faceFrame(op.direction ?? '+z', stock)
    return { ...f, origin: applyPlacement(f, [0, 0, -op.depth]) }
  }
  const tools = new Map<string, ZeroedTool[]>()
  const run = (replayed: boolean) =>
    expectOk(
      simulateStock({
        stock,
        cell,
        setups: plan.setups.map((setup): SimulateSetup => {
          const tilt = setupTilt(setup, plan)
          const planned = setup.operations.map((op) => {
            const got = expectOk(
              d.query('plan.toolpath.get', { planId, planOperationId: op.id }, uiSource()),
            ).value as { toolpath: Toolpath }
            return {
              tool: toolpathTool(plan.tools.get(op.tool!)!, op.tool!),
              toolpath: got.toolpath,
            }
          })
          const text = texts.get(setup.id)
          const order = [...new Set(planned.map((p) => p.tool))]
          const byId = [...new Map(planned.map((p) => [p.toolpath.tool, p.tool])).values()]
          const own =
            !replayed || text === undefined
              ? planned
              : sections(text).map((s) => {
                  const frame = setupFrameOf(setup, plan, [0, 0]).part
                  const real =
                    s.named === undefined
                      ? undefined
                      : heightAt(frame, surface(s.named.label), s.named.at)
                  // the text's heights count from Z0; the plan's from the setup's own
                  const z0 = real?.z ?? 0
                  const list = tools.get(setup.id) ?? []
                  tools.set(setup.id, list)
                  const eps = 1e-6
                  const p = real?.point
                  list.push({
                    tool: s.tool,
                    ...(s.named === undefined ? {} : { surface: s.named.label }),
                    off: z0 - (s.named?.level ?? 0),
                    onStock:
                      p === undefined ||
                      (p[0] >= -eps &&
                        p[0] <= stock.length + eps &&
                        p[1] >= -eps &&
                        p[1] <= stock.width + eps &&
                        p[2] >= -stock.thickness - eps &&
                        p[2] <= eps),
                  })
                  const base = planned[0]!.toolpath
                  return {
                    tool: byId[s.tool - 1] ?? order[0]!,
                    toolpath: {
                      ...base,
                      passes: [
                        {
                          kind: 'rough' as const,
                          moves: s.moves.map((m): Move =>
                            'to' in m ? { ...m, to: [m.to[0], m.to[1], m.to[2] + z0] } : m,
                          ),
                        },
                      ],
                    },
                  }
                })
          return {
            direction: setupDirection(setup),
            rotation: 0,
            zero: [0, 0],
            ...(tilt === undefined ? {} : { tilt: simulateTilt(tilt) }),
            toolpaths: own,
          }
        }),
      }),
    ).model
  const volume = (m: ReturnType<typeof run>) => meshVolume(dexelMesh(m))
  const deeper = volume(run(false)) - volume(run(true))
  return { tools, deeper }
}
