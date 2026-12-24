// DF1360: a brushed surface finish from Design to the exported program: only the program's text is
// read, and the brush swept as the disc of its bent bristles. Doc: docs/modes/surface-finish.md#brushed
import { describe, expect, it } from 'vitest'
import { expectErrCode } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { motions, rect, SHEET, skinSheet, type Motion, type SkinSheet } from './skin.fixture'

const R = 6
const L = 20
/** Default press: 10 % of the bristles. */
const PRESS = 2
const reach = (press: number) => Math.sqrt((5 / 3) * press * L)

async function sheet(brush: object = {}, opts: object = {}): Promise<SkinSheet> {
  const s = await skinSheet(opts)
  await s.run('library.tool.add', {
    values: {
      name: 'Brush 12',
      type: 'brush',
      diameter: '12 mm',
      shankDiameter: '6 mm',
      fluteLength: `${L} mm`,
      overallLength: '60 mm',
      maxSpeed: '4000 rpm',
      wire: 'stainless',
      wireDiameter: '0.1 mm',
      ...brush,
    },
  })
  return s
}
const add = (s: SkinSheet, kind: string, args: object) =>
  s.run(`design.${kind}.add`, { partId: s.partId, ...args })
const brushed = (s: SkinSheet, args: object = {}) =>
  add(s, 'surfaceFinish', { finish: { kind: 'brushed' }, ...args })
const passes = (s: SkinSheet) => s.plan(s.planId).setups.flatMap((v) => v.passes)
const pass = (s: SkinSheet) => passes(s).find((p) => p.type === 'brush')!
const edit = (s: SkinSheet, p: object) =>
  s.run('plan.operation.update', {
    planId: s.planId,
    planOperationId: pass(s).targets[0]!.op,
    passes: [p],
  })
const rules = (s: SkinSheet, severity?: string) =>
  s
    .findings()
    .filter((w) => severity === undefined || w.severity === severity)
    .map((w) => w.rule ?? w.code)

const start = (m: Motion) => m.points[0]!
const end = (m: Motion) => m.points.at(-1)!
/** The brush's stretch: the motions after the last tool change's `M5` when it is the last tool. */
const below = (ms: readonly Motion[], z = 0) => ms.filter((m) => end(m)[2] < z - 1e-6)
/** Its strokes: feed moves pressed onto the sheet, sideways. */
const strokes = (ms: readonly Motion[], z = 0) =>
  below(ms, z).filter(
    (m) =>
      !m.rapid &&
      Math.abs(end(m)[2] - start(m)[2]) < 1e-9 &&
      m.points.some((p) => p[0] >= 0 && p[0] <= SHEET.length && p[1] >= 0 && p[1] <= SHEET.width),
  )
/** How far a point is from the sheet's rectangle, from above. */
const off = (p: readonly number[]) =>
  Math.hypot(Math.max(-p[0]!, 0, p[0]! - SHEET.length), Math.max(-p[1]!, 0, p[1]! - SHEET.width))

describe('a brushed finish in the plan', () => {
  it('drags the brush one way over the whole face, down and up beside the part', async () => {
    const s = await sheet()
    await brushed(s)
    await s.planIt()
    expect(rules(s, 'error')).toEqual([])
    expect(rules(s, 'warning')).toEqual([])
    const { lines } = await s.program()
    const ms = motions(lines)
    const cut = strokes(ms)
    expect(cut.length).toBeGreaterThan(10)
    // all +X, at the press, 2000 mm/min
    for (const m of cut) {
      expect(end(m)[0]).toBeGreaterThan(start(m)[0])
      expect(end(m)[1]).toBeCloseTo(start(m)[1], 6)
      expect(end(m)[2]).toBeCloseTo(-PRESS, 6)
    }
    expect(lines.some((l) => /F2000\b/.test(l))).toBe(true)
    // the first and last row on the edges, no row further apart than half the brush
    const ys = [...new Set(cut.map((m) => +end(m)[1].toFixed(2)))].sort((a, b) => a - b)
    expect(ys[0]).toBeCloseTo(0, 1)
    expect(ys.at(-1)).toBeCloseTo(SHEET.width, 1)
    expect(Math.max(...ys.slice(1).map((y, i) => y - ys[i]!))).toBeLessThanOrEqual(R + 0.02)
    // below the face the brush only moves sideways, but clear beside the sheet
    for (const m of ms)
      if (Math.min(start(m)[2], end(m)[2]) < -1e-6 && Math.abs(start(m)[2] - end(m)[2]) > 1e-6)
        expect(Math.min(...m.points.map(off))).toBeGreaterThan(R)
    // up again only once the trailing tips have left the edge
    for (const m of ms)
      if (start(m)[2] < -1e-6 && end(m)[2] > 0)
        expect(off(start(m))).toBeGreaterThan(R + reach(PRESS))
  })

  it('never starts the spindle for the brush, also after a cut with it on', async () => {
    const s = await sheet()
    await add(s, 'facing', { depth: '0.5 mm' })
    await brushed(s, { on: 'facing1.floor' })
    await s.planIt()
    expect(rules(s, 'error')).toEqual([])
    const { lines } = await s.program()
    const starts = lines.flatMap((l, i) => (/^M3\b/.test(l) ? [i] : []))
    expect(starts.length).toBeGreaterThan(0)
    const first = strokes(
      motions(lines).filter((m) => m.line > starts.at(-1)!),
      -1,
    )[0]!.line
    expect(starts.every((i) => i < first)).toBe(true)
    expect(lines.slice(starts.at(-1), first)).toContain('M5')
    // its Z0 is on the cut face, which it presses on by the default
    expect(lines.some((l) => /install T2 Brush 12.*zero Z on Facing 1 floor/.test(l))).toBe(true)
    expect(end(strokes(motions(lines), -1)[0]!)[2]).toBeCloseTo(-PRESS, 6)
  })

  it('off is no speed under the spindle’s range: nothing offers to turn the brush', async () => {
    const s = await sheet()
    await brushed(s)
    const { itemId, id } = (await s.run('library.machine.add', {
      values: {
        name: 'Slowest 6000',
        controller: 'grbl',
        travel: { x: '400', y: '300', z: '80' },
        maxFeedRate: { x: '3000', y: '3000', z: '1000' },
        spindle: { control: 'gcode', minSpeed: '6000', maxSpeed: '24000' },
        programUnits: 'mm',
        toolChanger: 'none',
      },
    })) as { itemId?: string; id?: string }
    await s.planIt({ machineLibraryItemId: itemId ?? id })
    expect(rules(s)).not.toContain('spindleRange')
    expect(rules(s, 'error')).toEqual([])
    const { lines } = await s.program()
    expect(lines.some((l) => /M3\b|M4\b/.test(l))).toBe(false)
  })

  it('comes after the cuts and the perlage, before the cut that frees the part', async () => {
    const s = await sheet()
    await brushed(s)
    await add(s, 'surfaceFinish', { shape: rect([100, 60], 40, 30) })
    await s.outline([100, 60], 150, 90, { skin: null })
    await add(s, 'pocket', { shape: rect([60, 60], 30, 30), depth: '2 mm' })
    await s.planIt()
    const types = passes(s).map((p) => p.type)
    const at = types.indexOf('brush')
    expect(types.indexOf('perlee')).toBeLessThan(at)
    const stored = s.plan(s.planId).setups.flatMap((v) => v.operations)
    const order = passes(s)
      .flatMap((p) => p.targets.map((t) => t.op))
      .map((id) => stored.find((o) => o.id === id)!.designOperationIds[0])
      .filter((id, i, all) => all.indexOf(id) === i)
    expect(order).toEqual(['pocket1', 'finish2', 'finish1', 'profile1'])
  })

  it('keeps clear of a clamp by its radius and its bent bristles', async () => {
    const s = await sheet()
    await brushed(s)
    await s.planIt()
    const clamp = { edge: 'uMin', at: '60', grip: '20', width: '20', reach: '18', top: '12' }
    await s.run('plan.workholding.set', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[0]!.id,
      items: [{ kind: 'toeClamp', ...clamp }],
      margin: '2',
    })
    const ms = motions((await s.program()).lines)
    const gaps = below(ms, 12).flatMap((m) =>
      m.points.map((p) =>
        Math.hypot(Math.max(p[0] - 20, 0, -18 - p[0]), Math.max(Math.abs(p[1] - 60) - 10, 0)),
      ),
    )
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(R + reach(PRESS) - 0.02)
    expect(rules(s, 'error')).toEqual([])
  })

  it('on a pocket floor stays off the walls and eases onto the floor along the row', async () => {
    const s = await sheet()
    await add(s, 'pocket', {
      shape: { ...rect([100, 60], 120, 80), cornerRadius: '5 mm' },
      depth: '2 mm',
    })
    await brushed(s, { on: 'pocket1.floor' })
    await s.planIt()
    expect(rules(s, 'error')).toEqual([])
    const { lines } = await s.program()
    const from = lines.lastIndexOf('M5', lines.length - 6)
    const ms = below(motions(lines), -2).filter((m) => m.line > from)
    expect(ms.length).toBeGreaterThan(5)
    const clear = R + reach(PRESS)
    for (const m of ms) {
      for (const p of m.points) {
        expect(p[0]).toBeGreaterThanOrEqual(40 + clear - 0.02)
        expect(p[0]).toBeLessThanOrEqual(160 - clear + 0.02)
        expect(p[1]).toBeGreaterThanOrEqual(20 + clear - 0.02)
        expect(p[1]).toBeLessThanOrEqual(100 - clear + 0.02)
      }
      // down to the press only while moving along
      const down = start(m)[2] - end(m)[2]
      const along = Math.hypot(end(m)[0] - start(m)[0], end(m)[1] - start(m)[1])
      if (down > 1e-6) expect(down / along).toBeLessThanOrEqual(0.5 + 1e-6)
    }
  })

  it('takes a press, a spacing, zigzag and a grain angle', async () => {
    const s = await sheet()
    await brushed(s, { finish: { kind: 'brushed', angle: '90°' } })
    await s.planIt()
    await edit(s, { params: { press: '3 mm', spacing: '4 mm', pattern: 'zigzag' } })
    const cut = strokes(motions((await s.program()).lines))
    for (const m of cut) {
      expect(end(m)[0]).toBeCloseTo(start(m)[0], 6)
      expect(end(m)[2]).toBeCloseTo(-3, 6)
    }
    const signs = new Set(cut.map((m) => Math.sign(end(m)[1] - start(m)[1])))
    expect(signs.size).toBe(2)
    const xs = [...new Set(cut.map((m) => +end(m)[0].toFixed(2)))].sort((a, b) => a - b)
    expect(Math.max(...xs.slice(1).map((x, i) => x - xs[i]!))).toBeLessThanOrEqual(4.02)
  })

  it('a test strip is a few short rows, each pressed harder', async () => {
    const s = await sheet()
    await brushed(s)
    await s.planIt()
    await edit(s, { params: { testStrip: 'on' } })
    expect(rules(s)).toContain('brushStrip')
    const cut = strokes(motions((await s.program()).lines))
    const depths = [...new Set(cut.map((m) => +(-end(m)[2]).toFixed(3)))]
    expect(depths).toEqual([1, 2, 3, 5])
  })

  it('refuses a press the bristles cannot take, and warns of a strong push and steel wire', async () => {
    const s = await sheet({ wire: 'carbonSteel', wireDiameter: '0.15 mm' })
    await brushed(s)
    await s.planIt()
    expect(rules(s, 'warning')).toEqual(expect.arrayContaining(['brushForce', 'brushWire']))
    await edit(s, { params: { press: '6 mm' } })
    expect(rules(s, 'error')).toContain('brushPress')
    await edit(s, { params: { press: '0.6 mm' } })
    expect(rules(s, 'error')).toEqual([])
    expect(rules(s)).toContain('brushPressLow')
  })

  it('turns only when asked, up to the max speed of the brush', async () => {
    const s = await sheet({ maxSpeed: '9000 rpm' })
    await brushed(s)
    await s.planIt()
    await edit(s, { feeds: { overrides: { spindleSpeed: '20000 rpm' } } })
    expect(rules(s, 'error')).toContain('brushSpeed')
    await edit(s, { feeds: { overrides: { spindleSpeed: '8000 rpm' } } })
    expect(rules(s, 'error')).toEqual([])
    expect((await s.program()).lines.some((l) => /M3 S8000|S8000 M3/.test(l))).toBe(true)
    await edit(s, { feeds: { overrides: { spindleSpeed: null } } })
    expect((await s.program()).lines.some((l) => /M3\b/.test(l))).toBe(false)
  })

  it('is offered only a brush, and a brush to nothing else; its pass is replaced with its kind', async () => {
    const s = await sheet()
    await add(s, 'facing', { depth: '0.5 mm' })
    const { operationId } = (await brushed(s, { on: 'facing1.floor' })) as { operationId: string }
    await s.planIt()
    const copies = s.plan(s.planId).snapshots
    const type = (id: string | undefined) => {
      const c = copies.find((x) => x.id === id)
      return c?.kind === 'tool' ? c.values.type : undefined
    }
    expect(type(pass(s).tool)).toBe('brush')
    const facing = s.plan(s.planId).setups[0]!.operations[0]!
    expect(type(facing.tool)).not.toBe('brush')
    const r = await s.d.dispatch(
      'plan.operation.update' as never,
      { planId: s.planId, planOperationId: facing.id, passes: [{ type: 'brush' }] } as never,
      uiSource(),
    )
    expect(expectErrCode(r, 'plan.pass').issues.map((i) => i.rule)).toEqual(['notForOperation'])
    await s.run('design.surfaceFinish.update', {
      partId: s.partId,
      operationId,
      finish: { kind: 'perlage' },
    })
    await s.run('project.apply', {})
    await s.run('plan.rebuild', { planId: s.planId })
    expect(passes(s).map((p) => p.type)).not.toContain('brush')
    const spots = passes(s).find((p) => p.type === 'perlee')!
    expect(type(spots.tool) ?? 'flatEndMill').not.toBe('brush')
    expect(rules(s, 'error')).toEqual([])
  })
})
