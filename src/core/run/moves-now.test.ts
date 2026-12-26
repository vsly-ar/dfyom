// @module-tag heavy
// Hardening DF1121: the toolpath an operation ran by, made again by another launch of the app. A
// launch has its own cache and workers; an "updated" one generates other moves from the same inputs.
// Doc: docs/modes/run-operations.md#the-toolpath-that-ran-hardening-df1121
import { afterEach, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, type WorkerPort } from '../commands/jobs'
import { cutKeys } from '../plan/cut-keys'
import { block, built, rectangle } from '../plan/feed-oracle.testing'
import { airTrimFlag } from '../plan/flags'
import { planSetup, type PlanSetup } from '../plan/plan.fixture'
import { BOX_STOCK, BOX_TRAVEL } from '../plan/tiling-box.testing'
import { addMachine, addVBit, region2d, setCutting } from '../plan/tiling-oracle.testing'
import { exportPlan } from '../post/plan-export'
import type { ProjectDoc } from '../project/document'
import { createToolpathCache } from '../toolpath/cache'
import type { Move, Toolpath } from '../toolpath/model'
import { sameMovesNow } from './moves-now'
import type { RanMoves } from './ran-moves'

type Change = (m: Move, kind: string) => Move

/** A launch of the app: nothing generated yet; `change`: what this version generates otherwise. */
function launch(change?: Change, trusted = false, untrimmed = false) {
  const inner = createInProcessWorkers({ region2d: () => Ok(region2d) })
  const workers: WorkerPort = {
    async run(task, input, ctl) {
      const got = await inner.run(task, input, ctl)
      if (untrimmed && task.name === 'toolpath.trim')
        return got.map((x) => ({ ...x, trimmed: undefined }))
      if (change === undefined || task.name !== 'toolpath.generate') return got
      return got.map((x) => {
        const tp = x as unknown as Toolpath
        const passes = tp.passes.map((p) => ({
          ...p,
          moves: p.moves.map((m) => change(m, p.kind)),
        }))
        return { ...tp, passes } as unknown as typeof x
      })
    },
  }
  const toolpaths = createToolpathCache(undefined, () => trusted)
  return { region2d, workers, toolpaths }
}
const signal = new AbortController().signal

const deeper: Change = (m) =>
  m.kind === 'line' && m.role === 'cut' ? { ...m, to: [m.to[0], m.to[1], m.to[2] - 0.05] } : m
const faster: Change = (m) => (m.kind === 'line' ? { ...m, feed: m.feed * 2 } : m)
/** Only what a finishing pass cuts. */
const wider: Change = (m, kind) =>
  kind === 'finish' && m.kind === 'line' ? { ...m, to: [m.to[0] + 0.05, m.to[1], m.to[2]] } : m

async function ranIn(doc: ProjectDoc, planId: string, setupId: string, app = launch()) {
  return expectOk(await exportPlan(doc, planId, app, { setupId })).ranMoves()
}

/** Of what ran, the operations that `app` does not cut the same. */
async function changedIn(
  doc: ProjectDoc,
  planId: string,
  ran: Readonly<Record<string, RanMoves>>,
  app: ReturnType<typeof launch>,
) {
  const recorded = new Map(Object.entries(ran).map(([id, m]) => [id, [m]]))
  const same = expectOk(await sameMovesNow(doc, planId, recorded, app, signal))
  return Object.keys(ran).filter((id) => !same(id, ran[id]))
}

async function plate() {
  const s: PlanSetup = await planSetup({ part: false })
  const pocket = (x: string) =>
    s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: [x, '30'], length: '30', width: '30', cornerRadius: '4' },
      depth: '4',
    })
  await s.run('design.facing.add', { partId: s.partId, on: 'stock.top', depth: '1' })
  await pocket('30')
  await pocket('70')
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  await setCutting(s, [planId])
  return { s, planId, setup: () => s.plan(planId).setups.at(-1)! }
}

afterEach(() => {
  airTrimFlag.on = true
})

describe('sameMovesNow (DF1121)', () => {
  it('the same after a restart; another path or depth from the same inputs is not', async () => {
    const { s, planId, setup } = await plate()
    const ids = setup().operations.map((o) => o.id)
    const ran = await ranIn(s.d.doc, planId, setup().id)
    expect(Object.keys(ran)).toEqual(ids)
    const keys = cutKeys(s.d.doc, planId, region2d)
    expect(await changedIn(s.d.doc, planId, ran, launch())).toEqual([])
    expect(await changedIn(s.d.doc, planId, ran, launch(faster))).toEqual([])
    expect(await changedIn(s.d.doc, planId, ran, launch(deeper))).toEqual(ids)
    // the inputs' keys cannot tell
    expect(cutKeys(s.d.doc, planId, region2d)).toEqual(keys)
    // nothing recorded: nothing to compare
    const none = expectOk(await sameMovesNow(s.d.doc, planId, new Map(), launch(deeper), signal))
    expect(none(ids[0]!, undefined)).toBe(true)
  })

  it('an operation in passes, cut apart: one other pass changes the operation, no other one', async () => {
    const { s, planId, setup } = await plate()
    const [, one, two] = setup().operations.map((o) => o.id)
    const passes = setup().passes.map((p) => p.id)
    const own = (id: string) => passes.filter((p) => p.startsWith(`${id}.`))
    expect(own(one!).length).toBeGreaterThan(1)
    const between = [...own(one!).slice(0, 1), ...own(two!), ...own(one!).slice(1)]
    await s.run('plan.setup.update', {
      planId,
      setupId: setup().id,
      passOrder: [...passes.filter((p) => !between.includes(p)), ...between],
    })
    const ran = await ranIn(s.d.doc, planId, setup().id)
    expect(await changedIn(s.d.doc, planId, ran, launch())).toEqual([])
    expect(await changedIn(s.d.doc, planId, ran, launch(wider))).toEqual([one, two])
  })

  it('Advanced user switched, both ways: compared in the mode it ran in, the plan’s own stays', async () => {
    const { s, planId, setup } = await plate()
    for (const trusted of [false, true]) {
      const ran = await ranIn(s.d.doc, planId, setup().id, launch(undefined, trusted))
      expect(Object.values(ran).every((m) => (m.trusted === true) === trusted)).toBe(true)
      const other = launch(undefined, !trusted)
      expect(await changedIn(s.d.doc, planId, ran, other)).toEqual([])
      expect(other.toolpaths.generated(planId)).toBe(false)
      expect(await changedIn(s.d.doc, planId, ran, launch(deeper, !trusted))).not.toEqual([])
    }
  })

  it('a profile trimmed of its air (DF1179): compared as trimmed, and as generated when the air is read otherwise', async () => {
    const pocket = (depth: string, partId: string) => ({
      partId,
      shape: rectangle('50', '30', '44', '30'),
      depth,
    })
    const b = await built(block(), async (run, partId) => {
      await run('design.pocket.add', pocket('8', partId))
      await run('design.profile.add', {
        partId,
        shape: rectangle('50', '30', '80', '12'),
        side: 'outside',
        depth: '7',
      })
    })
    const { s, planId } = b
    const [, profile] = b.inputs().map((i) => i.planOperationId)
    const setupId = s.plan(planId).setups[0]!.id
    const ran = await ranIn(s.d.doc, planId, setupId)
    expect(ran[profile!]!.served).not.toBe(ran[profile!]!.path)
    expect(await changedIn(s.d.doc, planId, ran, launch())).toEqual([])
    // the same inputs, trimmed otherwise by another version
    const untrimmed = launch(undefined, false, true)
    expect(await changedIn(s.d.doc, planId, ran, untrimmed)).toEqual([profile])
    // the air read otherwise with an equal key (a mark of a cut changed; here the trim switched
    // off): the path before the trim decides
    const key = () => cutKeys(s.d.doc, planId, region2d).get(profile!)
    const before = key()
    const own = { [profile!]: ran[profile!]! }
    airTrimFlag.on = false
    expect(key()).toBe(before)
    expect(await changedIn(s.d.doc, planId, own, launch())).toEqual([])
    expect(await changedIn(s.d.doc, planId, own, launch(deeper))).toEqual([profile])
  })

  it('a clamp height stated since changes no cut', async () => {
    const { s, planId, setup } = await plate()
    const ran = await ranIn(s.d.doc, planId, setup().id, launch(undefined, true))
    const keys = cutKeys(s.d.doc, planId, region2d)
    await s.run('plan.setup.update', { planId, setupId: setup().id, clampHeight: '5' })
    expect(cutKeys(s.d.doc, planId, region2d)).toEqual(keys)
    expect(await changedIn(s.d.doc, planId, ran, launch(undefined, true))).toEqual([])
  })

  it('tiles: each copy is compared with its own part of the board', async () => {
    const s = await planSetup({ part: false, stock: BOX_STOCK })
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.top', depth: '1 mm' })
    await addVBit(s)
    const planId = await s.create({ machineLibraryItemId: await addMachine(s, BOX_TRAVEL) })
    await setCutting(s, [planId])
    const setupId = s.plan(planId).setups[0]!.id
    await s.run('plan.setup.update', { planId, setupId, rotation: 90 })
    await s.run('plan.setup.update', { planId, setupId, tiling: {} })
    const tiles = s.plan(planId).setups
    expect(tiles.length).toBeGreaterThan(1)
    // (the marks are drilled)
    const facing = (t: (typeof tiles)[number]) => t.operations.find((o) => o.source !== 'aid')!.id
    const paths = new Set<string>()
    for (const t of tiles) {
      const ran = await ranIn(s.d.doc, planId, t.id)
      expect(await changedIn(s.d.doc, planId, ran, launch())).toEqual([])
      expect(await changedIn(s.d.doc, planId, ran, launch(deeper))).toEqual([facing(t)])
      paths.add(ran[facing(t)]!.path)
    }
    expect(paths.size).toBe(tiles.length)
  })
})
