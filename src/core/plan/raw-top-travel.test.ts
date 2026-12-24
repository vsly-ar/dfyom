// Travel over the uneven raw top of a real plan (hardening DF1331): the exported program replayed
// on a stock whose uncut top stands the flatness higher; Plan's finding and the export's refusal
// where the setup's heights leave no room; nothing changes on a flat stock or a faced one.
// Spec: docs/modes/safe-links.md#an-uneven-raw-top-df1331
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { StockFlatness } from '../library/stock.dto'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { Vec3 } from '../toolpath/model'
import { endMill } from '../toolpath/testing/fixtures'
import { Heightmap } from '../toolpath/testing/oracles'
import type { PlanWarning } from './checks'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const TOOL = endMill(4)

interface Shape {
  readonly flatness?: StockFlatness
  /** `bands`: a deep faced floor at both ends, the raw top between them; `whole`: all faced. */
  readonly faced: 'bands' | 'whole'
  readonly retract?: string
  readonly clearance?: string
}

/** 100 × 60 × 20: the facing, and a pocket at both ends, all with one Ø4 end mill. */
async function planned({ flatness, faced, retract = '1 mm', clearance = '10 mm' }: Shape) {
  const services = {
    region2d,
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    toolpaths: createToolpathCache(),
  }
  const s = await planSetup({ part: false, services })
  const partId = s.partId
  if (flatness !== undefined) await s.run('design.part.update', { partId, stock: { flatness } })
  if (faced === 'whole') await s.run('design.facing.add', { partId, depth: '1' })
  else
    for (const edge of ['left', 'right'])
      await s.run('design.facing.add', {
        partId,
        depth: '3',
        region: { band: { edge, width: '35' } },
      })
  for (const [x, on] of [
    ['20 mm', 'facing1.floor'],
    ['80 mm', faced === 'whole' ? 'facing1.floor' : 'facing2.floor'],
  ])
    await s.run('design.pocket.add', {
      partId,
      on,
      shape: {
        kind: 'rectangle',
        center: [x, '30 mm'],
        length: '20 mm',
        width: '20 mm',
        cornerRadius: '3 mm',
      },
      depth: '3 mm',
    })
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const setup = s.plan(planId).setups[0]!
  for (const o of setup.operations)
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: o.id,
      toolLibraryItemId: s.tools.flat4,
    })
  await s.run('plan.setup.update', {
    planId,
    setupId: setup.id,
    retractHeight: retract,
    clearanceHeight: clearance,
    clampHeight: '0 mm',
  })
  const exported = () => exportPlan(s.d.doc, planId, services)
  const findings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  const generate = async () => {
    const { jobId } = (await s.run('plan.toolpath.generate', { planId })) as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  }
  return { s, planId, setupId: setup.id, exported, findings, generate }
}

/** The program of a flat stock, made once per retract height: several cases compare with it. */
const flatPrograms = new Map<string, Promise<string>>()
function flatBands(retract = '1 mm'): Promise<string> {
  const made =
    flatPrograms.get(retract) ??
    planned({ faced: 'bands', retract }).then(async (p) => expectOk(await p.exported()).text)
  flatPrograms.set(retract, made)
  return made
}

interface Step {
  readonly rapid: boolean
  readonly from: Vec3
  readonly to: Vec3
  /** Along the way, both ends included. */
  readonly through: readonly Vec3[]
}

/** The moves of a program's text from its first known position (mm, G90, arcs by I and J). */
function* steps(text: string): Generator<Step> {
  let mode = 0
  let at: [number?, number?, number?] = []
  for (const raw of text.split('\n')) {
    const l = raw.replace(/\([^)]*\)|;.*/g, '')
    if (/G53|G28|G4(?!\d)/.test(l)) continue
    const g = /G0?([0-3])(?!\d)/.exec(l)
    if (g !== null) mode = Number(g[1])
    const word = (w: string) => {
      const m = new RegExp(`${w}(-?[\\d.]+)`).exec(l)
      return m === null ? undefined : Number(m[1])
    }
    const to = [word('X') ?? at[0], word('Y') ?? at[1], word('Z') ?? at[2]] as typeof at
    if (['X', 'Y', 'Z'].every((w) => word(w) === undefined)) continue
    const from = at
    at = to
    if ([...from, ...to].some((v) => v === undefined) || from.length < 3) continue
    const [a, b] = [from as unknown as Vec3, to as unknown as Vec3]
    const through: Vec3[] = []
    if (mode < 2) {
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 0.4))
      for (let k = 0; k <= n; k++)
        through.push([0, 1, 2].map((i) => a[i]! + ((b[i]! - a[i]!) * k) / n) as unknown as Vec3)
    } else {
      const c = [a[0] + (word('I') ?? 0), a[1] + (word('J') ?? 0)] as const
      const r = Math.hypot(a[0] - c[0], a[1] - c[1])
      const a0 = Math.atan2(a[1] - c[1], a[0] - c[0])
      let turn = Math.atan2(b[1] - c[1], b[0] - c[0]) - a0
      if (mode === 2 && turn >= -1e-9) turn -= 2 * Math.PI
      if (mode === 3 && turn <= 1e-9) turn += 2 * Math.PI
      const n = Math.max(1, Math.ceil((Math.abs(turn) * r) / 0.4))
      for (let k = 0; k <= n; k++) {
        const t = a0 + (turn * k) / n
        through.push([
          c[0] + r * Math.cos(t),
          c[1] + r * Math.sin(t),
          a[2] + ((b[2] - a[2]) * k) / n,
        ])
      }
    }
    yield { rapid: mode === 0, from: a, to: b, through }
  }
}

/** The rapids of `text` that come too close to a stock whose uncut top stands `high`. */
function tooClose(text: string, high: number): string[] {
  const stock = new Heightmap(100, 60, 0.5)
  stock.z.fill(high)
  // read as the material check reads its field: 1 mm inside the tool's radius
  const probe = endMill(TOOL.diameter - 2)
  const out: string[] = []
  for (const m of steps(text)) {
    if (!m.rapid) {
      for (const p of m.through) stock.stamp(TOOL, p)
      continue
    }
    const straight = Math.hypot(m.to[0] - m.from[0], m.to[1] - m.from[1]) < 1e-9
    if (straight && m.to[2] >= m.from[2]) continue
    const margin = (straight ? 0.5 : 1) - 0.05
    if (m.through.some(([x, y, z]) => stock.probe(probe, [x, y, z - margin]) > 0))
      out.push(`${m.from.join(' ')} -> ${m.to.join(' ')}`)
  }
  return out
}

/** The feed moves' ends below the nominal top: what is cut. */
const cuts = (text: string): string[] =>
  [...steps(text)].flatMap((m) => (m.rapid || m.to[2] > 0 ? [] : [m.to.join(' ')]))

describe('the program of a stock with an uneven top (DF1331)', () => {
  it.each([
    ['0.5', 0.5, '2 mm'],
    ['0.5', 0.5, '1 mm'],
    ['0.5', 0.5, '0.6 mm'],
    ['0.2', 0.2, '1 mm'],
    ['uneven', 0.5, '1 mm'],
  ] as const)(
    'flatness %s: clear of a top %s mm higher, retract %s',
    async (flatness, high, r) => {
      const flat = await flatBands(r)
      const p = await planned({ flatness, faced: 'bands', retract: r })
      const { text } = expectOk(await p.exported())
      // the replay sees the fault that the flat program has where travel is low over the raw rest
      if (r !== '2 mm') expect(tooClose(flat, high)).not.toEqual([])
      expect(tooClose(flat, 0)).toEqual([])
      expect(tooClose(text, high)).toEqual([])
      expect(cuts(text)).toEqual(cuts(flat))
      // no height of the user's was changed, and Plan has no error
      expect(p.s.plan(p.planId).setups[0]!.retractHeight).toMatchObject({ source: r })
      await p.generate()
      expect(p.findings().filter((w) => w.severity === 'error')).toEqual([])
    },
    60_000,
  )

  it('a flat stock and a wholly faced one: the same program', async () => {
    const text = async (shape: Shape) => expectOk(await (await planned(shape)).exported()).text
    const bands = await flatBands()
    for (const flatness of ['0.05', '0.1'] as const)
      expect(await text({ faced: 'bands', flatness })).toBe(bands)
    expect(await text({ faced: 'whole', flatness: '0.5' })).toBe(await text({ faced: 'whole' }))
  }, 60_000)

  it('no room under the clearance height: an error in Plan, refused by the export', async () => {
    const p = await planned({ flatness: '0.5', faced: 'bands', clearance: '1.2 mm' })
    await p.generate()
    const travel = () => p.findings().filter((w) => w.code === 'plan.travel')
    expect(travel()).not.toEqual([])
    for (const w of travel())
      expect(w).toMatchObject({
        severity: 'error',
        rule: 'travelOverRawTop',
        params: { flatness: 0.5, material: 0.5 },
      })
    expect(travel()[0]!.message).toContain('the raw top may stand 0.5 mm higher')
    const e = (await p.exported()).unwrapErr()
    expect(e.code).toBe('plan.travel.collision')
    expect(e.issues.map((i) => i.rule)).toEqual(travel().map(() => 'travelOverRawTop'))
    // another flatness after Generate: the toolpaths stay current, the answers do not
    const flatness = async (f: string) => {
      await p.s.run('design.part.update', { partId: p.s.partId, stock: { flatness: f } })
      await p.s.run('project.apply', {})
    }
    await flatness('0.1')
    expect(travel()).toEqual([])
    expect((await p.exported()).isOk()).toBe(true)
    await flatness('0.2')
    expect(travel()).toEqual([])
    await p.s.run('history.undo', {})
    await p.s.run('history.undo', {})
    expect(travel()).toEqual([])
    await flatness('uneven')
    expect(travel()[0]).toMatchObject({ params: { over: 1 } })
  }, 60_000)
})
