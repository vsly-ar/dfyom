// Test-only: the columns of the concept table, and how one of its cells is made and judged: the
// feature in the concept, planned, exported, its program text replayed, and the stock that is left
// compared with where the design says each copy of the plain feature lies.
// Doc: docs/architecture/concept-table.md
import { expectOk } from '../../../shared/testing/result'
import type { AppError } from '../../../shared/errors/app-error'
import { uiSource } from '../../commands/testing'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { evaluatePart } from '../../geometry/evaluate'
import { loadManifold } from '../../geometry/manifold'
import { deg, len, libraryInput, machineValues, num } from '../../library/library.fixture'
import { partGeometryInput } from '../../design/load'
import { toolpathTool } from '../../toolpath/inputs'
import type { ToolpathTool } from '../../toolpath/model'
import { Heightmap } from '../../toolpath/testing/oracles'
import { programCuts } from '../../toolpath/testing/stock-oracle'
import { flat6, planSetup, type PlanSetup } from '../plan.fixture'
import { laserHead } from '../laser-marks.fixture'
import { overcutApp, type Wrong } from '../overcut.fixture'
import { loadPlan } from '../plan'
import { beamOf } from '../../post/laser-check.fixture'
import {
  CELL,
  FEATURES,
  fromOutline,
  type Command,
  type Feature,
  type Place,
} from './features.fixture'

export const region2d = nodeRegion2d()
const ui = uiSource()
const T = CELL.thickness

/** A height field of the plain example: the reference every concept is compared with. */
export interface Reference {
  /** Height at a point of the cell (mm, 0 = its face, −∞ = nothing there). */
  at(x: number, y: number): number
}
const REF = 0.05

/** The highest surface of a closed mesh over the cell, on a grid of `REF`. */
function heights(e: { positions: ArrayLike<number>; indices: ArrayLike<number> }): Reference {
  const nx = Math.round(CELL.length / REF)
  const ny = Math.round(CELL.width / REF)
  const z = new Float64Array(nx * ny).fill(-Infinity)
  const P = e.positions
  for (let t = 0; t < e.indices.length; t += 3) {
    const [a, b, c] = [3 * e.indices[t]!, 3 * e.indices[t + 1]!, 3 * e.indices[t + 2]!]
    const [ax, ay, bx, by, cx, cy] = [P[a]!, P[a + 1]!, P[b]!, P[b + 1]!, P[c]!, P[c + 1]!]
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    if (Math.abs(det) < 1e-12) continue
    const cells = (lo: number, hi: number, n: number) => [
      Math.max(0, Math.ceil(lo / REF - 0.5 - 1e-6)),
      Math.min(n - 1, Math.floor(hi / REF - 0.5 + 1e-6)),
    ]
    const [i0, i1] = cells(Math.min(ax, bx, cx), Math.max(ax, bx, cx), nx)
    const [j0, j1] = cells(Math.min(ay, by, cy), Math.max(ay, by, cy), ny)
    for (let j = j0!; j <= j1!; j++)
      for (let i = i0!; i <= i1!; i++) {
        const x = (i + 0.5) * REF
        const y = (j + 0.5) * REF
        const u = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / det
        const v = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / det
        if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue
        const h = P[a + 2]! + u * (P[b + 2]! - P[a + 2]!) + v * (P[c + 2]! - P[a + 2]!)
        if (h > z[j * nx + i]!) z[j * nx + i] = h
      }
  }
  return {
    at: (x, y) => z[Math.floor(y / REF) * nx + Math.floor(x / REF)]!,
  }
}

const kept = new Map<string, Promise<Reference>>()
/** The plain example's own design, evaluated once per file; `probes` tie it to numbers by hand. */
export const reference = (name: string): Promise<Reference> => {
  let r = kept.get(name)
  if (r === undefined) {
    r = (async () => {
      const s = await planSetup({ part: false, services: { region2d }, stock: stockOf(44, 32) })
      for (const [cmd, args] of FEATURES[name]!.add({ x: 0, y: 0 }))
        await s.run(cmd, { partId: s.partId, ...args })
      const kernel = expectOk(await loadManifold())
      const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
      return heights(
        expectOk(kernel.withSolids((solids) => evaluatePart(input, solids, undefined, region2d))),
      )
    })()
    kept.set(name, r)
  }
  return r
}

const stockOf = (length: number, width: number, thickness: number = T) => ({
  name: 'Block',
  shape: 'block' as const,
  length: String(length),
  width: String(width),
  thickness: String(thickness),
  material: { name: '6061-T6', class: 'aluminum' as const },
})

/** What the stock must look like in a setup: heights by the setup's u, v; undefined: not looked at. */
type Want = (u: number, v: number) => number | undefined

interface Scene {
  readonly s: PlanSetup
  /** Lines the laser draws beside the example's: distance from them, by the setup's u, v. */
  readonly drawn?: (u: number, v: number) => number
  /** The plans to make. */
  readonly plans: readonly {
    readonly partId: string
    readonly args?: object
    readonly machine?: { x: string; y: string }
    readonly tile?: object
    /** What each setup's up face must look like, by direction, over all its tiles. */
    readonly want: Readonly<Record<string, Want>>
    /** The block's underside in the setup (mm); absent: its thickness down. */
    readonly bottom?: (u: number, v: number) => number
  }[]
}

type Build = (s: PlanSetup, f: Feature, ref: Reference) => Promise<Scene>
interface Concept {
  readonly stock: object
  readonly build: Build
}

const TILT = 10
const SLOPE = (TILT * Math.PI) / 180
const mm = (q: { exact: { num: string; den: string } }) => Number(q.exact.num) / Number(q.exact.den)

const inCell = (x: number, y: number) =>
  x > 0.1 && x < CELL.length - 0.1 && y > 0.1 && y < CELL.width - 0.1
/** The plain example with its corner at (x0, y0), the untouched (or faced) face round it. */
const placed =
  (f: Feature, ref: Reference, places: readonly ((u: number, v: number) => [number, number])[]) =>
  (u: number, v: number) => {
    let z = f.whole === true ? ref.at(1, 1) : 0
    for (const p of places) {
      const [x, y] = p(u, v)
      if (inCell(x, y)) z = Math.min(z, ref.at(x, y))
    }
    return z
  }
const moved = (x0: number, y0: number) => (u: number, v: number) =>
  [u - x0, v - y0] as [number, number]

const add = async (s: PlanSetup, partId: string, commands: readonly Command[]) => {
  for (const [name, args] of commands) await s.run(name, { partId, ...args })
}
const simple = async (s: PlanSetup, f: Feature, at: Place, want: Want): Promise<Scene> => {
  await add(s, s.partId, f.add(at))
  return { s, plans: [{ partId: s.partId, want: { '+z': want } }] }
}

export const CONCEPTS: Readonly<Record<string, Concept>> = {
  plain: {
    stock: stockOf(44, 32),
    build: (s, f, ref) => simple(s, f, { x: 0, y: 0 }, placed(f, ref, [moved(0, 0)])),
  },
  frame: {
    stock: stockOf(70, 54),
    async build(s, f, ref) {
      await s.run('design.part.update', {
        partId: s.partId,
        frame: { size: ['44', '32'], at: ['15', '9'] },
      })
      return simple(s, f, { x: 0, y: 0 }, (u, v) =>
        inCell(u - 15, v - 9) ? ref.at(u - 15, v - 9) : undefined,
      )
    },
  },
  clone: {
    stock: stockOf(94, 40),
    async build(s, f, ref) {
      const at = moved(1, 2)
      const scene = await simple(s, f, { x: 1, y: 2 }, placed(f, ref, [at, moved(49, 6)]))
      await s.run('design.clones.add', {
        partId: s.partId,
        source: f.source,
        rows: [{ kind: 'offset', count: 1, du: '48', dv: '4' }],
      })
      return scene
    },
  },
  mirror: {
    stock: stockOf(94, 40),
    async build(s, f, ref) {
      const scene = await simple(
        s,
        f,
        { x: 1, y: 2 },
        placed(f, ref, [moved(1, 2), (u, v) => [94 - u - 1, v - 2]]),
      )
      await s.run('design.clones.add', {
        partId: s.partId,
        source: f.source,
        rows: [{ kind: 'mirror', flip: 'u', at: '47' }],
      })
      return scene
    },
  },
  tile: {
    // the part is longer than the machine's travel; round it is waste for the tile marks. A pocket
    // at each end makes the cut longer than a window, so the seam runs through the example.
    stock: stockOf(134, 60),
    async build(s, f, ref) {
      await s.run('design.part.update', {
        partId: s.partId,
        frame: { size: ['118', '40'], at: ['8', '10'] },
      })
      // what lies outside an outline is not cut: an outline is tiled by itself on less travel
      const alone = f.outline === true
      const ends = alone ? [] : [7, 111]
      const example = placed(f, ref, [moved(45, 14)])
      const scene = await simple(s, f, { x: 37, y: 4 }, (u, v) => {
        if (u < 8.2 || u > 125.8 || v < 10.2 || v > 49.8) return undefined
        const z = example(u, v)
        const end = alone ? undefined : ends.find((x) => Math.hypot(u - 8 - x, v - 30) < 4)
        return end === undefined ? z : z - 2
      })
      for (const x of ends)
        await s.run('design.pocket.add', {
          partId: s.partId,
          shape: { kind: 'circle', center: [String(x), '20'], diameter: '8' },
          depth: '2',
        })
      return {
        ...scene,
        plans: scene.plans.map((p) => ({
          ...p,
          machine: { x: alone ? '44' : '90', y: '800' },
          tile: { overlap: alone ? '14' : '36', islands: false },
        })),
      }
    },
  },
  'second side': {
    stock: stockOf(44, 32),
    async build(s, f, ref) {
      await add(s, s.partId, f.add({ x: 0, y: 0, on: 'stock.bottom' }))
      const top = {
        kind: 'rectangle',
        center: ['20', '18'],
        length: '9',
        width: '7',
        cornerRadius: '3.2',
      }
      await s.run('design.pocket.add', { partId: s.partId, shape: top, depth: '2' })
      const through = (z: number) => z <= -T
      return {
        s,
        plans: [
          {
            partId: s.partId,
            want: {
              '-z': placed(f, ref, [moved(0, 0)]),
              '+z': (u, v) => {
                const dx = Math.max(0, Math.abs(u - 20) - (4.5 - 3.2))
                const dy = Math.max(0, Math.abs(v - 18) - (3.5 - 3.2))
                const inTop = Math.hypot(dx, dy) < 3.2 ? -2 : 0
                // a hole through it from below, seen from the top
                if (inCell(u, 32 - v) && through(ref.at(u, 32 - v))) return undefined
                return inTop
              },
            },
          },
        ],
      }
    },
  },
  plane: {
    // 8 mm from the hinge: under a turned pocket the core takes the material below its whole disc
    stock: stockOf(44, 42, 24),
    async build(s, f, ref) {
      await add(s, s.partId, [
        ['design.plane.set', { hinge: 'vMin', angle: `${TILT}°` }],
        ['design.facing.add', { on: 'plane1', depth: '0' }],
        ...f.add({ x: 0, y: 8, on: 'plane1' }),
      ])
      return {
        s,
        plans: [
          {
            partId: s.partId,
            want: { tilt: (u, v) => (inCell(u, v - 8) ? ref.at(u, v - 8) : undefined) },
            // the plane through the front top edge; the block's bottom 24 mm below its top
            bottom: (_, v) => (-24 + v * Math.sin(SLOPE)) / Math.cos(SLOPE),
          },
        ],
      }
    },
  },
  split: {
    stock: stockOf(44, 32),
    async build(s, f, ref) {
      await add(s, s.partId, [
        ...f.add({ x: 0, y: 0 }),
        ['design.split.set', { split: { lines: [{ axis: 'x', at: '22' }] } }],
      ])
      const pieces = Object.values(s.d.doc.parts).filter((p) => p.derivedFrom !== undefined)
      return {
        s,
        plans: pieces.map((p, i) => {
          const [ox, oy] = p.offset!.map(mm) as [number, number]
          const [from, to] = i === 0 ? [0, 22] : [22, 44]
          return {
            partId: p.id,
            want: {
              '+z': (u: number, v: number) => {
                const x = u - ox
                return x > from && x < to && inCell(x, v - oy) ? ref.at(x, v - oy) : undefined
              },
            },
          }
        }),
      }
    },
  },
  mark: {
    stock: stockOf(44, 32),
    async build(s, f, ref) {
      const scene = await simple(s, f, { x: 0, y: 0 }, placed(f, ref, [moved(0, 0)]))
      await s.run('design.mark.add', {
        partId: s.partId,
        ...(f.whole === true ? { on: 'facing1.floor' } : {}),
        shape: {
          kind: 'rectangle',
          center: ['39', '27'],
          length: '6',
          width: '5',
          cornerRadius: '0',
        },
      })
      return { ...scene, drawn: fromOutline(39, 27, 6, 5) }
    },
  },
  neighbour: {
    stock: stockOf(104, 40),
    async build(s, f, ref) {
      const at = (x: number) => ({ size: ['44', '32'], at: [String(x), '4'] })
      await s.run('design.part.update', { partId: s.partId, frame: at(4) })
      const { partId: other } = (await s.run('design.part.add', {
        name: 'Other',
        onStockOf: s.partId,
        frame: at(55),
      })) as { partId: string }
      await add(s, s.partId, f.add({ x: 0, y: 0 }))
      await add(s, other, f.add({ x: 0, y: 0 }))
      const want: Want = (u, v) => {
        for (const x of [4, 55]) if (inCell(u - x, v - 4)) return ref.at(u - x, v - 4)
        return undefined
      }
      return { s, plans: [{ partId: s.partId, args: { parts: 'all' }, want: { '+z': want } }] }
    },
  },
}

export interface Outcome {
  state: 'correct' | 'refused' | 'off'
  /** Who refused, or what is off. */
  why?: string
  /** Findings (code rule severity) of Design and Plan. */
  findings: string[]
  programs: string[]
  details?: string
}

const said = (e: AppError) =>
  `${e.code}${e.issues.length > 0 ? ` ${e.issues.map((i) => i.rule).join(',')}` : ''}: ${e.message} ${e.issues.map((i) => i.message).join('; ')}`

/** Lateral and vertical tolerance (mm). */
export const SIDE = 0.1
export const DEPTH_OF_CUT = 0.05
const HM = 0.2
/** A drawn line's half width on the grid, and the mark `Reference.at` gives it. */
const LINE = 0.15
const DRAWN = -100
/** A finish's spots are round: this share of its area may stay bare. */
const BARE = 0.12

/** Design's words for a feature it leaves out of the pieces of a split. */
const LEFT_OUT = /lies across a split: add it|faces a region: face/

/** Tools the examples need beside the plan fixture's. */
async function tools(s: PlanSetup) {
  const more = (name: string, over: object) =>
    s.run('library.tool.add', { values: libraryInput({ ...flat6(), name, ...over }) })
  await more('Flat 3', { diameter: len('3'), fluteLength: len('14'), presets: [] })
  for (const a of ['60', '90'])
    await more(`V ${a}`, {
      type: 'chamferMill',
      diameter: len('6'),
      angle: deg(a),
      fluteLength: len(a === '60' ? '5' : '3'),
      fluteCount: num('2'),
      presets: [],
    })
}

/** How the program of a cell is spoilt on purpose, to prove that the check sees it. */
export interface Spoilt {
  readonly generators?: Wrong
  /** Changes a line of the laser's part, which no generator makes. */
  readonly laserLine?: (line: string) => string
}

export async function cell(
  featureName: string,
  conceptName: string,
  spoilt?: Spoilt,
): Promise<Outcome> {
  const f = FEATURES[featureName]!
  const c = CONCEPTS[conceptName]!
  const solid = await reference(featureName)
  // the scene's `want` is asked twice: for the heights, and for the lines the laser draws
  let drawing = false
  const ref: Reference = {
    at: (x, y) =>
      drawing
        ? (f.drawn?.(x, y) ?? Infinity) <= LINE
          ? DRAWN
          : 0
        : solid.at(x, y) - (f.skin?.in(x, y) === true ? f.skin.depth : 0),
  }
  const s0 = await planSetup({ part: false, services: { region2d }, stock: c.stock })
  await tools(s0)
  let refused: AppError | undefined
  const s: PlanSetup = {
    ...s0,
    run: async (name, args) => {
      const r = await s0.d.dispatch(name, args, ui)
      if (r.isErr()) {
        refused = r.unwrapErr()
        throw new Error(`refused ${name}`)
      }
      return r.unwrap().value
    },
  }
  const findings: string[] = []
  const programs: string[] = []
  // an error of the app itself is no reason a user can act on
  const no = (why: string): Outcome => ({
    state: why.includes('internal.') ? 'off' : 'refused',
    why,
    findings,
    programs,
  })
  let scene: Scene
  try {
    scene = await c.build(s, f, ref)
    await s.run('project.apply', {})
  } catch (e) {
    if (refused === undefined) throw e
    return no(`design ${said(refused)}`)
  }
  for (const part of Object.keys(s.d.doc.parts)) {
    const w = expectOk(s.d.query('design.warning.list', { partId: part }, ui)).value as {
      warnings: { code: string; severity?: string; operation?: string; message: string }[]
    }
    for (const x of w.warnings)
      findings.push(`D ${x.code} ${x.severity ?? ''} ${x.operation ?? ''}: ${x.message}`)
  }
  // what a split cannot give to a piece is named in Design; the pieces are made without it
  const across = findings.find((x) => LEFT_OUT.test(x))
  if (across !== undefined) return no(`design finding ${across}`)
  let off = 0
  let details = ''
  for (const p of scene.plans) {
    const laser = s.d.doc.parts[p.partId]!.operations.some((o) => o.kind === 'mark')
    const { kind: _, ...m } = machineValues()
    const machine = (await s.run('library.machine.add', {
      values: libraryInput({
        ...m,
        name: 'Router',
        ...(laser ? { laser: laserHead() } : {}),
        ...(p.machine === undefined
          ? {}
          : { travel: { x: len(p.machine.x), y: len(p.machine.y), z: len('100') } }),
      }),
    })) as { id: string }
    let planId: string
    try {
      planId = (
        (await s.run('plan.create', {
          partId: p.partId,
          machineLibraryItemId: machine.id,
          ...p.args,
        })) as { planId: string }
      ).planId
      if (p.tile !== undefined)
        await s.run('plan.setup.update', {
          planId,
          setupId: s.plan(planId).setups[0]!.id,
          tiling: p.tile,
        })
    } catch (e) {
      if (refused === undefined) throw e
      return no(`plan ${said(refused)}`)
    }
    for (const setup of s.plan(planId).setups)
      for (const x of setup.passes)
        if (x.type === 'laserLine')
          await s.run('plan.operation.update', {
            planId,
            planOperationId: x.targets[0]!.op,
            passes: [{ params: { laserPreset: 'Marks' } }],
          })
    const app = overcutApp(s.d.doc, s.library, planId, { wrong: spoilt?.generators })
    const { jobId } = expectOk(await app.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    const done = expectOk(await app.d.job(jobId).unwrap().result) as {
      operations: {
        planOperationId: string
        status: string
        error?: { code: string; message: string }
      }[]
    }
    const listed = expectOk(app.d.query('plan.warning.list', { planId }, ui)).value as {
      warnings: { code: string; rule?: string; severity: string; message: string }[]
    }
    for (const w of listed.warnings)
      if (w.severity !== 'info') findings.push(`P ${w.code} ${w.rule} ${w.severity}: ${w.message}`)
    const failed = done.operations.filter((o) => o.status === 'failed')
    if (failed.length > 0) return no(`toolpath ${JSON.stringify(failed)}`)
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    const cones: Record<string, ToolpathTool> = {}
    for (const [id, t] of plan.tools) cones[t.name] = toolpathTool(t, id)
    const fields = new Map<string, Heightmap>()
    const burnt = new Map<string, Heightmap>()
    const block = plan.stock
    for (const setup of plan.setups) {
      // the app's own overcut check must be content too; it may not hide what this one would see
      const e = await app.export({ setupId: setup.id, acceptOvercut: spoilt !== undefined })
      if (e.isErr()) return no(`export ${said(e.unwrapErr())}`)
      const { text } = e.unwrap()
      programs.push(text)
      const dir = s.plan(planId).setups.find((x) => x.id === setup.id)!
      const dirOf = dir.plane === undefined ? (dir.direction ?? '+z') : 'tilt'
      let hm = fields.get(dirOf)
      if (hm === undefined) {
        hm = new Heightmap(block.length.canonical, block.width.canonical, HM)
        fields.set(dirOf, hm)
      }
      const dto = s.plan(planId).setups.find((x) => x.id === setup.id)!
      const zero = zeroOf(s, planId, dto.id)
      const spindle = text.split(/^\(DFYOM HEAD CHANGE \d+: laser/m)[0]!
      for (const { tool, tp } of programCuts(spindle, cones)) {
        const shifted = {
          ...tp,
          passes: tp.passes.map((x) => ({
            ...x,
            moves: x.moves.map((mv) =>
              mv.kind === 'drill'
                ? mv
                : {
                    ...mv,
                    to: [mv.to[0] + zero[0], mv.to[1] + zero[1], mv.to[2]] as const,
                    ...(mv.kind === 'arc'
                      ? { center: [mv.center[0] + zero[0], mv.center[1] + zero[1]] as const }
                      : {}),
                  },
            ),
          })),
        }
        hm.sweep(tool, shifted as never, HM / 2)
      }
      if (laser) {
        const { strokes, violations } = beamOf(
          e.unwrap().lines.map(spoilt?.laserLine ?? ((x) => x)),
        )
        if (violations.length > 0) {
          off++
          details += ` laser ${violations.join(' | ')};`
        }
        let map = burnt.get(dirOf)
        if (map === undefined) {
          map = new Heightmap(block.length.canonical, block.width.canonical, HM)
          burnt.set(dirOf, map)
        }
        for (const { from, to } of strokes) {
          const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.05)
          for (let k = 0; k <= steps; k++) {
            // the beam stands beside the spindle (`laserHead`: 45 mm left, 2 mm behind)
            const u = from[0] + ((to[0] - from[0]) * k) / steps + zero[0] - 45
            const v = from[1] + ((to[1] - from[1]) * k) / steps + zero[1] + 2
            const [i, j] = [Math.floor(u / HM), Math.floor(v / HM)]
            if (i < 0 || j < 0 || i >= map.nx || j >= map.ny) details += ' drawn off the stock;'
            else map.z[j * map.nx + i] = DRAWN
          }
        }
      }
    }
    for (const [dir, want] of Object.entries(p.want)) {
      const hm = fields.get(dir)
      if (hm === undefined) {
        details += ` no setup ${dir};`
        off++
        continue
      }
      if (laser) {
        drawing = true
        const also = scene.drawn
        const lines = drawnDifferences(
          burnt.get(dir),
          (u, v) => {
            const z = want(u, v)
            return also !== undefined && also(u, v) <= LINE ? DRAWN : z
          },
          hm,
        )
        drawing = false
        if (lines.extra + lines.missing > 0) {
          off++
          details += ` ${dir} drawn: extra ${lines.extra} missing ${lines.missing};`
        }
      }
      const d = differences(hm, want, p.bottom, f.tabTop, f.skin)
      if (f.tabTop !== undefined) details += ` tabs ${d.tabs.join('/')};`
      if (d.deeper + d.higher > 0) {
        off++
        details += ` ${dir} deeper ${d.deeper} higher ${d.higher} worst ${d.worst};`
      }
    }
  }
  return { state: off > 0 ? 'off' : 'correct', findings, programs, details }
}

function zeroOf(s: PlanSetup, planId: string, setupId: string): [number, number] {
  const plan = s.plan(planId)
  const setup = plan.setups.find((x) => x.id === setupId)!
  const z = setup.zero
  if (z === undefined) return [0, 0]
  if ('at' in z) return [z.at[0], z.at[1]]
  if ('part' in z) throw new Error(`part zero ${JSON.stringify(z)}`)
  const source = setup.alignment?.find((p) => p.id === z.point)?.source
  if (source === undefined || !('aid' in source)) throw new Error('zero on an unknown point')
  const aid = plan.setups.flatMap((x) => x.operations).find((o) => o.id === source.aid)?.aid
  if (aid?.kind !== 'witnessMark' || !('at' in aid)) throw new Error('zero on no spot mark')
  return [aid.at[0], aid.at[1]]
}

/** Cells the laser drew where no line is, and cells of a line it did not draw. */
function drawnDifferences(burnt: Heightmap | undefined, want: Want, size: Heightmap) {
  const { nx, ny } = size
  const wanted = new Set<number>()
  const unseen = new Set<number>()
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [u, v] = size.center(i, j)
      const z = want(u, v)
      if (z === undefined) unseen.add(j * nx + i)
      else if (z <= DRAWN) wanted.add(j * nx + i)
    }
  const got = new Set<number>()
  burnt?.z.forEach((z, k) => z <= DRAWN && got.add(k))
  const near = (set: ReadonlySet<number>, k: number) => {
    for (const dj of [-1, 0, 1])
      for (const di of [-1, 0, 1]) if (set.has(k + dj * nx + di)) return true
    return false
  }
  return {
    extra: [...got].filter((k) => !unseen.has(k) && !near(wanted, k)).length,
    missing: [...wanted].filter((k) => !near(got, k)).length,
  }
}

const nearTab = (want: Want, u: number, v: number, top: number) => {
  for (let r = 0.2; r <= 3.1; r += 0.2)
    for (let a = 0; a < 32; a++) {
      const z = want(u + r * Math.cos((a * Math.PI) / 16), v + r * Math.sin((a * Math.PI) / 16))
      if (z !== undefined && Math.abs(z - top) < 0.01) return true
    }
  return false
}

export function differences(
  hm: Heightmap,
  want: Want,
  bottom: (u: number, v: number) => number = () => -T,
  tabTop?: number,
  skin?: Feature['skin'],
) {
  // a finish is as thin as the tolerance of a cut
  const DEPTH = skin === undefined ? DEPTH_OF_CUT : skin.depth * 0.4
  let finish = 0
  let deeper = 0
  let higher = 0
  let worst = ''
  let wantTabs = 0
  let gotTabs = 0
  let most = 0
  for (let j = 1; j < hm.ny - 1; j++)
    for (let i = 1; i < hm.nx - 1; i++) {
      const [u, v] = hm.center(i, j)
      let lo = Infinity
      let hi = -Infinity
      for (const du of [-SIDE, 0, SIDE])
        for (const dv of [-SIDE, 0, SIDE]) {
          const w = want(u + du, v + dv)
          if (w === undefined) lo = hi = NaN
          else {
            lo = Math.min(lo, w)
            hi = Math.max(hi, w)
          }
        }
      if (Number.isNaN(lo)) continue
      const got = hm.z[j * hm.nx + i]!
      if (tabTop !== undefined && hi < tabTop + DEPTH) {
        // a tab may stand anywhere in the slot (a mirrored or split outline spaces its own)
        const near = (z: number) => Math.abs(got - z) < DEPTH
        if (Math.abs(lo - tabTop) < DEPTH) wantTabs++
        if (near(tabTop)) gotTabs++
        if (near(tabTop) || got < bottom(u, v) + DEPTH) continue
      }
      if (tabTop !== undefined && lo < tabTop + DEPTH) lo = -Infinity
      if (skin !== undefined && hi < 0) finish++
      const under = lo - DEPTH - got
      let over = got - Math.max(hi, bottom(u, v)) - DEPTH
      // the slot's round tool leaves a tab's ends hollow: up to its radius more of the same height
      if (
        over > 0 &&
        tabTop !== undefined &&
        Math.abs(got - tabTop) < DEPTH &&
        nearTab(want, u, v, tabTop)
      )
        over = 0
      if (under > 0) deeper++
      if (over > 0) higher++
      if (Math.max(under, over) > most) {
        most = Math.max(under, over)
        worst = `${under > 0 ? 'deeper' : 'higher'} ${most.toFixed(3)} at ${u.toFixed(1)},${v.toFixed(1)} got ${got.toFixed(3)} want ${lo.toFixed(3)}…${hi.toFixed(3)}`
      }
    }
  if (higher < finish * BARE) higher = 0
  return {
    deeper: deeper * HM * HM,
    higher: higher * HM * HM,
    worst,
    tabs: [gotTabs, wantTabs] as const,
  }
}
