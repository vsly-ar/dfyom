// Onion skin in the design: the model's rules, the solid with and without a skin pass, the
// loose-piece and retained-region checks, and the skin crossing the worker boundary (the solids
// come from the `geometry.evaluate` task behind its zod schema, as in the app).
// Spec: docs/modes/onion-skin.md#model, #geometry, #checks-and-findings
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, type WorkerPort } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { PartEvaluation } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import { nodeManifoldSource } from '../geometry/testing/node-wasm'
import type { DfmWarning } from '../geometry/model'
import { geometryEvaluate } from '../workers/tasks'
import { designSetup, testStock, type DesignSetup } from './design.fixture'
import { partGeometryInput } from './load'
import type { ProfileSkinDTO } from './part.dto'
import { parameterChecks } from '../geometry/dfm'

const region2d = nodeRegion2d()
const T = 6
let workers: WorkerPort

beforeAll(async () => {
  const kernel = expectOk(await loadManifold(nodeManifoldSource()))
  workers = createInProcessWorkers({
    solids: () => Promise.resolve({ isErr: () => false, unwrap: () => kernel } as never),
    region2d: () => ({ isErr: () => false, unwrap: () => region2d }) as never,
  })
})

const sheet = (opts: { units?: 'mm' | 'inch' } = {}) =>
  designSetup({
    ...opts,
    stock: { ...testStock(`${T} mm`), length: '200 mm', width: '100 mm' },
    services: { region2d },
  })

const rect = (length: number, width: number, center: [string, string]) => ({
  kind: 'rectangle',
  center,
  length: String(length),
  width: String(width),
  cornerRadius: '0',
})

/** An outline of `length` × `width` in a 6 mm slot; its id. */
const outline = async (
  s: DesignSetup,
  length: number,
  width: number,
  center: [string, string],
  extra: object = {},
): Promise<string> =>
  (
    (await s.run('design.profile.add', {
      partId: s.partId,
      shape: rect(length, width, center),
      slotWidth: '6',
      ...extra,
    })) as { operationId: string }
  ).operationId

const evaluate = async (s: DesignSetup): Promise<PartEvaluation> =>
  expectOk(
    await workers.run(geometryEvaluate, expectOk(partGeometryInput(s.d.doc, s.partId, region2d)), {
      signal: new AbortController().signal,
    } as never),
  )

const skinOf = (s: DesignSetup, id: string): ProfileSkinDTO | undefined => {
  const op = s.op(id)
  return op.kind === 'profile' ? op.skin : undefined
}
const codes = (w: readonly DfmWarning[]) => w.map((x) => x.code)
const dfm = (s: DesignSetup) =>
  parameterChecks(expectOk(partGeometryInput(s.d.doc, s.partId, region2d)), {
    tools: [],
    unitSystem: 'metric',
    region2d,
  })

/** The slot's plan area around a sharp rectangle, its outer corners round (a 6 mm offset). */
const slotArea = (length: number, width: number) => 2 * 6 * (length + width) + Math.PI * 36

describe('the skin in the model', () => {
  it('takes the defaults, keeps the tabs for switching back, and is dropped by null', async () => {
    const s = await sheet()
    const id = await outline(s, 60, 40, ['50', '50'], { skin: {} })
    expect(skinOf(s, id)).toMatchObject({
      thickness: { source: '0.3 mm' },
      pass: true,
      pause: true,
    })
    const tabs = s.op(id).kind === 'profile' && (s.op(id) as { tabs: unknown }).tabs
    await s.run('design.profile.update', {
      partId: s.partId,
      operationId: id,
      skin: { thickness: '0.5', pass: false },
    })
    // an update changes what it names
    expect(skinOf(s, id)).toMatchObject({ thickness: { source: '0.5' }, pass: false, pause: true })
    await s.run('design.profile.update', { partId: s.partId, operationId: id, skin: null })
    expect(skinOf(s, id)).toBeUndefined()
    expect((s.op(id) as { tabs: unknown }).tabs).toEqual(tabs)
  })

  it('defaults to 0.012" in an inch project', async () => {
    const s = await sheet({ units: 'inch' })
    const id = (
      (await s.run('design.profile.add', {
        partId: s.partId,
        shape: rect(2, 1, ['2', '2']),
        skin: {},
      })) as { operationId: string }
    ).operationId
    expect(skinOf(s, id)?.thickness).toMatchObject({ source: '0.012"' })
  })

  it('a profile without it keeps its record', async () => {
    const s = await sheet()
    const id = await outline(s, 60, 40, ['50', '50'])
    expect(Object.keys(s.op(id))).not.toContain('skin')
  })

  it.each([
    ['a step', { depth: '2' }],
    ['a groove', { side: 'on' }],
    ['an opening its slot covers', { side: 'inside', shape: rect(40, 10, ['50', '50']) }],
  ])('%s refuses it', async (_, args) => {
    const s = await sheet()
    const e = await s.fail(
      'design.profile.add',
      { partId: s.partId, shape: rect(60, 40, ['50', '50']), slotWidth: '6', skin: {}, ...args },
      'model.invariant',
    )
    expect(e.issues).toContainEqual(expect.objectContaining({ rule: 'skinNotThrough' }))
  })

  it.each([
    ['0', 'positive'],
    ['6', 'lessThanStockThickness'],
  ])('a thickness of %s is refused', async (thickness, rule) => {
    const s = await sheet()
    const e = await s.fail(
      'design.profile.add',
      { partId: s.partId, shape: rect(60, 40, ['50', '50']), skin: { thickness } },
      'model.invariant',
    )
    expect(e.issues).toContainEqual(expect.objectContaining({ rule }))
  })

  it('the rules of tabs wait while the skin holds, and are back with the tabs', async () => {
    const s = await sheet()
    // tabs that do not fit round the part
    const id = await outline(s, 20, 20, ['50', '50'], {
      skin: {},
      tabs: { count: '20', width: '6' },
    })
    const e = await s.fail(
      'design.profile.update',
      { partId: s.partId, operationId: id, skin: null },
      'model.invariant',
    )
    expect(e.issues).toContainEqual(expect.objectContaining({ rule: 'tabsFit' }))
  })

  it('a bevel of the bottom edge and a skin refuse each other', async () => {
    const s = await sheet()
    const held = await outline(s, 60, 40, ['50', '50'], { skin: {} })
    const bevel = (edgeOf: string) => ({
      partId: s.partId,
      targets: [{ edgeOf, on: 'stock.bottom' }],
      width: '1',
    })
    const e = await s.fail('design.edgeBreak.add', bevel(held), 'model.invariant')
    expect(e.issues).toContainEqual(expect.objectContaining({ rule: 'skinBevel' }))

    const tabbed = await outline(s, 60, 40, ['150', '50'])
    await s.run('design.edgeBreak.add', bevel(tabbed))
    const e2 = await s.fail(
      'design.profile.update',
      { partId: s.partId, operationId: tabbed, skin: {} },
      'model.invariant',
    )
    expect(e2.issues).toContainEqual(expect.objectContaining({ rule: 'skinBevel' }))
    // the top edge is free
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: held }],
      width: '1',
    })
  })
})

describe('the solid', () => {
  it('without a skin pass keeps the skin: one piece, nothing loose', async () => {
    const s = await sheet()
    await outline(s, 60, 40, ['50', '50'], { skin: { thickness: '0.5', pass: false } })
    const e = await evaluate(s)
    expect(e.pieces).toBe(1)
    expect(codes(e.warnings)).toEqual([])
    expect(Math.abs(e.volume - (200 * 100 * T - slotArea(60, 40) * (T - 0.5)))).toBeLessThan(5)
    expect(e.surfaces).toContain('profile1.skin')
    expect(e.surfaces.some((x) => x.includes('.tab['))).toBe(false)
  })

  it('with one is the finished part: no skin, and the part it frees is not reported loose', async () => {
    const s = await sheet()
    await outline(s, 60, 40, ['50', '50'], { skin: { thickness: '0.5' } })
    const e = await evaluate(s)
    expect(Math.abs(e.volume - (200 * 100 * T - slotArea(60, 40) * T))).toBeLessThan(5)
    expect(e.pieces).toBe(2)
    expect(codes(e.warnings)).toEqual([])
    expect(e.surfaces).not.toContain('profile1.skin')
  })

  it('every part of a sheet and the slug of an opening hang on their skins', async () => {
    const s = await sheet()
    await outline(s, 60, 40, ['50', '50'], { skin: {} })
    await outline(s, 60, 40, ['150', '50'], { skin: {} })
    await outline(s, 30, 20, ['50', '50'], { skin: {}, side: 'inside' })
    const e = await evaluate(s)
    expect(e.pieces).toBe(4)
    expect(codes(e.warnings)).toEqual([])
  })

  it('a part without skin or tabs beside them is still loose', async () => {
    const s = await sheet()
    await outline(s, 60, 40, ['50', '50'], { skin: {} })
    await outline(s, 60, 40, ['150', '50'], { tabs: { count: '0' } })
    const e = await evaluate(s)
    const loose = e.warnings.filter((w) => w.code === 'dfm.loosePiece')
    expect(loose).toHaveLength(1)
    expect(loose[0]!.params?.['operations']).toContain('profile2')
  })

  it.each([true, false])('a cut through the skin is a finding (skin pass %s)', async (pass) => {
    const s = await sheet()
    await outline(s, 60, 40, ['50', '50'], { skin: { pass } })
    await s.run('design.drilling.add', {
      partId: s.partId,
      center: ['50', '27'],
      diameter: '4',
      bottom: 'through',
    })
    const e = await evaluate(s)
    const hit = e.warnings.find((w) => w.code === 'dfm.retainedRemoved')
    expect(hit).toMatchObject({ operation: 'profile1', parameter: 'skin' })
    expect(hit?.params).toMatchObject({ by: 'drill1', regions: ['skin'], remains: 0 })
  })
})

describe('findings', () => {
  it.each([
    [{ thickness: '0.1' }, 'dfm.skinThin'],
    [{ thickness: '1.5', pass: false }, 'dfm.skinThick'],
    [{ thickness: '1.5' }, undefined],
    [{ thickness: '0.3' }, undefined],
  ])('%j: %s', async (skin, code) => {
    const s = await sheet()
    await outline(s, 60, 40, ['50', '50'], { skin })
    const found = codes(dfm(s)).filter((c) => c.startsWith('dfm.skin') || c.includes('tabs'))
    expect(found).toEqual(code === undefined ? [] : [code])
  })

  it('stands on what an earlier setup leaves under the slot', async () => {
    const s = await sheet()
    await outline(s, 60, 40, ['50', '50'], { skin: { pass: false, thickness: '0.5' } })
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '2' })
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    expect(input.operations.find((o) => o.id === 'profile1')).toMatchObject({
      throughDepth: 4,
      depth: 3.5,
    })
    const e = await evaluate(s)
    expect(e.pieces).toBe(1)
    expect(Math.abs(e.volume - (200 * 100 * 4 - slotArea(60, 40) * 3.5))).toBeLessThan(5)
  })

  it('warns of a hand-freed skin thick where the bottom was not cut up (DF964)', async () => {
    const s = await sheet()
    await outline(s, 60, 40, ['50', '50'], { skin: { pass: false } })
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'stock.bottom',
      shape: {
        kind: 'rectangle',
        center: ['50', '50'],
        length: '60',
        width: '40',
        cornerRadius: '4',
      },
      depth: '1',
    })
    expect(dfm(s).find((w) => w.code === 'dfm.skinThick')?.params).toMatchObject({
      thickness: 0.3,
      lift: 1,
    })
    expect(codes(dfm(s))).not.toContain('dfm.retainedRemoved')
  })
})
