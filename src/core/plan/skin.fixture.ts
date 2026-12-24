/**
 * The oracle of the onion skin tests: a sheet of parts planned through the commands, its toolpaths
 * made behind the worker's zod schemas (as in the app), its program exported; then the program's
 * text alone is read and its tool swept through a height field of the sheet. It knows nothing of
 * the plan's passes or of the app's own rules.
 * Spec: docs/modes/onion-skin.md#testing
 */
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { frameMap } from '../geometry/through-depth'
import { exportPlan, type PlanExport, type PlanExportOptions } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import type { UnitSystem } from '../project/document'
import { planSetup, type PlanSetup } from './plan.fixture'

/** The sheet (mm). */
export const SHEET = { length: 200, width: 120, thickness: 6 } as const

export const rect = (center: readonly [number, number], length: number, width: number) => ({
  kind: 'rectangle',
  center: center.map((v) => `${v} mm`),
  length: `${length} mm`,
  width: `${width} mm`,
  cornerRadius: '0 mm',
})

export interface SkinSheet extends PlanSetup {
  planId: string
  /** A profile of the part; its design operation id. */
  outline(
    center: readonly [number, number],
    length: number,
    width: number,
    extra?: object,
  ): Promise<string>
  /** Creates the plan (once the design is done). */
  planIt(args?: object): Promise<string>
  findings(code?: string): PlanWarning[]
  program(opts?: PlanExportOptions): Promise<PlanExport>
  services: object
}

export async function skinSheet(
  opts: { units?: UnitSystem; stock?: object; services?: object } = {},
): Promise<SkinSheet> {
  const region2d = nodeRegion2d()
  const services = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    ...opts.services,
  }
  const s = await planSetup({
    part: false,
    services,
    ...(opts.units === undefined ? {} : { units: opts.units }),
    stock: {
      name: 'Sheet',
      shape: 'block',
      length: `${SHEET.length} mm`,
      width: `${SHEET.width} mm`,
      thickness: `${SHEET.thickness} mm`,
      material: { name: '6061-T6', class: 'aluminum' },
      ...opts.stock,
    },
  })
  const out: SkinSheet = {
    ...s,
    services,
    planId: '',
    outline: async (center, length, width, extra = {}) =>
      (
        (await s.run('design.profile.add', {
          partId: s.partId,
          shape: rect(center, length, width),
          slotWidth: '6 mm',
          skin: { thickness: '0.3 mm' },
          ...extra,
        })) as { operationId: string }
      ).operationId,
    planIt: async (args = {}) => {
      await s.run('project.apply', {})
      out.planId = await s.create({ machineLibraryItemId: s.machineId, ...args })
      return out.planId
    },
    findings: (code) =>
      (
        s.query('plan.warning.list', { planId: out.planId }) as { warnings: PlanWarning[] }
      ).warnings.filter((w) => code === undefined || w.code === code),
    program: async (o = {}) =>
      expectOk(await exportPlan(s.d.doc, out.planId, services as never, o)),
  }
  return out
}

// ── The program's text ───────────────────────────────────────────────────────────────────

export interface Motion {
  /** 0-based line. */
  readonly line: number
  readonly rapid: boolean
  /** Points along the move at most 0.25 mm apart, its start included. */
  readonly points: readonly (readonly [number, number, number])[]
}

/** Every motion of a program in mm, in order (G53 positions and the moves to them left out). */
export function motions(lines: readonly string[]): Motion[] {
  const out: Motion[] = []
  const at: (number | undefined)[] = [undefined, undefined, undefined]
  let scale = 1
  let code = 0
  lines.forEach((text, line) => {
    const words = [...text.replace(/\(.*?\)|;.*/g, '').matchAll(/([A-Z])(-?[\d.]+)/g)].map(
      (m) => [m[1]!, Number(m[2])] as const,
    )
    for (const [l, v] of words) {
      if (l === 'G' && v === 20) scale = 25.4
      if (l === 'G' && v === 21) scale = 1
      if (l === 'G' && v <= 3) code = v
    }
    if (words.some(([l, v]) => l === 'G' && v === 53)) {
      at.fill(undefined)
      return
    }
    const word = (k: string) => words.find(([l]) => l === k)?.[1]
    const axes = ['X', 'Y', 'Z'].map(word)
    if (axes.every((v) => v === undefined) && word('I') === undefined) return
    const from = [...at]
    axes.forEach((v, k) => {
      if (v !== undefined) at[k] = v * scale
    })
    if (from.some((v) => v === undefined)) return
    const [x0, y0, z0] = from as [number, number, number]
    const [x1, y1, z1] = at as [number, number, number]
    const points: [number, number, number][] = []
    if (code >= 2) {
      const [cx, cy] = [x0 + (word('I') ?? 0) * scale, y0 + (word('J') ?? 0) * scale]
      const r = Math.hypot(x0 - cx, y0 - cy)
      const a0 = Math.atan2(y0 - cy, x0 - cx)
      let sweep = Math.atan2(y1 - cy, x1 - cx) - a0
      if (code === 2) while (sweep >= -1e-6) sweep -= 2 * Math.PI
      else while (sweep <= 1e-6) sweep += 2 * Math.PI
      const n = Math.max(1, Math.ceil((Math.abs(sweep) * r) / 0.25))
      for (let i = 0; i <= n; i++) {
        const a = a0 + (sweep * i) / n
        points.push([cx + r * Math.cos(a), cy + r * Math.sin(a), z0 + ((z1 - z0) * i) / n])
      }
    } else {
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 0.25))
      for (let i = 0; i <= n; i++)
        points.push([x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, z0 + ((z1 - z0) * i) / n])
    }
    out.push({ line, rapid: code === 0, points })
  })
  return out
}

/** The sheet as columns `cell` mm wide, each cut down to a height (Z0 on its top). */
export class Field {
  readonly nx: number
  readonly ny: number
  readonly z: Float64Array
  constructor(
    readonly cell = 0.5,
    readonly size: { length: number; width: number; thickness: number } = SHEET,
  ) {
    this.nx = Math.round(size.length / cell)
    this.ny = Math.round(size.width / cell)
    this.z = new Float64Array(this.nx * this.ny)
  }
  at(x: number, y: number): number {
    return this.z[Math.floor(y / this.cell) * this.nx + Math.floor(x / this.cell)]!
  }
  /** The columns whose centre lies under a flat tool of `radius` at (x, y). */
  under(x: number, y: number, radius: number, visit: (k: number) => void): void {
    // (every point of every program comes through here: no hypot, no column outside the sheet)
    const c = this.cell
    const [i0, i1] = [
      Math.max(0, Math.floor((x - radius) / c)),
      Math.min(this.nx - 1, (x + radius) / c),
    ]
    const j1 = Math.min(this.ny - 1, (y + radius) / c)
    for (let j = Math.max(0, Math.floor((y - radius) / c)); j <= j1; j++) {
      const dy = (j + 0.5) * c - y
      const room = radius * radius - dy * dy
      for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) * c - x
        if (dx * dx < room) visit(j * this.nx + i)
      }
    }
  }
  /** Cuts one motion; how many columns it lowered. */
  cut(m: Motion, radius: number): number {
    let n = 0
    for (const [x, y, z] of m.points)
      this.under(x, y, radius, (k) => {
        if (z < this.z[k]! - 1e-6) {
          this.z[k] = z
          n++
        }
      })
    return n
  }
  /** The pieces of the sheet left: each column's piece number (−1: cut through). */
  pieces(): { of: Int32Array; sizes: number[] } {
    const of = new Int32Array(this.z.length).fill(-1)
    const sizes: number[] = []
    const gone = (k: number) => this.z[k]! <= -this.size.thickness + 1e-6
    for (let s = 0; s < of.length; s++) {
      if (of[s]! >= 0 || gone(s)) continue
      const id = sizes.length
      let n = 0
      const stack = [s]
      of[s] = id
      while (stack.length > 0) {
        const k = stack.pop()!
        n++
        const i = k % this.nx
        for (const [q, ok] of [
          [k - 1, i > 0],
          [k + 1, i < this.nx - 1],
          [k - this.nx, k >= this.nx],
          [k + this.nx, k + this.nx < of.length],
        ] as const)
          if (ok && of[q]! < 0 && !gone(q)) {
            of[q] = id
            stack.push(q)
          }
      }
      sizes.push(n)
    }
    return { of, sizes }
  }
}

/** The 0-based line of the skin pass's `M0`, −1 without one. */
export const skinPauseLine = (lines: readonly string[]): number =>
  lines.findIndex((l) => l.startsWith('M0') && l.includes('Skin pass'))

/**
 * Sweeps the program over a field of the sheet and says what its skins did: the deepest point
 * before and after the pause (or the first line the skin pass is at, `from`), the pieces before
 * and after, and where the tool came near a part that was already loose (none, when all is well).
 * The tools' radii are read from the change markers.
 */
export function sweepProgram(
  lines: readonly string[],
  from: number,
  skinTop: number,
  field = new Field(),
): {
  lowBefore: number
  lowAfter: number
  before: number[]
  after: number[]
  overLoose: string[]
  field: Field
} {
  const inch = lines.some((l) => /^G90 .*G20/.test(l))
  const radiusAt = (line: number): number => {
    for (let i = line; i >= 0; i--) {
      const m = /^\(DFYOM TOOL CHANGE \d+: .*?, ([\d.]+) (?:mm|in) /.exec(lines[i]!)
      if (m !== null) return (Number(m[1]) * (inch ? 25.4 : 1)) / 2
    }
    throw new Error('no tool')
  }
  const all = motions(lines)
  const [first, last] = [all.filter((m) => m.line < from), all.filter((m) => m.line >= from)]
  const low = (ms: readonly Motion[]) =>
    ms.reduce((a, m) => m.points.reduce((b, p) => Math.min(b, p[2]), a), Infinity)
  for (const m of first) field.cut(m, radiusAt(m.line))
  const before = field.pieces().sizes
  let loose = new Uint8Array(field.z.length)
  let pieces = before.length
  const overLoose: string[] = []
  for (const m of last) {
    const r = radiusAt(m.line)
    for (const [x, y, z] of m.points)
      if (z < 1)
        field.under(x, y, r, (k) => {
          if (loose[k] === 1) overLoose.push(`line ${m.line} at ${x}, ${y}, ${z}`)
        })
    if (field.cut(m, r) === 0) continue
    const now = field.pieces()
    if (now.sizes.length <= pieces) continue
    pieces = now.sizes.length
    // all but the largest piece, the sheet's frame, are loose: a part's own body (the last cusps
    // of its skin, under the tool as the lap closes, go)
    const frame = now.sizes.indexOf(Math.max(...now.sizes))
    loose = new Uint8Array(field.z.length)
    now.of.forEach((p, k) => {
      if (p >= 0 && p !== frame && field.z[k]! > skinTop + 1e-6) loose[k] = 1
    })
  }
  return {
    lowBefore: low(first),
    lowAfter: low(last),
    before,
    after: field.pieces().sizes,
    overLoose,
    field,
  }
}

// ── Two setups ──────────────────────────────────────────────────────────────────────────

const toBottom = frameMap('+z', '-z', SHEET)

const radiusAt = (lines: readonly string[], line: number): number => {
  for (let i = line; i >= 0; i--) {
    const m = /^\(DFYOM TOOL CHANGE \d+: .*?, ([\d.]+) mm /.exec(lines[i]!)
    if (m !== null) return Number(m[1]) / 2
  }
  throw new Error('no tool')
}

/** Material between the two faces at (x, y) (mm, ≤ 0: cut through), and the bottom's height. */
export interface Sheet {
  left(x: number, y: number): number
  bottom(x: number, y: number): number
  top(x: number, y: number): number
  /** Pieces the stock is in. */
  pieces: number
}

/** Both programs cut: the top one up to its skin pass, or all of it (`whole`); `only`: one of them. */
export async function cut(s: SkinSheet, whole = false, only?: 'Top' | 'Bottom'): Promise<Sheet> {
  const face = { Top: new Field(), Bottom: new Field() }
  for (const x of s.plan(s.planId).setups) {
    if (only !== undefined && x.name !== only) continue
    const e = await s.program({ setupId: x.id })
    const pause = skinPauseLine(e.lines)
    const until = x.name === 'Top' && !whole && pause > 0 ? pause : Infinity
    for (const m of motions(e.lines))
      if (m.line < until) face[x.name as 'Top' | 'Bottom'].cut(m, radiusAt(e.lines, m.line))
  }
  const top = (x: number, y: number) => face.Top.at(x, y)
  const bottom = (x: number, y: number) => {
    const [u, v] = toBottom.at([x, y])
    return -SHEET.thickness - face.Bottom.at(u, v)
  }
  const left = (x: number, y: number) => top(x, y) - bottom(x, y)
  const both = new Field()
  for (let j = 0; j < both.ny; j++)
    for (let i = 0; i < both.nx; i++)
      if (left((i + 0.5) * both.cell, (j + 0.5) * both.cell) <= 1e-6)
        both.z[j * both.nx + i] = -SHEET.thickness
  return { left, bottom, top, pieces: both.pieces().sizes.filter((n) => n > 20).length }
}
