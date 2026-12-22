// The parts the edge break tests evaluate: a 100 × 60 × 20 stock with features added by commands.
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { PartEvaluation } from '../geometry/evaluate'
import type { PartGeometryInput } from '../geometry/model'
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
