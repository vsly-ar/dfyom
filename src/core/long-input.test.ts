// DF1321: input as long as a real path, mesh, program or file may be goes through the functions
// that spread it into a call before (a stack overflow past about 120,000 entries).
// The helper: src/shared/long-arrays.ts. The drawing's boxes (DF1320): drawing-model.test.ts.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../shared/testing/result'
import type { PartEvaluation } from './geometry/evaluate'
import type { Element } from './geometry/2d/model'
import type { StockGeometry, Vec2, Vec3 } from './geometry/model'
import type { PartEdge } from './geometry/part-edges'
import { profileMax } from './geometry/line'
import { edgeSnapFeatures } from './geometry/snap-features'
import { snapCandidates } from './design/measure'
import { emptyPolylineStats, fitChainPolylines } from './import/common/polylines'
import { readDxf } from './import/dxf/read'
import { ProgramTracer } from './run/executing'
import { laserStretches } from './run/laser-stretch'
import { trimAir } from './stock/air-trim'
import type { HeightField } from './stock/query'
import type { Move, Pass } from './toolpath/model'
import type { Seg } from './toolpath/path'
import { cornerStretches } from './toolpath/region-adaptive'
import { zigzag } from './toolpath/region-profile'
import { chamferEdges } from './toolpath/requests/chamfer-edges'
import { toolpathStats } from './toolpath/stats'

const N = 300_000
const range = <T>(n: number, of: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => of(i))
const STOCK = { length: 100, width: 60, thickness: 20 }

describe('long input (DF1321)', () => {
  it('import: a DXF of 300,000 entities', () => {
    const lines = ['0', 'SECTION', '2', 'ENTITIES']
    for (let i = 0; i < N; i++) lines.push('0', 'POINT', '10', `${i % 100}`, '20', '1')
    lines.push('0', 'ENDSEC', '0', 'EOF')
    expect(expectOk(readDxf(lines.join('\n'))).entities).toHaveLength(N)
  })

  it('import: a polyline of 300,000 vertices, a corner at each', () => {
    const at = (i: number): Vec2 => [i, i % 2]
    const elements = range(N, (i): Element => ({ kind: 'line', a: at(i), b: at(i + 1) }))
    const got = fitChainPolylines(elements, false, { tolerance: 0.01 }, emptyPolylineStats())
    expect(got).toHaveLength(N)
  })

  it('geometry: a Line’s depths at 300,000 places', () => {
    const d = range(N, (i) => 1 + (i % 7))
    expect(profileMax({ s: d.map((_, i) => i), d })).toBe(7)
  })

  it('mesh: 300,000 vertices beside a measured point, an edge of 300,000 points', () => {
    const at = (i: number): Vec3 => [(i % 600) / 100, Math.floor(i / 600) / 100, 0]
    const mesh = {
      positions: Float32Array.from(range(N, at).flat()),
      indices: new Uint32Array(),
      triangleSurface: new Uint32Array(),
      surfaces: [],
    } as unknown as PartEvaluation
    const stock = STOCK as StockGeometry
    const found = snapCandidates([3, 2.5, 0], { stock, operations: [] }, mesh, 50)
    expect(found.filter((x) => x.kind === 'vertex')).toHaveLength(N)

    const run: PartEdge = {
      direction: '+z',
      wall: 'stock.left',
      face: 'stock.top',
      ends: null,
      open: [false, false],
      points: range(N, (i): Vec3 => [i / N, 1, 0]),
      element: null,
      length: 1,
    }
    expect(() => chamferEdges([run], mesh, [], '+z', stock, 3)).not.toThrow()
  })

  it('mesh: the straight runs of an outline of 300,000 edges', () => {
    const p = (i: number) => [i, i % 2, 0]
    const segments = range(N, (i) => [...p(i), ...p(i + 1)]).flat()
    const got = edgeSnapFeatures(segments, { maxSegments: N })
    expect(got.midpoints).toHaveLength(N)
  })

  it('program: 300,000 lines replaced in a run, and read as a laser’s marks', () => {
    const lines = range(N, (i) => `X${i % 90}`)
    const tracer = new ProgramTracer(['G90', ...lines, 'M5'])
    tracer.replace(1, lines)
    expect(tracer.finished).toBe(false)

    const head = ['G21 G90', '(DFYOM HEAD CHANGE 1: laser A)', 'M4 S300', 'G0 Z25', 'X0 Y0', 'Z5']
    const [stretch] = expectOk(laserStretches([...head, 'G1 X1 F600', ...lines, 'M5']))
    expect(stretch).toMatchObject({ focusZ: 5, highZ: 5, lowZ: 5 })
  })

  it('toolpath: a loop’s 300,000 readings, a ramp along 300,000 pieces', () => {
    const side: Seg = { kind: 'line', from: [0, 0], to: [N, 0] }
    const degs = range(N, (i) => (i >= N - 10 ? 80 : 20))
    expect(cornerStretches(side, degs, 33).map((x) => x.deg)).toEqual([20, 80])

    const path = range(N, (i): Seg => ({ kind: 'line', from: [i, 0], to: [i + 1, 0] }))
    expect(zigzag(path, 1.5 * N).walked).toHaveLength(1.5 * N)
  })

  it('stock: a clearing pass of 300,000 moves through air', () => {
    // to and fro over ground cut away, so its chord is no shorter way of the same length
    const field: HeightField = {
      frame: { origin: [0, 0, 20], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] },
      cell: 1,
      nu: 100,
      nv: 60,
      origin: [0, 0],
      h: new Float32Array(6000).fill(-10),
      raw: false,
    }
    const moves: Move[] = [{ kind: 'rapid', to: [20, 20, -2], role: 'approach' }]
    for (let i = 0; i < N; i++)
      moves.push({ kind: 'line', to: [i % 2 === 0 ? 21 : 20, 20, -2], feed: 600, role: 'cut' })
    const passes: Pass[] = [{ kind: 'rough', moves }]
    const max: Vec3 = [3000, 3000, 1000]
    const got = trimAir(
      {
        planOperationId: 'o',
        tool: 't',
        spindleSpeed: 1,
        passes,
        stats: toolpathStats(passes, max),
      },
      {
        field,
        stock: STOCK,
        tool: { diameter: 6, type: 'flatEndMill' },
        maxFeed: 3000,
        maxFeedRate: max,
      },
    )
    expect(got.trimmed?.spans).toBe(1)
  })
})
