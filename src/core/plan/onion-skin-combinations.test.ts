// Onion skin with the rest of the app (docs/modes/onion-skin.md#with-other-features): several depth
// levels and finishing passes, roughing, shared passes, clones, chamfers, two-sided and tiled
// setups, workholding, inch programs, the surface map and the air pass. Each plan goes through the
// worker's zod schemas, and its program's text is swept (skin.fixture.ts).
import { describe, expect, it } from 'vitest'
import { uiSource } from '../commands/testing'
import { expectOk } from '../../shared/testing/result'
import { len, libraryInput, machineValues } from '../library/library.fixture'
import { opsOf } from './plan.fixture'
import {
  Field,
  motions,
  SHEET,
  skinPauseLine,
  skinSheet,
  sweepProgram,
  type SkinSheet,
} from './skin.fixture'

const SKIN = -SHEET.thickness + 0.3
const setupOf = (s: SkinSheet, i = 0) => s.plan(s.planId).setups[i]!
const opFor = (s: SkinSheet, d: string) =>
  s
    .plan(s.planId)
    .setups.flatMap((x) => x.operations)
    .find((o) => o.designOperationIds.includes(d))!.id
const update = (s: SkinSheet, op: string, passes: object[]) =>
  s.run('plan.operation.update', { planId: s.planId, planOperationId: op, passes })
const errors = (s: SkinSheet) => s.findings().filter((w) => w.severity === 'error')
const codes = (s: SkinSheet) => s.findings().map((w) => w.code)

/** A 90° V-bit for chamfers and tile marks. */
const addVBit = (s: SkinSheet) =>
  s.run('library.tool.add', {
    values: {
      name: 'V 90',
      type: 'chamferMill',
      diameter: '6 mm',
      angle: '90 deg',
      fluteLength: '8 mm',
      overallLength: '50 mm',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
    },
  })

/** Two parts side by side. */
async function two(extra: object = {}, opts: Parameters<typeof skinSheet>[0] = {}) {
  const s = await skinSheet(opts)
  const a = await s.outline([50, 60], 50, 40, extra)
  const b = await s.outline([130, 60], 60, 50, extra)
  return { s, a, b }
}

const clamp = (s: SkinSheet, at: string, grip: string) =>
  s.run('plan.workholding.set', {
    planId: s.planId,
    setupId: setupOf(s).id,
    items: [{ kind: 'toeClamp', edge: 'vMin', at: `${at} mm`, grip: `${grip} mm`, top: '12 mm' }],
  })
const generate = async (s: SkinSheet) => {
  const { jobId } = expectOk(
    await s.d.dispatch('plan.toolpath.generate', { planId: s.planId }, uiSource()),
  ).value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
}

const stepOf = (p: readonly (readonly [number, number, number])[]) =>
  Math.hypot(...p[0]!.map((v, k) => v - p[1]![k]!))

/** The program's skins hold until the pause and free `parts` after it. */
async function frees(s: SkinSheet, parts: number, skinTop = SKIN, field = new Field()) {
  const e = await s.program()
  const pause = skinPauseLine(e.lines)
  expect(pause).toBeGreaterThan(0)
  const r = sweepProgram(e.lines, pause, skinTop, field)
  expect(r.lowBefore).toBeGreaterThanOrEqual(skinTop - 1e-3)
  expect(r.before).toHaveLength(1)
  expect(r.overLoose).toEqual([])
  expect(r.after).toHaveLength(parts + 1)
  return { e, r }
}

describe('the profile cut to its skin', () => {
  it('levels, a finishing allowance with its walls pass and lead-ins stay above the skin', async () => {
    const { s, a, b } = await two({}, { stock: { thickness: '14 mm' } })
    await s.planIt()
    for (const d of [a, b]) {
      await update(s, opFor(s, d), [{ feeds: { overrides: { stepdown: '2 mm' } } }])
      await update(s, opFor(s, d), [
        { type: 'walls', params: { finishAllowance: '0.3 mm', leadRadius: '1.5 mm' } },
      ])
    }
    expect(errors(s)).toEqual([])
    await frees(s, 2, -13.7, new Field(0.5, { ...SHEET, thickness: 14 }))
  })

  it('a slot wider than the tool: the skin pass cuts one ring, on the part side', async () => {
    const { s, a, b } = await two({ slotWidth: '9 mm' })
    await s.planIt()
    const { e, r } = await frees(s, 2)
    // the parts are free at their size; the offcut side of the slot keeps the rest of its skin
    for (const [x, y] of [
      [50 + 25 - 0.3, 60],
      [130 - 30 + 0.3, 60],
    ] as const)
      expect(r.field.at(x, y)).toBe(0)
    expect(r.field.at(50 + 25 + 1, 60)).toBeLessThan(-6)
    expect(r.field.at(50 + 25 + 8, 60)).toBeCloseTo(SKIN, 3)
    // each skin is gone round once: no second ring beside a part already free
    for (const [op, length, width] of [
      [a, 50, 40],
      [b, 60, 50],
    ] as const) {
      const i = e.operationLines.findIndex((o) => o.planOperationId === `${opFor(s, op)}_skin`)
      const [from, to] = [
        e.operationLines[i]!.fromLine,
        e.operationLines[i + 1]?.fromLine ?? Infinity,
      ]
      const low = motions(e.lines).filter((m) => m.line >= from && m.line < to && !m.rapid)
      const cut = low.reduce((sum, m) => sum + (m.points.length - 1) * stepOf(m.points), 0)
      expect(cut).toBeLessThan(2 * (length + width + 12) + 40)
    }
  })

  it('a rough pass with a tool of its own leaves the skin too', async () => {
    const { s, a } = await two({ slotWidth: '8 mm' })
    await s.planIt()
    await update(s, opFor(s, a), [{ type: 'rough' }])
    expect(setupOf(s).passes.map((p) => p.type)).toContain('rough')
    expect(setupOf(s).passes.at(-1)!.type).toBe('skin')
    await frees(s, 2)
  })

  it('a top chamfer runs before the skin pass and above the skin', async () => {
    const { s, a } = await two()
    await addVBit(s)
    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: a, width: '1 mm' })
    await s.planIt()
    expect(setupOf(s).passes.at(-1)!.type).toBe('skin')
    expect(codes(s)).not.toContain('plan.loosePiece')
    await frees(s, 2)
  })

  it('clones of an opening carry the skin, one operation and one skin pass for all', async () => {
    const s = await skinSheet()
    const a = await s.outline([40, 40], 30, 24, { side: 'inside' })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: [a] },
      rows: [{ kind: 'offset', count: 2, du: '50 mm', dv: '0 mm' }],
    })
    await s.planIt()
    expect(setupOf(s).passes.filter((p) => p.type === 'skin')).toHaveLength(1)
    expect(s.findings('plan.skinLoose')[0]!.params).toMatchObject({ parts: 3 })
    await frees(s, 3)
  })

  it('an inch project and machine', async () => {
    const { s } = await two({ skin: { thickness: '0.012 in' } }, { units: 'inch' })
    await s.planIt()
    await frees(s, 2, -6 + 0.012 * 25.4)
  })
})

describe('the skin pass', () => {
  it('switched off, its skins stay and the program never goes through; switched on, it is back', async () => {
    const { s, a, b } = await two()
    await s.planIt()
    for (const d of [a, b]) await update(s, opFor(s, d), [{ type: 'skin', enabled: false }])
    const e = await s.program()
    expect(skinPauseLine(e.lines)).toBe(-1)
    const r = sweepProgram(e.lines, e.lines.length, SKIN)
    expect(r.lowBefore).toBeCloseTo(SKIN, 3)
    expect(r.before).toHaveLength(1)
    expect(s.findings('plan.skinByHand').map((w) => w.params['thickness'])).toEqual([0.3, 0.3])
    expect(s.findings('plan.skinLoose')).toEqual([])
    await update(s, opFor(s, a), [{ type: 'skin', enabled: true }])
    await frees(s, 2)
  })

  it('cannot be removed or moved before another pass', async () => {
    const { s, a } = await two()
    await s.planIt()
    const refused = await s.failWith(
      'plan.operation.update',
      { planId: s.planId, planOperationId: opFor(s, a), passes: [{ type: 'skin', remove: true }] },
      'plan.pass',
    )
    expect(refused.issues[0]!.rule).toBe('skinPass')
    const ids = setupOf(s).passes.map((p) => p.id)
    const moved = await s.failWith(
      'plan.setup.update',
      { planId: s.planId, setupId: setupOf(s).id, passOrder: [ids.at(-1)!, ...ids.slice(0, -1)] },
      'plan.pass',
    )
    expect(moved.issues[0]!.rule).toBe('skinLast')
    for (const order of ['byTool', 'byOperation', 'share']) {
      await s.run('plan.setup.update', {
        planId: s.planId,
        setupId: setupOf(s).id,
        passOrder: order,
      })
      expect(setupOf(s).passes.at(-1)!.type).toBe('skin')
    }
    // an operation moved to the end of the setup stays before it
    const first = opsOf(s.plan(s.planId))[0]!.id
    await s.run('plan.operation.move', { planId: s.planId, planOperationId: first, toIndex: 1 })
    expect(setupOf(s).passes.at(-1)!.type).toBe('skin')
    await frees(s, 2)
  })

  it('follows the design: a new skinned profile joins it, tabs again leave it', async () => {
    const { s, a, b } = await two()
    await s.planIt()
    const c = await s.outline([130, 60], 20, 20, { side: 'inside' })
    await s.run('project.apply', {})
    await s.run('plan.rebuild', { planId: s.planId })
    expect(setupOf(s).passes.at(-1)!.targets).toHaveLength(3)
    expect(setupOf(s).passes.at(-1)!.targets[0]!.op).toBe(opFor(s, c))
    for (const d of [a, b, c])
      await s.run('design.profile.update', {
        partId: s.partId,
        operationId: d,
        skin: null,
      })
    await s.run('project.apply', {})
    await s.run('plan.rebuild', { planId: s.planId })
    expect(setupOf(s).passes.map((p) => p.type)).not.toContain('skin')
  })

  it('with a tool of its own changes to it after the pause', async () => {
    const { s, a, b } = await two()
    await s.planIt()
    await update(s, opFor(s, a), [{ type: 'skin', tool: s.tools.flat4 }])
    const { e } = await frees(s, 2)
    const pause = skinPauseLine(e.lines)
    const change = e.lines.findIndex((l, i) => i > pause && l.startsWith('(DFYOM TOOL CHANGE'))
    expect(change).toBeGreaterThan(pause)
    expect(e.lines[change]).toContain('Flat 4')
    // null: the profile's tool again
    await update(s, opFor(s, b), [{ type: 'skin', tool: null }])
    expect(setupOf(s).passes.at(-1)!.tool).toBeUndefined()
    await frees(s, 2)
  })

  it('without the pause runs on, still last and through', async () => {
    const { s } = await two({ skin: { thickness: '0.3 mm', pause: false } })
    await s.planIt()
    const e = await s.program()
    expect(skinPauseLine(e.lines)).toBe(-1)
    const at = e.lines.findIndex((l) => /^\(.* - skin\)$/.test(l))
    const r = sweepProgram(e.lines, at, SKIN)
    expect(r.before).toHaveLength(1)
    expect(r.after).toHaveLength(3)
    expect(r.overLoose).toEqual([])
  })

  it('a start at the skin pass stops before its first cut as well', async () => {
    const { s, a, b } = await two()
    await s.planIt()
    for (const d of [a, b]) {
      const e = await s.program({ resumeFrom: `${opFor(s, d)}_skin` })
      const pause = skinPauseLine(e.lines)
      const feed = e.lines.findIndex((l) => /^G[123]\b/.test(l))
      expect(pause).toBeGreaterThan(0)
      expect(pause).toBeLessThan(feed)
    }
  })
})

describe('setups', () => {
  it('a surface under the sheet holds the parts: no loose finding', async () => {
    const { s } = await two()
    await s.planIt()
    await s.run('plan.workholding.set', {
      planId: s.planId,
      setupId: setupOf(s).id,
      items: [{ kind: 'surface' }],
    })
    expect(s.findings('plan.skinLoose')).toEqual([])
    await frees(s, 2)
  })

  it('clamps that hold no part: said once, as the pause has it; a warning without the pause', async () => {
    const { s, a, b } = await two()
    await s.planIt()
    await clamp(s, '60', '2')
    expect(codes(s)).toContain('plan.skinLoose')
    expect(codes(s)).not.toContain('plan.workholding.partLoose')
    for (const d of [a, b])
      await s.run('design.profile.update', {
        partId: s.partId,
        operationId: d,
        skin: { pause: false },
      })
    await s.run('project.apply', {})
    await s.run('plan.rebuild', { planId: s.planId })
    const loose = s.findings('plan.workholding.partLoose')
    expect(loose.map((w) => w.planOperationId)).toEqual([opFor(s, a), opFor(s, b)])
    expect(loose.every((w) => w.message.includes('· skin cuts the part free'))).toBe(true)
  })

  it('a clamp and a plate the skin pass would hit are found at its own depth', async () => {
    const { s, a } = await two()
    await s.planIt()
    // the clamp reaches over the first part's slot
    await clamp(s, '50', '40')
    await generate(s)
    // (findings are the stored operation's; the words say which cut)
    const hits = s.findings('plan.workholding.collision')
    expect(hits.every((w) => w.planOperationId === opFor(s, a))).toBe(true)
    expect(new Set(hits.map((w) => w.message.includes('· skin')))).toEqual(new Set([true, false]))
    // a plate under the sheet that must not be cut: only the skin pass goes through
    await s.run('plan.workholding.set', {
      planId: s.planId,
      setupId: setupOf(s).id,
      items: [{ kind: 'base', type: 'fixturePlate', sacrificial: false }],
    })
    await generate(s)
    const through = s.findings('plan.workholding.breakthrough')
    expect(through.length).toBeGreaterThan(0)
    expect(through.every((w) => w.message.includes('· skin'))).toBe(true)
    expect(through.every((w) => w.message.includes('Z-6.5'))).toBe(true)
  })

  it('the pieces of a split part carry it', async () => {
    const s = await skinSheet()
    await s.outline([100, 60], 180, 100)
    await s.run('design.split.set', {
      partId: s.partId,
      split: { lines: [{ axis: 'x', at: '100 mm' }] },
    })
    const pieces = Object.values(s.d.doc.parts).filter((p) => p.derivedFrom?.partId === s.partId)
    expect(pieces).toHaveLength(2)
    for (const p of pieces) {
      const own = p.operations.filter((o) => o.kind === 'profile' && o.depth === undefined)
      expect(own.length).toBeGreaterThan(0)
      expect(own.every((o) => o.kind === 'profile' && o.skin?.pass === true)).toBe(true)
    }
  })

  it('the breakthrough into the spoilboard is the skin pass\u2019s alone', async () => {
    const { s, a } = await two()
    await s.planIt()
    await update(s, opFor(s, a), [{ type: 'skin', params: { breakthrough: '1.2 mm' } }])
    const { r } = await frees(s, 2)
    expect(r.lowAfter).toBeCloseTo(-7.2, 3)
  })

  it('a setup after one whose skin pass frees the part is warned about', async () => {
    const { s } = await two()
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'stock.bottom',
      shape: { kind: 'circle', center: ['50 mm', '60 mm'], diameter: '12 mm' },
      depth: '1 mm',
    })
    await s.planIt()
    const setups = s.plan(s.planId).setups
    expect(setups).toHaveLength(2)
    const skinAt = setups.findIndex((x) => x.passes.some((p) => p.type === 'skin'))
    // the planner cuts the freeing side last, as with tabs
    expect(skinAt).toBe(1)
    const e = await s.program({ setupId: setups[1]!.id })
    expect(skinPauseLine(e.lines)).toBeGreaterThan(0)
    expect(codes(s)).not.toContain('plan.cutoutBeforeSetup')
    await s.run('plan.setup.move', { planId: s.planId, setupId: setups[1]!.id, toIndex: 0 })
    const w = s.findings('plan.cutoutBeforeSetup')
    expect(w.length).toBeGreaterThan(0)
    expect(w[0]!.params).toMatchObject({ skin: 'true' })
  })

  it('a tiled setup makes no skin pass and says so', async () => {
    const { s } = await two()
    await addVBit(s)
    const { kind: _, ...machine } = {
      ...machineValues(),
      travel: { x: len('110'), y: len('800'), z: len('100') },
    }
    const small = (await s.run('library.machine.add', { values: libraryInput(machine) })) as {
      id: string
    }
    await s.planIt({ machineLibraryItemId: small.id })
    await s.run('plan.setup.update', {
      planId: s.planId,
      setupId: setupOf(s).id,
      tiling: { axis: 'x', overlap: '20 mm' },
    })
    const setups = s.plan(s.planId).setups
    expect(setups.length).toBeGreaterThan(1)
    expect(s.findings('plan.skinLoose')).toEqual([])
    const byHand = s.findings('plan.skinByHand')
    expect(byHand).toHaveLength(2)
    expect(byHand[0]!.params).toMatchObject({ tiled: 'true' })
    for (const t of setups) {
      const e = await s.program({ setupId: t.id })
      expect(skinPauseLine(e.lines)).toBe(-1)
      const low = motions(e.lines).flatMap((m) => m.points.map((p) => p[2]))
      expect(Math.min(...low)).toBeGreaterThanOrEqual(SKIN - 1e-3)
    }
  })
})

describe('run programs', () => {
  it('a surface map and an air pass keep the stop and the order', async () => {
    const { s } = await two()
    await s.planIt()
    const cut = await s.program()
    // the sheet lies 0.2 mm lower at its far end: the moves follow it, the skin is as thick
    const [cols, rows] = [11, 7]
    const fall = (x: number) => (-0.2 * x) / 200
    const map = {
      origin: [0, 0] as const,
      spacing: [20, 20] as const,
      cols,
      rows,
      z: Array.from({ length: cols * rows }, (_, i) => fall((i % cols) * 20)),
      workZero: [-400, -300] as const,
    }
    const mapped = await s.program({ heightMap: { map } })
    const pause = skinPauseLine(mapped.lines)
    expect(pause).toBeGreaterThan(0)
    const all = motions(mapped.lines)
    const above = (ms: typeof all) =>
      Math.min(...ms.flatMap((m) => m.points.map((p) => p[2] - fall(p[0]))))
    expect(above(all.filter((m) => m.line < pause))).toBeGreaterThanOrEqual(SKIN - 0.02)
    expect(above(all.filter((m) => m.line > pause))).toBeLessThan(-6)
    const air = await s.program({ airPass: {} })
    const skins = (lines: readonly string[]) => lines.filter((l) => l.includes('Skin pass next'))
    expect(skins(air.lines)).toEqual(
      skins(cut.lines).map((l) => l.replace('Stop the spindle. ', '')),
    )
    expect(air.lines.some((l) => /^M3 /.test(l))).toBe(false)
  })
})
