/**
 * resolveShape against the command budget (docs/architecture/shapes.md#performance): resolve +
 * parameter checks of a 200-element shape ≤ 3 ms, of which the port takes ≈ 2 ms
 * (geometry/2d/region2d.perf.ts); since K4 also the real `parameterChecks` of a shape pocket.
 * Outside `npm run check` (timings are flaky in CI): `npm run perf`.
 */
import { expect, it } from 'vitest'
import { parameterChecks, type DfmTool, type ParameterCheckOptions } from '../geometry/dfm'
import type { PartGeometryInput, Vec2 } from '../geometry/model'
import { shapeMeasure } from '../geometry/shape-measure'
import { loadRegion2dSync } from '../geometry/2d/cavalier'
import { regionLoops, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { nodeCavalierWasm } from '../geometry/2d/testing/node-wasm'
import { designSetup } from './design.fixture'
import { mapItem, resolveDefinition, resolveShape, type ShapeDefinition } from './shape'
import type { ShapeItem } from './shape.dto'

const flat = (diameter: number): DfmTool => ({ type: 'flatEndMill', diameter })

function median(n: number, fn: () => void): number {
  for (let i = 0; i < 5; i++) fn()
  const times: number[] = []
  for (let i = 0; i < n; i++) {
    const t = performance.now()
    fn()
    times.push(performance.now() - t)
  }
  times.sort((a, b) => a - b)
  return times[Math.floor(n / 2)]!
}

/**
 * The spike's star as a user would enter it: a closed path of `corners` lines with a 0.6 mm
 * fillet at every vertex (2 elements per corner), plus a rectangle added and two islands.
 */
function starShape(corners: number, scale = 1): ShapeDefinition {
  const pts: Vec2[] = []
  for (let i = 0; i < corners; i++) {
    const a = (2 * i * Math.PI) / corners
    const r = (i % 2 === 0 ? 100 : 88) * scale
    pts.push([r * Math.cos(a), r * Math.sin(a)])
  }
  const star: ShapeItem<number> = {
    kind: 'path',
    op: 'add',
    start: [pts[0]![0], pts[0]![1]],
    segments: pts.slice(1).map((p) => ({ kind: 'line', to: [p[0], p[1]] })),
    closed: true,
    fillets: pts.map((_, vertex) => ({ vertex, radius: 0.6 })),
  }
  return [
    star,
    { kind: 'rectangle', op: 'add', center: [-100, 0], length: 40, width: 20, cornerRadius: 2 },
    { kind: 'circle', op: 'subtract', center: [-30, 0], diameter: 36 },
    {
      kind: 'rectangle',
      op: 'subtract',
      center: [32.5, 0],
      length: 35,
      width: 40,
      cornerRadius: 5,
    },
  ]
}

/** Parameter checks of one tool radius R as K1 measured them: width and rest material. */
function checks(port: Region2dPort, r: Region, radius: number): void {
  const inner = port.offset(r, radius).unwrap()
  const opened = port.offset(inner, -radius).unwrap()
  port.difference(r, opened).unwrap()
}

it('resolves a 200-element shape within the command budget', () => {
  const port = loadRegion2dSync(nodeCavalierWasm()).unwrap()
  const def = starShape(98)
  const r = resolveDefinition(port, def).unwrap()
  if (r.kind !== 'region') throw new Error('expected a region')
  const elements = regionLoops(r.region).reduce((s, l) => s + l.elements.length, 0)
  const resolveMs = median(50, () => resolveDefinition(port, def).unwrap())
  const checkMs = median(50, () => checks(port, r.region, 3))
  // the share of resolveShape itself: items to chains, fillets, the crossing test (no port)
  let k = 0
  const cachedMs = median(50, () => resolveShape(port, starShape(98, 1 + ++k * 1e-9)))
  const hitMs = median(200, () => resolveShape(port, def))
  console.log(
    [
      `resolveShape of a ${elements}-element shape (98-corner filleted path + 3 items) ` +
        `${resolveMs.toFixed(2)} ms uncached, ${cachedMs.toFixed(2)} ms on a cache miss ` +
        `(key included), ${(hitMs * 1000).toFixed(0)} µs on a hit`,
      `+ checks of one tool ${checkMs.toFixed(2)} ms = ${(resolveMs + checkMs).toFixed(2)} ms ` +
        `(budget 3 ms)`,
    ].join('\n'),
  )
  expect(elements).toBeGreaterThanOrEqual(200)
  expect(resolveMs + checkMs).toBeLessThanOrEqual(3)
})

it('edits one item of a 200-element shape through the dispatcher', async () => {
  const port = loadRegion2dSync(nodeCavalierWasm()).unwrap()
  const s = await designSetup({ services: { region2d: port } })
  const src = (v: number) => String(Math.round(v * 1e6) / 1e6)
  const items = starShape(98).map((item) => mapItem(item, (v) => src(v)))
  await s.run('design.shape.add', { partId: s.partId, items })
  let w = 40
  const edit = () =>
    s.run('design.shape.item.update', {
      partId: s.partId,
      shapeId: 'shape1',
      index: 1,
      length: String(++w),
    })
  for (let i = 0; i < 5; i++) await edit()
  const times: number[] = []
  for (let i = 0; i < 30; i++) {
    const t = performance.now()
    await edit()
    times.push(performance.now() - t)
  }
  times.sort((a, b) => a - b)
  const editMs = times[15]!
  console.log(
    `design.shape.item.update of one item of the 205-element shape: ${editMs.toFixed(2)} ms per ` +
      'command (parse, load of the other items, resolve on a cache miss, warnings, commit)',
  )
  expect(editMs).toBeLessThanOrEqual(10)
})

it('resolves and checks a 200-element shape operation within the command budget (K4)', () => {
  const port = loadRegion2dSync(nodeCavalierWasm()).unwrap()
  const options = (tool: number): ParameterCheckOptions => ({
    tools: [flat(6), flat(3)],
    unitSystem: 'metric',
    region2d: port,
    operationTools: {
      pocket1: { tool: flat(tool), generalized: true, locked: false, label: 'flat end mill' },
    },
  })
  const pocketOf = (region: Region): PartGeometryInput => ({
    stock: { length: 400, width: 400, thickness: 40 },
    operations: [
      {
        kind: 'pocket',
        id: 'pocket1',
        onZ: 0,
        depth: 10,
        floorRadius: 0,
        shape: { center: [200, 200], contour: { kind: 'region', region } },
      },
    ],
  })
  // a new shape every run (scale + 1e-9 each time), so resolve and the measure caches miss
  let k = 0
  const fresh = (): Region => {
    const r = resolveShape(port, starShape(98, 1 + ++k * 1e-9)).unwrap()
    if (r.kind !== 'region') throw new Error('expected a region')
    return r.region
  }
  const totalMs = median(50, () => parameterChecks(pocketOf(fresh()), options(6)))
  const codes = parameterChecks(pocketOf(fresh()), options(6)).map((w) => w.code)
  const resolveMs = median(50, fresh)
  // the auto choice on Apply: fit and rest material of the 10 metric standard sizes, uncached
  const choiceMs = median(20, () => {
    const m = shapeMeasure(port, pocketOf(fresh()).operations[0]!)!
    for (const d of [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12]) if (m.fits(d / 2)) m.rest(d / 2)
  })
  console.log(
    `resolve + parameter checks (K4) of the 205-element star pocket with a 6 mm tool: ` +
      `${totalMs.toFixed(2)} ms (resolve ${resolveMs.toFixed(2)} ms; budget 3 ms); warnings ` +
      `${codes.join(', ') || 'none'}; fit + rest of 10 sizes (auto choice) ${choiceMs.toFixed(2)} ms ` +
      '+ resolve',
  )
  expect(totalMs).toBeLessThanOrEqual(3)
})

/**
 * A closed path of `n` Béziers around a wavy circle (shape curves, DF455): each curve bulges a
 * little off its chord, as an imported outline would. `bump` moves one handle.
 */
function curvyShape(n: number, scale = 1, bump = 0): ShapeDefinition {
  const at = (i: number, r: number): [number, number] => {
    const a = (2 * Math.PI * i) / n
    return [r * scale * Math.cos(a), r * scale * Math.sin(a)]
  }
  const segments = Array.from({ length: n }, (_, k) => ({
    kind: 'bezier' as const,
    c1: at(k + 1 / 3, k % 2 === 0 ? 104 + (k === 0 ? bump : 0) : 98),
    c2: at(k + 2 / 3, k % 2 === 0 ? 104 : 98),
    to: k === n - 1 ? at(0, 100) : at(k + 1, 100),
  }))
  return [{ kind: 'path', op: 'add', start: at(0, 100), segments, closed: true }]
}

it('resolves a 500-curve path, and re-resolves it after dragging one handle (DF455)', () => {
  const port = loadRegion2dSync(nodeCavalierWasm()).unwrap()
  let k = 0
  // every curve new (scaled): the fit of all 500 curves, uncached
  const coldMs = median(10, () => resolveDefinition(port, curvyShape(500, 1 + ++k * 1e-9)).unwrap())
  const r = resolveDefinition(port, curvyShape(500)).unwrap()
  const elements = r.kind === 'region' ? regionLoops(r.region)[0]!.elements.length : 0
  // one handle moved: 499 curves come from the per-segment memo
  let b = 0
  const dragMs = median(30, () => resolveDefinition(port, curvyShape(500, 1, ++b * 1e-6)).unwrap())
  console.log(
    `resolve of a 500-Bézier path (${elements} elements): ${coldMs.toFixed(2)} ms cold ` +
      `(${((coldMs * 1000) / 500).toFixed(0)} µs per curve), ${dragMs.toFixed(2)} ms after ` +
      'dragging one handle (memo)',
  )
  expect(elements).toBeLessThanOrEqual(20_000)
  expect(dragMs).toBeLessThanOrEqual(coldMs / 3)
  expect(dragMs).toBeLessThanOrEqual(40) // the crossing test of 4000 elements dominates
})
