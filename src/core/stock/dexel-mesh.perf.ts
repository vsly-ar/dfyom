/**
 * Stock model SM-10f/SM-10g budget (docs/architecture/stock-model.md#mesh-weight-sm-10g): the truth's
 * surface (`dexelMesh`) of the SM-6 perf models, the enclosure programs at the display cell
 * (`inProcessCell`) and at 0.25 mm: time and triangles, the Z family alone and all three, and the
 * enclosure top tilted 15° (SM-10a's perf model). Outside `npm run check`: `npm run perf`.
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { inProcessCell } from '../plan/in-process-stock'
import type { Vec3 } from '../toolpath/model'
import type { SimulateInput } from '../toolpath/simulate'
import {
  ENCLOSURE_BOTTOM_NC,
  ENCLOSURE_STOCK,
  ENCLOSURE_TOP_NC,
  parseGcode,
  readGcode,
} from '../toolpath/testing/gcode'
import { toolProfile } from '../toolpath/tool-profile'
import { dexelMesh, type DexelMeshStats } from './dexel-mesh'
import { turnFrame } from './frames'
import { faceSetupFrame, type StockQuery } from './query'
import { simulateStock } from './simulate-stock'
import { TriDexel } from './tri-dexel'

/**
 * The budget per mesh at the display cell (ms, on a loaded machine): the window's redraw. SM-10g:
 * 60–80 ms measured for the axis setups (116–127 ms before merging), ~110 ms tilted.
 */
const BUDGET_MS = 150
/**
 * SM-10g: an axis setup's mesh at the display cell no heavier than the old height-field mesh
 * (513k triangles); merging flat floors and straight walls draws ~240k.
 */
const AXIS_TRIANGLES_MAX = 513_000
/** A tilted setup's (walls off the lattice are not merged): ~680k measured, 918k before. */
const TILTED_TRIANGLES_MAX = 900_000

/** The lowest of three medians of `n` runs each, after a warm-up (as tri-dexel.perf.ts). */
function median(n: number, fn: () => unknown): number {
  fn()
  const rounds: number[] = []
  for (let k = 0; k < 3; k++) {
    const times: number[] = []
    for (let i = 0; i < n; i++) {
      const t = performance.now()
      fn()
      times.push(performance.now() - t)
    }
    times.sort((a, b) => a - b)
    rounds.push(times[Math.floor(n / 2)]!)
  }
  return Math.min(...rounds)
}

const top = () => parseGcode(readGcode(ENCLOSURE_TOP_NC))
const bottom = () => parseGcode(readGcode(ENCLOSURE_BOTTOM_NC))

function report(name: string, q: StockQuery): { ms: number; stats: DexelMeshStats } {
  const stats: DexelMeshStats = { vertices: 0, triangles: 0, exact: 0, edges: 0, merged: 0 }
  const ms = median(3, () => dexelMesh(q))
  dexelMesh(q, stats)
  console.log(
    `SM-10f mesh, ${name} at ${q.cell} mm (${q.families.map((f) => f.axis).join('')}): ` +
      `${ms.toFixed(0)} ms, ${stats.triangles} triangles, ${stats.vertices} vertices, ` +
      `${stats.edges} crossing edges (${stats.exact} walls on their own X or Y ray), ${stats.merged} merged (flat rectangles, wall strips)`,
  )
  return { ms, stats }
}

describe('the truth surface (SM-10f budgets)', () => {
  const display = inProcessCell(ENCLOSURE_STOCK)
  for (const cell of [display, 0.25])
    it(`meshes the enclosure top + bottom at ${cell} mm, the Z family and all three`, () => {
      const input: SimulateInput = {
        stock: ENCLOSURE_STOCK,
        cell,
        setups: [
          { direction: '+z', rotation: 0, toolpaths: top() },
          { direction: '-z', rotation: 0, toolpaths: bottom() },
        ],
      }
      for (const families of ['z', 'xyz'] as const) {
        const m = expectOk(simulateStock(input, { families })).model
        const { ms, stats } = report('enclosure top + bottom', m)
        if (cell === display) {
          expect(ms).toBeLessThan(BUDGET_MS)
          expect(stats.triangles).toBeLessThan(AXIS_TRIANGLES_MAX)
        }
      }
    })

  it('meshes the enclosure top program tilted 15° (SM-10a) at the display cell', () => {
    const S = ENCLOSURE_STOCK
    const face = faceSetupFrame('+z', S)
    const frame = turnFrame(face, face.u, (-15 * Math.PI) / 180, face.origin)
    const m = new TriDexel(S, display, { families: 'xyz' })
    for (const { tool, toolpath } of top()) {
      const profile = toolProfile(tool)
      let at: Vec3 | undefined
      for (const pass of toolpath.passes)
        for (let k = 0; k < pass.moves.length; k += 2000)
          at = expectOk(
            m.sweepFrame(frame, profile, at, pass.moves.slice(k, k + 2000), { defer: true }),
          )
    }
    m.flush()
    const { ms, stats } = report('enclosure top tilted 15°', m)
    expect(ms).toBeLessThan(BUDGET_MS)
    expect(stats.triangles).toBeLessThan(TILTED_TRIANGLES_MAX)
  })
})
