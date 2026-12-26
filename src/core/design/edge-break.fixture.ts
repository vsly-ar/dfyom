// The parts the edge break tests evaluate: a 100 × 60 × 20 stock with features added by commands.
import { fail, Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { PartEvaluation } from '../geometry/evaluate'
import type { PartGeometryInput, Vec3 } from '../geometry/model'
import type { SolidKernel, SolidPort } from '../geometry/solid-port'
import { designSetup, testStock } from './design.fixture'
import { partGeometryInput } from './load'

export const region2d = nodeRegion2d()

export const rect = (x: number, y: number, length: number, width: number, cornerRadius = 0) => ({
  kind: 'rectangle',
  center: [`${x}`, `${y}`],
  length: `${length}`,
  width: `${width}`,
  cornerRadius: `${cornerRadius}`,
})
export const pocket = (depth: number, shape: object, more: object = {}): [string, object] => [
  'pocket',
  { depth: `${depth}`, shape, ...more },
]
export const chamfer = (edgeOf: string, more: object = {}, width = '0.5'): [string, object] => [
  'edgeBreak',
  { width, targets: [{ edgeOf, ...more }] },
]

/** A project with a part made of `features`. */
export async function partSetup(...features: [string, object][]) {
  const s = await designSetup({
    stock: testStock('20'),
    services: { region2d, workers: createInProcessWorkers({ region2d: () => Ok(region2d) }) },
  })
  for (const [kind, args] of features)
    await s.run(`design.${kind}.add`, { partId: s.partId, ...args })
  return s
}
export const inputOf = (s: Awaited<ReturnType<typeof partSetup>>): PartGeometryInput =>
  expectOk(partGeometryInput(s.d.doc, s.partId, region2d))

/** The geometry input of a part made of `features`. */
export const part = async (...features: [string, object][]): Promise<PartGeometryInput> =>
  inputOf(await partSetup(...features))

/** Length per height (level runs) or height range of a wall owner's runs. */
export function runs(e: PartEvaluation, owner: string, direction = '+z', group = 0) {
  const out: Record<string, number> = {}
  for (const r of e.edges[group]!.runs!) {
    if (r.direction !== direction || !r.wall.startsWith(`${owner}.`)) continue
    const z = r.points.map((p) => Math.round(p[2] * 1e4) / 1e4 + 0)
    const key = `${r.face} ${Math.max(...z)}${Math.min(...z) === Math.max(...z) ? '' : ` … ${Math.min(...z)}`}`
    out[key] = Math.round(((out[key] ?? 0) + r.length) * 1e3) / 1e3
  }
  return out
}

/**
 * DF1336: `kernel`, but no solid can be made of a bevel (a mesh under 12 mm high) whose box holds one
 * of `points` (part frame): the runs there fail alone, and so does a bevel all round them.
 */
export function noBevelAt(kernel: SolidKernel, ...points: Vec3[]): SolidKernel {
  const holds = (at: Float64Array, p: Vec3): boolean => {
    const box = [0, 1, 2].map((k) => {
      const v = Array.from(at).filter((_, i) => i % 3 === k)
      return [Math.min(...v), Math.max(...v)] as const
    })
    return box[2]![1] - box[2]![0] < 12 && box.every(([lo, hi], k) => p[k]! > lo && p[k]! < hi)
  }
  const port = (s: SolidPort): SolidPort => ({
    reserveOriginalId: () => s.reserveOriginalId(),
    fromMesh: (mesh, id) =>
      points.some((p) => holds(mesh.positions, p))
        ? fail('geometry.evaluation', 'no solid', { where: 'noBevelAt' })
        : s.fromMesh(mesh, id),
    union: (all) => s.union(all),
    subtract: (a, b) => s.subtract(a, b),
    subtractChecked: (a, b) => s.subtractChecked(a, b),
    intersect: (a, b) => s.intersect(a, b),
    transform: (a, placement) => s.transform(a, placement),
    status: (a) => s.status(a),
    decompose: (a) => s.decompose(a),
    volume: (a) => s.volume(a),
    toMesh: (a) => s.toMesh(a),
    triangulate: (rings) => s.triangulate(rings),
    kept: (key, make) => s.kept(key, make),
    scope: (fn) => s.scope((x) => fn(port(x))),
  })
  return {
    withSolids: (fn) => kernel.withSolids((s) => fn(port(s))),
    keepSolids: (n) => kernel.keepSolids(n),
    keptObjects: () => kernel.keptObjects(),
    liveObjects: () => kernel.liveObjects(),
    heapBytes: () => kernel.heapBytes(),
  }
}
