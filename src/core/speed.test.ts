/**
 * Quick speed tests, part of the normal checks (PF8, docs/conventions/testing.md#quick-speed-tests):
 * they catch work that became several times slower or grows faster than the job. Time is counted in
 * units of a fixed workload (`timesUnit`) or against a smaller job of the same kind, never in
 * milliseconds; the budgets themselves stay in the *.perf.ts files. Each limit is about three times
 * the value measured when it was set (behind it, 2026-12-26): a limit that fails is reported, not raised.
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../shared/testing/result'
import { timesAsLong, timesUnit } from '../shared/testing/speed'
import { at, clonesHeavy, lid } from './design/design-command.fixture'
import { CUTOUT } from './design/enclosure-lid.testing'
import { resolvePattern } from './design/pattern/layout'
import { resolveDefinition } from './design/shape'
import { star } from './geometry/2d/testing/fixtures'
import type { Region2dPort } from './geometry/2d/port'
import type { Vec2 } from './geometry/model'
import { nodeRegion2d } from './geometry/2d/testing/node-wasm'
import { importSvg } from './import/svg/import'
import { queryPlan, ui } from './plan/plan-queries.fixture'
import { createKeptPrograms } from './post/kept-programs'
import { exportPlan } from './post/plan-export'
import { analyseGcodeFile } from './run/gcode-file-analysis'
import { simulateStock } from './stock/simulate-stock'
import { generateRegionPocket } from './toolpath/region-pocket'
import { standingMaterial } from './toolpath/standing-material'
import { StockHeights } from './toolpath/stock-heights'
import { simulateHeightmap, type SimulateInput } from './toolpath/simulate'
import { cutting, endMill, HEIGHTS, RATES } from './toolpath/testing/fixtures'
import { ENCLOSURE_STOCK, ENCLOSURE_TOP_NC, parseGcode, readGcode } from './toolpath/testing/gcode'

const region2d = nodeRegion2d()

/** The 2D port with its calls counted: work that load cannot change. */
function counted(): { port: Region2dPort; calls: () => number } {
  let calls = 0
  const port = new Proxy(nodeRegion2d(), {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver)
      if (typeof value !== 'function') return value
      return (...args: unknown[]): unknown => {
        calls++
        return Reflect.apply(value, target, args)
      }
    },
  })
  return { port, calls: () => calls }
}
const log = (name: string, v: number) => console.log(`speed: ${name} ${v.toFixed(2)}`)

// the time limit of a test is for a hang only: on a loaded machine one takes ten times as long
describe('speed', { timeout: 120_000 }, () => {
  it('a design command on the lid', async () => {
    const { port, calls } = counted()
    const { s, cutout } = await lid(port)
    let d = 22
    const update = () =>
      s.run('design.profile.update', {
        partId: s.partId,
        operationId: cutout,
        shape: {
          kind: 'circle',
          center: at(CUTOUT.centre),
          diameter: `${(d = d === 22 ? 22.5 : 22)}`,
        },
      })
    await update()
    await update()
    const before = calls()
    await update()
    const work = calls() - before
    const units = await timesUnit(update)
    log('lid command: 2D calls', work)
    log('lid command', units)
    expect(work).toBeLessThanOrEqual(30) // 22
    expect(units).toBeLessThan(35) // 8–14
  })

  it('a design command on a part with 100 clones', async () => {
    const { port, calls } = counted()
    const { s, pocket } = await clonesHeavy(port)
    let w = 30
    const update = () =>
      s.run('design.pocket.update', {
        partId: s.partId,
        operationId: pocket,
        shape: {
          kind: 'rectangle',
          center: ['320', '320'],
          length: '40',
          width: `${(w = w === 30 ? 31 : 30)}`,
        },
      })
    await update()
    await update()
    const before = calls()
    await update()
    const work = calls() - before
    const units = await timesUnit(update)
    log('clones command: 2D calls', work)
    log('clones command', units)
    expect(work).toBeLessThanOrEqual(6) // 2: it does not grow with the clones
    expect(units).toBeLessThan(35) // 8–14
  })

  it('the cells of a pattern grow with their number', async () => {
    const cells = (length: number, width: number) => () =>
      resolvePattern(
        region2d,
        {
          kind: 'pattern',
          op: 'add',
          cell: [{ kind: 'circle', op: 'add', center: [0, 0], diameter: 3 }],
          cellRotation: 0,
          lattice: 'hex',
          angle: 0,
          spacing: { gap: 1 },
          boundary: { min: [0, 0], max: [length, width] },
          margin: 3,
        },
        (def) => resolveDefinition(region2d, def),
      ).unwrap().cells
    const [large, small] = [cells(160, 130), cells(80, 65)]
    const more = large() / small()
    const times = await timesAsLong(large, small)
    log(`pattern ×${more.toFixed(1)}`, times)
    expect(times).toBeLessThan(3 * more) // 0.9–1 × more
  })

  // PF1: every cell at a wall was measured against every edge of the pattern
  it('the check for standing material grows with the pattern', async () => {
    const check = (n: number) => {
      const pitch = 8
      const size = n * pitch
      const field = new StockHeights([size, size], { minX: 0, minY: 0, maxX: size, maxY: size })
      const rings: Vec2[][] = []
      for (let a = 0; a < n; a++)
        for (let b = 0; b < n; b++) {
          const [x, y] = [a * pitch + 1, b * pitch + 1]
          rings.push([
            [x, y],
            [x + 6, y],
            [x + 6, y + 6],
            [x, y + 6],
          ])
        }
      // each pocket is cut to its floor but for the cells at its wall, as the field reads them
      for (let k = 0; k < field.top.length; k++) {
        if (field.top[k] === -Infinity) continue
        const i = k % field.nx
        const u = ((field.i0 + i + 0.5) * field.cell) % pitch
        const v = ((field.j0 + (k - i) / field.nx + 0.5) * field.cell) % pitch
        field.top[k] = Math.min(u, v) > 1.5 && Math.max(u, v) < 6.5 ? -3 : 0
      }
      const floor = {
        rings,
        plane: [-3, 0, 0] as const,
        lowest: -3,
        leave: 0,
        wall: 0,
        step: 1,
        scallop: 0,
        smear: 0,
        later: false,
        last: true,
        within: () => true,
      }
      return () => expect(standingMaterial(field, endMill(3), floor, true)).toBeUndefined()
    }
    const times = await timesAsLong(check(30), check(10))
    log('standing material ×9', times)
    expect(times).toBeLessThan(3 * 9) // 9–17; ×75 with every cell against every edge
  })

  it('the toolpath of a pocket with 200 corners', async () => {
    const region = region2d.normalise(star(200)).unwrap()
    const tool = endMill(6)
    const units = await timesUnit(
      () =>
        generateRegionPocket(
          {
            planOperationId: 'speed',
            tool,
            cutting: cutting(tool, { stepover: 2.4, stepdown: 1.5 }),
            heights: HEIGHTS,
            stock: { length: 250, width: 250, thickness: 20 },
            operation: { region, onZ: 0, depth: 6 },
            strategy: {
              entry: 'helix',
              helixDiameter: 4.8,
              rampAngle: 3,
              finishAllowance: 0.2,
              finishStepdown: 6,
              direction: 'climb',
            },
            maxFeedRate: RATES,
          },
          region2d,
        ).unwrap(),
      3,
    )
    log('pocket', units)
    expect(units).toBeLessThan(150) // 49–51
  })

  it('what the Plan window asks after an edit', async () => {
    const p = await queryPlan({ pockets: 6, drills: 1, length: 200, width: 150 })
    p.query('plan.warning.list')
    await p.generate()
    const op = p.pocketOps()[3]!.id
    let feed = 700
    const units = await timesUnit(async () => {
      await p.feed(op, (feed += 1))
      p.d.query('project.pending.get', {}, ui)
      p.query('plan.operation.list')
      p.query('plan.warning.list')
      p.query('plan.stale.list')
    }, 2)
    log('plan queries', units)
    expect(units).toBeLessThan(180) // 55–60
  })

  it('the program Start runs, once it is checked', async () => {
    const p = await queryPlan({ pockets: 12, drills: 4, length: 200, width: 150 })
    // (the fixture's clamps stand in the outline)
    await p.run('plan.workholding.set', { planId: p.planId, setupId: p.setupId, items: [] })
    await p.generate()
    const { doc } = p.d
    const kept = { ...p.services, programs: createKeptPrograms() }
    const lines = async (services: typeof kept | typeof p.services) =>
      expectOk(await exportPlan(doc, p.planId, services, { setupId: p.setupId })).lines.length
    expect(await lines(kept)).toBe(await lines(p.services))
    const times = await timesAsLong(
      () => lines(kept),
      () => lines(p.services),
    )
    log('kept program / export', times)
    expect(kept.programs.hits).toBeGreaterThan(0)
    expect(times).toBeLessThan(0.05) // 0.003
  })

  it('the stock model against the plain cut map', async () => {
    const input: SimulateInput = {
      stock: ENCLOSURE_STOCK,
      cell: 0.5,
      setups: [
        { direction: '+z', rotation: 0, toolpaths: parseGcode(readGcode(ENCLOSURE_TOP_NC)) },
      ],
    }
    const times = await timesAsLong(
      () => expectOk(simulateStock(input)),
      () => expectOk(simulateHeightmap(input)),
    )
    log('stock model / cut map', times)
    expect(times).toBeLessThan(4) // 1.1–1.3
  })

  it('reading a gCode file of 5 000 lines', async () => {
    const lines = ['G90 G94', 'G17', 'G21', 'S18000 M3', 'G0 X0 Y0', 'G1 Z-1 F300']
    for (let row = 0; lines.length < 5_000; row++) {
      const x = row % 2 === 0 ? '100.000' : '0.000'
      const y = (row * 0.02).toFixed(3)
      lines.push(`G1 X${x} Y${y} F1200`, `G2 X${x} Y${(row * 0.02 + 0.02).toFixed(3)} I0 J0.01`)
    }
    const text = [...lines, 'M5', 'M30'].join('\n')
    expect(analyseGcodeFile(text).prepared.refusalCount).toBe(0)
    const units = await timesUnit(() => analyseGcodeFile(text), 3)
    log('gCode file', units)
    expect(units).toBeLessThan(140) // 43–49
  })

  it('importing an SVG of 600 rounded rectangles', async () => {
    const rects = Array.from(
      { length: 600 },
      (_, k) =>
        `<rect x="${(k % 30) * 5}" y="${Math.floor(k / 30) * 4}" width="3" height="2" rx="0.5"/>`,
    )
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="300mm" height="300mm" ` +
      `viewBox="0 0 300 300">${rects.join('')}</svg>`
    const units = await timesUnit(() => importSvg(svg, { split: 'loop' }).unwrap(), 3)
    log('SVG', units)
    expect(units).toBeLessThan(50) // 12–16
  })
})
