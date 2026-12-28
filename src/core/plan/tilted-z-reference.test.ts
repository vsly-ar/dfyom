// DF1562: the surfaces a tool run may take Z0 from lie level in its setup, on the stock, at the
// height the program shifts by: every candidate of plans with two planes and pockets on the face
// and on both, over hinges, faces, turns and the order of the setups.
// Doc: docs/modes/z-reference.md#a-tilted-setup-df1562
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeIds, uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import { region2d as port } from '../design/edge-break.fixture'
import { faceFrame } from '../geometry/face'
import { applyPlacement } from '../geometry/model'
import { qty } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { setupZero } from './alignment'
import { partGeometry } from './part-geometry'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'
import { setupFrameOf } from './setup-frame'
import { setupDirection } from './setups'
import { planZReferences } from './z-reference'

const ui = uiSource()
const STOCK = { length: 100, width: 60, thickness: 30 }

interface Case {
  readonly face?: '+z' | '-z'
  readonly hinge: 'uMin' | 'uMax' | 'vMin' | 'vMax'
  readonly angle: number
  /** The tilted setup comes first. */
  readonly first?: boolean
  readonly rotation?: 90 | 180 | 270
  /** The pocket on the face has its floor parallel to the first plane. */
  readonly sloped?: boolean
}

async function planned({ face = '+z', hinge, angle, first, rotation, sloped }: Case) {
  const s = await planSetup({ part: false, stock: testStock('30') })
  const doc = s.d.doc
  const plane = (id: string, h: string, a: number) => ({
    ...{ id, name: id === 'plane1' ? 'Bevel' : 'Back', face, hinge: h },
    angle: qty('angle', `${a}°`),
  })
  const planes = [
    plane('plane1', hinge, angle),
    plane('plane2', hinge.startsWith('u') ? 'vMin' : 'uMin', 10),
  ]
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: {
      ...doc,
      parts: { ...doc.parts, [s.partId]: { ...doc.parts[s.partId]!, planes } },
    } as typeof doc,
    ids: fakeIds(),
    services: {
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
      region2d: port,
      library: s.library,
      toolpaths: createToolpathCache(),
    },
  })
  const run = async (n: string, a: object) => expectOk(await d.dispatch(n, a, ui)).value
  const partId = s.partId
  const pocket = (on: string, center: [string, string], more: object = {}) =>
    run('design.pocket.add', {
      ...{ partId, on, depth: '3', ...more },
      shape: { kind: 'rectangle', center, length: '18', width: '18', cornerRadius: '4' },
    })
  const near: [string, string] =
    hinge === 'uMax' ? ['80', '30'] : ['20', hinge === 'vMax' ? '45' : '15']
  await pocket('plane1', near)
  await pocket(face === '+z' ? 'stock.top' : 'stock.bottom', ['50', '30'], {
    ...(sloped === true ? { slope: 'plane1', depth: '1' } : {}),
  })
  await pocket('plane2', hinge.startsWith('u') ? ['50', '40'] : ['30', '30'])
  await run('project.apply', {})
  const { planId } = (await run('plan.create', {
    partId,
    machineLibraryItemId: s.machineId,
  })) as { planId: string }
  const plan = () => expectOk(loadPlan(d.doc, planId, 'test'))
  const tilted = plan().setups.find((x) => x.plane === 'plane1')!
  if (first === true) await run('plan.setup.move', { planId, setupId: tilted.id, toIndex: 0 })
  if (rotation !== undefined)
    await run('plan.setup.update', { planId, setupId: tilted.id, rotation })
  return { plan, planId, run, refs: () => planZReferences(plan(), port) }
}

/** How far each candidate really lies from where the program puts it, and whether on the stock. */
function truth(p: Awaited<ReturnType<typeof planned>>) {
  const plan = p.plan()
  const operations = partGeometry(plan, port)!.operations
  return plan.setups.flatMap((setup) => {
    const f = setupFrameOf(setup, plan, setupZero(plan, setup, port)).part
    return p
      .refs()
      .filter((r) => r.setupId === setup.id)
      .flatMap((r) => r.candidates)
      .map((c) => {
        const g = operations.find((o) => `${o.id}.floor` === c.surface)
        const own = g?.plane?.frame ?? faceFrame(setupDirection(setup), STOCK)
        const at = applyPlacement(f, [c.at[0], c.at[1], 0])
        const on = applyPlacement(own, [0, 0, c.level])
        const along = (v: readonly number[]) => v.reduce((a, x, i) => a + x * own.n[i]!, 0)
        const z = along(on.map((v, i) => v - at[i]!)) / along(f.n)
        const point = applyPlacement(f, [c.at[0], c.at[1], z])
        const size = [STOCK.length, STOCK.width, STOCK.thickness]
        return {
          surface: c.surface,
          plane: setup.plane,
          off: Math.round((z - c.level) * 1e6) / 1e6 + 0,
          onStock: point.every((v, i) => {
            const x = i === 2 ? v + STOCK.thickness : v
            return x >= -1e-6 && x <= size[i]! + 1e-6
          }),
        }
      })
  })
}

describe('Z references beside user planes (DF1562)', () => {
  const cases: Case[] = [
    ...(['uMin', 'uMax', 'vMin', 'vMax'] as const).flatMap((hinge) => [
      { hinge, angle: 15 },
      { hinge, angle: 15, first: true },
      { hinge, angle: 15, rotation: 90 as const },
      { hinge, angle: 15, face: '-z' as const, first: true },
    ]),
    { hinge: 'uMax', angle: 25, rotation: 180 },
    { hinge: 'vMax', angle: 20, rotation: 270 },
  ]
  it.each(cases)('are level and on the stock: %o', async (c) => {
    const found = truth(await planned(c))
    expect(found.length).toBeGreaterThan(0)
    expect(found.filter((x) => x.off !== 0 || !x.onStock)).toEqual([])
  })

  it('a tilted setup starts on its plane; a chosen surface that is not level is an error', async () => {
    const p = await planned({ hinge: 'uMin', angle: 15 })
    const setup = p.plan().setups.find((x) => x.plane === 'plane1')!
    const op = setup.operations[0]!.id
    const ref = () => p.refs().find((r) => r.planOperationId === op)!
    expect(ref()).toMatchObject({ zRef: undefined, candidates: [], findings: [] })
    expect(ref().onPlane!.below).toBeCloseTo(100 * Math.sin(Math.PI / 12), 6)
    const choose = (zRef: object | null) =>
      p.run('plan.operation.update', { planId: p.planId, planOperationId: op, zRef })
    for (const zRef of [
      { surface: 'stock.top' },
      { surface: 'pocket2.floor' },
      { surface: 'pocket3.floor', manual: true },
      { at: ['20', '20'] },
    ]) {
      await choose(null)
      await choose(zRef)
      expect(ref(), JSON.stringify(zRef)).toMatchObject({
        zRef: undefined,
        findings: [{ severity: 'error', rule: 'notLevel' }],
      })
      expect(ref().onPlane).toBeUndefined()
      // DF1573: which surface, and that it is not level
      if ('at' in zRef) continue
      const label =
        zRef.surface === 'stock.top' ? 'Top face' : expect.stringMatching(/^Pocket \d floor$/)
      expect(ref().unusable, JSON.stringify(zRef)).toEqual({ label, rule: 'notLevel' })
    }
    await choose(null)
    expect(ref().unusable).toBeUndefined()
  })

  it('a sloped floor parallel to the plane is no Z0 either', async () => {
    const p = await planned({ hinge: 'uMin', angle: 10, sloped: true })
    expect(p.refs().flatMap((r) => r.candidates.map((c) => c.surface))).not.toContain(
      'pocket2.floor',
    )
    const op = p.plan().setups.find((x) => x.plane === 'plane1')!.operations[0]!.id
    await p.run('plan.operation.update', {
      ...{ planId: p.planId, planOperationId: op },
      zRef: { surface: 'pocket2.floor', manual: true },
    })
    expect(p.refs().find((r) => r.planOperationId === op)!.findings).toMatchObject([
      { severity: 'error', rule: 'notLevel' },
    ])
  })
})
