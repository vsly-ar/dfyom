// @module-tag heavy
// Stock and part PF6 (docs/plans/proposal-stock-and-part.md#implementation-pf6): parts on one
// shared stock planned together or separately. Oracles: two parts planned together cut both parts
// (every design operation of each has a generated toolpath, the program has them); no toolpath of
// one part enters another part's frame (the open sides at the frame and a frame facing's overshoot
// keep out of it, DF917), planned together or with the other left out. The merged part: ids moved
// per part, names saying their part, the plan's copy of each part.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { workpieceGeometry } from '../design/workpiece-geometry'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { exportPlan } from '../post/plan-export'
import { cutChangedUnits } from '../design/already-cut'
import type { CutMarkDTO } from '../design/part.dto'
import { runCutMarks, runMarkUndo, runMarkUpdates } from '../run/cut-marks'
import { runPlanHash } from '../run/plan-hash'
import type { LastRun } from '../run/service'
import { machiningDTO } from './passes/roughing'
import { loadPlan, planGeometryInput } from './plan'
import { planSetup } from './plan.fixture'
import { designItemOf, planOperationsByDesign } from './design-link'
import { idsByPart, PART_ID_STEP, partPlanView, renamePartIds } from './plan-parts'
import type { PlanDTO } from './plan.dto'

const region2d = nodeRegion2d()
const ui = uiSource()

type Setup = Awaited<ReturnType<typeof planSetup>>

interface Rect {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

/**
 * The 100 × 60 × 20 test block shared by Bracket (frame `[x, 10]`, 40 × 40) and Lid (40 × 40 at
 * `[100 − 40 − x, 10]`), `gap` mm of waste between them. Each part: a whole-face facing (the frame
 * plus its overshoot), a pocket on its frame side towards the other part (open into the waste)
 * and, with `outline`, a through outline on its border with tabs.
 */
async function sheet(gap: number, outline = false) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc })
  const x = (100 - 80 - gap) / 2
  await s.run('design.part.update', {
    partId: s.partId,
    name: 'Bracket',
    frame: { size: ['40', '40'], at: [String(x), '10'] },
  })
  const { partId: lid } = (await s.run('design.part.add', {
    name: 'Lid',
    onStockOf: s.partId,
    frame: { size: ['40', '40'], at: [String(x + 40 + gap), '10'] },
  })) as { partId: string }
  for (const [partId, side] of [
    [s.partId, 'right'],
    [lid, 'left'],
  ] as const) {
    await s.run('design.facing.add', { partId, depth: '0.5' })
    // on the frame side towards the other part: part frame x 30…40 (right) or 0…10 (left)
    await s.run('design.pocket.add', {
      partId,
      on: 'facing1.floor',
      shape: {
        kind: 'rectangle',
        center: [side === 'right' ? '35' : '5', '20'],
        length: '10',
        width: '12',
        cornerRadius: '4',
      },
      depth: '3',
    })
    if (outline)
      await s.run('design.profile.add', {
        partId,
        shape: {
          kind: 'rectangle',
          center: ['20', '20'],
          length: '40',
          width: '40',
          cornerRadius: '3',
        },
        side: 'outside',
        tabs: { count: '4', width: '6', thickness: '3' },
      })
  }
  await s.run('project.apply', {})
  const frames: Record<string, Rect> = {
    [s.partId]: { x0: x, y0: 10, x1: x + 40, y1: 50 },
    [lid]: { x0: x + 40 + gap, y0: 10, x1: x + 80 + gap, y1: 50 },
  }
  return Object.assign(s, { lid, frames, svc })
}

/** Generates every toolpath of `planId` and returns them with their plan operation. */
async function toolpaths(s: Setup & { svc: object }, planId: string) {
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  const gen = expectOk(await s.d.job(jobId).unwrap().result) as {
    operations: { planOperationId: string; status: string }[]
  }
  expect(gen.operations.map((o) => o.status)).toEqual(gen.operations.map(() => 'generated'))
  const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
  return loaded.operations.map((o) => {
    const tp = (
      s.query('plan.toolpath.get', { planId, planOperationId: o.id }) as { toolpath: Toolpath }
    ).toolpath
    return { op: o, tp, R: loaded.tools.get(tp.tool)!.diameter.canonical / 2 }
  })
}

/**
 * The moves of `tp` below the stock top whose tool disc enters `r` (stock coordinates, the top
 * setup with its zero on the stock's front-left top corner): segments sampled every 0.2 mm.
 */
function entries(tp: Toolpath, R: number, r: Rect): number[][] {
  const out: number[][] = []
  let at: readonly number[] | undefined
  const eps = 1e-6
  for (const m of tp.passes.flatMap((p) => p.moves)) {
    if (!('to' in m)) continue
    const to: readonly number[] = m.to
    const from = at ?? to
    at = to
    const steps = Math.max(1, Math.ceil(Math.hypot(to[0]! - from[0]!, to[1]! - from[1]!) / 0.2))
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const p = [0, 1, 2].map((k) => from[k]! + (to[k]! - from[k]!) * t)
      if (p[2]! >= -eps) continue
      // the disc's nearest point of the rectangle
      const dx = Math.max(r.x0 - p[0]!, 0, p[0]! - r.x1)
      const dy = Math.max(r.y0 - p[1]!, 0, p[1]! - r.y1)
      if (Math.hypot(dx, dy) < R - eps) out.push(p)
    }
  }
  return out
}

const created = async (s: Setup, args: object) =>
  (
    (await s.run('plan.create', { machineLibraryItemId: s.machineId, ...args })) as {
      planId: string
    }
  ).planId

describe('stock and part PF6: planning together or separately', () => {
  it('two parts planned together: one plan, both parts cut, nothing enters the other frame', async () => {
    const s = await sheet(10, true)
    // PFQ7 (a): together by default
    const planId = await created(s, { partId: s.partId })
    const plan = s.plan(planId)
    expect(plan.design.parts?.map((p) => p.id)).toEqual([s.partId, s.lid])
    expect(plan.design.others).toBeUndefined()
    // the merged part: the Lid's ids moved by PART_ID_STEP, names saying their part
    const ids = plan.design.part.operations.map((o) => o.id)
    expect(ids).toEqual([
      'facing1',
      'pocket1',
      'profile1',
      `facing${1 + PART_ID_STEP}`,
      `pocket${1 + PART_ID_STEP}`,
      `profile${1 + PART_ID_STEP}`,
    ])
    const lidPocket = plan.design.part.operations[4]!
    expect(lidPocket.name).toBe('Pocket 1 · Lid')
    expect((lidPocket as { on: string }).on).toBe(`facing${1 + PART_ID_STEP}.floor`)
    // plan.get says each plan operation's part
    const got = s.query('plan.get', { planId }) as { operationParts: Record<string, string[]> }
    expect(new Set(Object.values(got.operationParts).flat())).toEqual(new Set([s.partId, s.lid]))
    // the plan's geometry is the workpiece's (both parts at their frames)
    const wp = s.d.doc.parts[s.partId]!.workpiece!
    const bare = (ops: readonly object[]) =>
      ops.map((o) => {
        const { id: _i, name: _n, part: _p, references: _r, ...rest } = o as Record<string, unknown>
        return rest
      })
    expect(bare(planGeometryInput(s.d.doc, planId, region2d).unwrap().operations)).toEqual(
      bare(workpieceGeometry(s.d.doc, wp, region2d).unwrap().operations),
    )
    const tps = await toolpaths(s, planId)
    // every design operation of both parts is cut (a toolpath with cutting moves)
    const cut = new Set(
      tps
        .filter((t) => t.tp.passes.some((p) => p.moves.length > 0))
        .flatMap((t) => t.op.designOperationIds),
    )
    for (const id of ids) expect(cut.has(id), id).toBe(true)
    // no toolpath of one part enters the other's frame
    for (const t of tps) {
      const own = got.operationParts[t.op.id]!
      for (const [part, r] of Object.entries(s.frames))
        if (!own.includes(part)) expect(entries(t.tp, t.R, r), `${t.op.id} in ${part}`).toEqual([])
    }
    // the program has both parts and names them
    const out = expectOk(await exportPlan(s.d.doc, planId, s.svc as never))
    expect(out.text).toContain('Bracket')
    expect(out.text).toContain('Lid')
    expect(new Set(out.operationLines.map((l) => l.planOperationId))).toEqual(
      new Set(tps.map((t) => t.op.id)),
    )
  }, 240_000)

  it('DF917: a pocket open into the waste and a frame facing keep out of a close neighbour', async () => {
    // 4 mm between the frames (narrower than the Ø6 tool: the pocket is closed there) and 6 mm
    // (open: it runs past its frame, short of the neighbour's)
    for (const gap of [4, 6])
      for (const parts of [undefined, (x: string) => [x]] as const) {
        const s = await sheet(gap)
        const planId = await created(s, {
          partId: s.partId,
          ...(parts === undefined ? {} : { parts: parts(s.partId) }),
        })
        const plan = s.plan(planId)
        if (parts !== undefined) {
          // planned alone: the Lid is left out, its frame kept out
          expect(plan.design.parts).toBeUndefined()
          expect(plan.design.others?.map((o) => o.id)).toEqual([s.lid])
        }
        const tps = await toolpaths(s, planId)
        const owner = (id: string) =>
          plan.design.parts === undefined ? s.partId : partOf(plan, id)
        for (const t of tps) {
          const own = owner(t.op.designOperationIds[0]!)
          for (const [part, r] of Object.entries(s.frames))
            if (part !== own) expect(entries(t.tp, t.R, r), `${t.op.id} in ${part}`).toEqual([])
        }
        // the pocket still runs past its frame into the waste (it is open there)
        const pocket = tps.find((t) => t.op.designOperationIds[0] === 'pocket1')!
        const maxX = Math.max(
          ...pocket.tp.passes.flatMap((p) =>
            p.moves.flatMap((m) => ('to' in m && m.to[2] < 0 ? [m.to[0]] : [])),
          ),
        )
        if (gap === 6) expect(maxX).toBeGreaterThan(s.frames[s.partId]!.x1)
      }
  }, 240_000)

  it('one part planned alone after the other was cut; then both: its cut operations stay cut', async () => {
    const s = await sheet(10)
    await s.run('design.part.update', { partId: s.lid, alreadyCut: ['facing1', 'pocket1'] })
    await s.run('project.apply', {})
    const alone = await created(s, { partId: s.partId, parts: [s.partId] })
    expect(s.plan(alone).design.others).toEqual([
      expect.objectContaining({ id: s.lid, name: 'Lid' }),
    ])
    const both = await created(s, { partId: s.lid, parts: 'all' })
    const plan = s.plan(both)
    // the asked part first
    expect(plan.design.parts?.map((p) => p.id)).toEqual([s.lid, s.partId])
    expect(plan.design.part.alreadyCut).toEqual(['facing1', 'pocket1'])
    const loaded = loadPlan(s.d.doc, both, 'test').unwrap()
    const out = expectOk(await exportPlan(s.d.doc, both, s.svc as never))
    const exported = new Set(out.operationLines.map((l) => l.planOperationId))
    const cutOps = loaded.operations.filter((o) =>
      o.designOperationIds.every((id) => id === 'facing1' || id === 'pocket1'),
    )
    expect(cutOps.length).toBeGreaterThan(0)
    for (const o of cutOps) expect(exported.has(o.id)).toBe(false)
    // without the design's parts, a run of a plan of several parts marks nothing (DF930)
    const lastRun = { jobId: 'j', planId: both, setupId: plan.setups[0]!.id, real: true }
    expect(runCutMarks(lastRun as never, plan, s.d.doc.parts[s.lid])).toEqual({
      kind: 'none',
      reason: 'severalParts',
    })
  }, 240_000)

  it('DF930: a run of a plan of several parts marks each part as a run of it alone does', async () => {
    const s = await sheet(10)
    const both = await created(s, { partId: s.partId })
    const p = s.plan(both)
    // a real run to the end of the stored plan's program (the machining view's ids)
    const run = (plan: PlanDTO): LastRun => ({
      jobId: 'j',
      planId: plan.id,
      setupId: plan.setups[0]!.id,
      outcome: 'done',
      planHash: runPlanHash(plan, plan.setups[0]!.id),
      finished: machiningDTO(plan).setups[0]!.operations.map((o) => o.id),
      real: true,
    })
    expect(p.setups).toHaveLength(1)
    const bracket = s.d.doc.parts[s.partId]
    // without the design's parts it still marks nothing
    expect(runCutMarks(run(p), p, bracket)).toEqual({ kind: 'none', reason: 'severalParts' })
    const lidFacing = `facing${1 + PART_ID_STEP}`
    const lidPocket = `pocket${1 + PART_ID_STEP}`
    const r = runCutMarks(run(p), p, bracket, undefined, true, s.d.doc.parts)
    expect(r).toEqual({
      kind: 'mark',
      planId: both,
      units: ['facing1', 'pocket1', lidFacing, lidPocket],
    })
    // each part's own ids, from its view of the plan
    const lidView = partPlanView(p, s.lid)!
    // without a plan-only edit, the part's copy as taken
    expect(lidView.plan.design.part).toBe(p.design.parts![1]!.taken)
    expect(lidView.toPart(lidPocket)).toBe('pocket1')
    expect(lidView.toMerged('pocket1')).toBe(lidPocket)
    expect(idsByPart(p, ['pocket1', lidPocket])).toEqual([
      { partId: s.partId, ids: ['pocket1'] },
      { partId: s.lid, ids: ['pocket1'] },
    ])
    const units = r.kind === 'mark' ? r.units : []
    const { marks, recut } = runMarkUpdates(p, s.d.doc.parts, units)
    expect(recut).toEqual([])
    expect(marks).toEqual([
      { partId: s.partId, alreadyCut: ['facing1', 'pocket1'] },
      { partId: s.lid, alreadyCut: ['facing1', 'pocket1'] },
    ])
    // both parts in one undo step, by the run
    const depth = s.d.history.undoable.length
    await s.run('design.cutMarks.update', { marks, cutByRun: both })
    expect(s.d.history.undoable.length).toBe(depth + 1)
    const marksOf = (id: string) => {
      const part = s.d.doc.parts[id]!
      expect(cutChangedUnits(part).size).toBe(0)
      return Object.fromEntries(
        Object.entries(part.alreadyCutMarks!).map(([k, m]): [string, Omit<CutMarkDTO, 'at'>] => {
          const { at: _, ...rest } = m
          return [k, rest]
        }),
      )
    }
    const together = { bracket: marksOf(s.partId), lid: marksOf(s.lid) }
    expect(together.lid['pocket1']).toMatchObject({ by: 'run', fingerprint: expect.any(String) })
    expect(together.lid['pocket1']!.asCut?.length).toBeGreaterThan(0)
    // Undo from Run: both lists as before, one step
    expect(runMarkUndo(p, s.d.doc.parts, units, recut)).toEqual([
      { partId: s.partId, alreadyCut: [] },
      { partId: s.lid, alreadyCut: [] },
    ])
    await s.run('design.cutMarks.update', { marks: runMarkUndo(p, s.d.doc.parts, units, recut) })
    expect(s.d.doc.parts[s.lid]!.alreadyCut).toBeUndefined()
    expect(s.d.doc.parts[s.partId]!.alreadyCut).toBeUndefined()
    // the oracle: each part planned alone, run and marked, gets the same marks
    for (const [id, got] of [
      [s.partId, together.bracket],
      [s.lid, together.lid],
    ] as const) {
      await s.run('design.part.update', { partId: s.partId, alreadyCut: [] })
      await s.run('design.part.update', { partId: s.lid, alreadyCut: [] })
      await s.run('project.apply', {})
      const alone = s.plan(await created(s, { partId: id, parts: [id] }))
      const ra = runCutMarks(run(alone), alone, s.d.doc.parts[id])
      expect(ra).toEqual({ kind: 'mark', planId: alone.id, units: ['facing1', 'pocket1'] })
      await s.run('design.part.update', {
        partId: id,
        alreadyCut: ['facing1', 'pocket1'],
        cutByRun: alone.id,
      })
      expect(marksOf(id)).toEqual(got)
    }
    // design.part.update takes a plan of several parts' run for its second part too
    await s.run('design.part.update', { partId: s.lid, alreadyCut: ['pocket1'], cutByRun: both })
    expect(s.d.doc.parts[s.lid]!.alreadyCutMarks!['pocket1']).toMatchObject({ by: 'run' })
  }, 240_000)

  it('a design change of a part or of its neighbour makes the plan follow', async () => {
    const s = await sheet(10)
    const together = await created(s, { partId: s.partId })
    const alone = await created(s, { partId: s.partId, parts: [s.partId] })
    await s.run('design.part.update', {
      partId: s.lid,
      frame: { size: ['40', '40'], at: ['56', '10'] },
    })
    await s.run('project.apply', {})
    // the draft plans followed: the Lid's new frame is in both
    expect(s.plan(together).design.parts![1]!.taken.frame!.at![0].source).toBe('56')
    expect(s.plan(alone).design.others![0]!.frame!.at![0].source).toBe('56')
  }, 240_000)

  it('UXP13: every operation leads to its own part’s design item and back, by id', async () => {
    const s = await sheet(10, true)
    const planId = await s.create({ parts: [s.partId, s.lid], machineLibraryItemId: s.machineId })
    const p = s.plan(planId)
    const back = new Map([s.partId, s.lid].map((id) => [id, planOperationsByDesign(p, id)]))
    const seen = new Set<string>()
    for (const o of p.setups.flatMap((x) => x.operations))
      for (const id of o.designOperationIds) {
        const item = designItemOf(s.d.doc, p, id)!
        const op = s.d.doc.parts[item.partId]!.operations.find((x) => x.id === item.id)!
        // the merged part's copy of it is named after the same part
        const copy = p.design.part.operations.find((x) => x.id === id)!
        expect(copy.kind).toBe(op.kind)
        expect(back.get(item.partId)!.get(op.id)).toBe(o.id)
        seen.add(`${item.partId} ${item.id}`)
      }
    // both parts have a pocket1: each is its own
    expect(seen).toContain(`${s.partId} pocket1`)
    expect(seen).toContain(`${s.lid} pocket1`)
    expect(designItemOf(s.d.doc, p, 'pocket99')).toBeUndefined()
  })

  it('a plan-only edit and a switch-off in a plan of several parts', async () => {
    const s = await sheet(10)
    const planId = await created(s, { partId: s.partId })
    await s.run('plan.status.set', { planId, status: 'settledDesign' })
    const lidPocket = `pocket${1 + PART_ID_STEP}`
    await s.run('plan.design.operation.update', { planId, operationId: lidPocket, depth: '4' })
    const op = s.plan(planId).design.part.operations.find((o) => o.id === lidPocket)!
    expect((op as { depth: { source: string } }).depth.source).toBe('4')
    // Bracket's pocket unchanged; switched off for this plan, the Lid's still planned
    await s.run('plan.update', { planId, disabled: ['pocket1'] })
    const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
    const planned = loaded.operations.flatMap((o) => o.designOperationIds)
    expect(planned).not.toContain('pocket1')
    expect(planned).toContain(lidPocket)
  }, 120_000)

  it('DF916: a plan-only edit of a plan of several parts reads and writes in the part frame and ids', async () => {
    const s = await sheet(10)
    const planId = await created(s, { partId: s.partId })
    await s.run('plan.status.set', { planId, status: 'settledDesign' })
    const lidPocket = `pocket${1 + PART_ID_STEP}`
    type View = { part: string; operation: { id: string; name: string; on: string } }
    const views = () =>
      (s.query('plan.get', { planId }) as { partOperations: Record<string, View> }).partOperations
    const centre = (o: unknown) =>
      (o as { shape: { center: { exact: unknown }[] } }).shape.center.map((q) => q.exact)
    const exact = (n: number) => ({ num: String(n), den: '1' })
    // read: the Lid's pocket in its own frame (5, 20), ids and name, as the design has it
    const before = views()[lidPocket]!
    expect(before.part).toBe(s.lid)
    expect(before.operation).toEqual(s.d.doc.parts[s.lid]!.operations[1])
    expect(before.operation.id).toBe('pocket1')
    // write: its centre in the frame, a reference by the Lid's own ids, a name without the part
    await s.run('plan.design.operation.update', {
      planId,
      operationId: lidPocket,
      on: 'facing1.floor',
      name: 'Slot',
      shape: {
        kind: 'rectangle',
        center: ['8', '20'],
        length: '10',
        width: '12',
        cornerRadius: '4',
      },
    })
    const merged = s.plan(planId).design.part.operations.find((o) => o.id === lidPocket)!
    // the Lid's frame is at [55, 10] on the stock: the merged part holds stock coordinates
    expect(centre(merged)).toEqual([exact(63), exact(30)])
    expect((merged as { on: string }).on).toBe(`facing${1 + PART_ID_STEP}.floor`)
    expect(merged.name).toBe('Slot · Lid')
    const after = views()[lidPocket]!
    expect(centre(after.operation)).toEqual([exact(8), exact(20)])
    expect(after.operation).toMatchObject({ id: 'pocket1', name: 'Slot', on: 'facing1.floor' })
    // the Bracket's pocket is untouched and still its copy as taken
    expect(views()['pocket1']!.operation).toEqual(s.d.doc.parts[s.partId]!.operations[1])
    // a whole-face facing stays one in its part (the merged part faces the Lid's frame)
    const lidFacing = `facing${1 + PART_ID_STEP}`
    await s.run('plan.design.operation.update', { planId, operationId: lidFacing, depth: '0.7' })
    expect(s.plan(planId).design.part.operations.find((o) => o.id === lidFacing)).toHaveProperty(
      'region',
    )
    expect(views()[lidFacing]!.operation).toEqual({
      ...s.d.doc.parts[s.lid]!.operations[0],
      depth: expect.objectContaining({ source: '0.7' }),
    })
    // Revert gives the design's operation back
    const planOp = s
      .plan(planId)
      .setups.flatMap((x) => x.operations)
      .find((o) => o.designOperationIds.includes(lidPocket))!
    await s.run('plan.design.operation.revert', { planId, planOperationId: planOp.id })
    expect(views()[lidPocket]!.operation).toEqual(before.operation)
  }, 120_000)

  it('DF937: a run of a plan of several parts marks the plan-only edits as cut, as a plan of the part alone does', async () => {
    const s = await sheet(10)
    const run = (plan: PlanDTO): LastRun => ({
      jobId: 'j',
      planId: plan.id,
      setupId: plan.setups[0]!.id,
      outcome: 'done',
      planHash: runPlanHash(plan, plan.setups[0]!.id),
      finished: machiningDTO(plan).setups[0]!.operations.map((o) => o.id),
      real: true,
    })
    const edit = { center: ['8', '20'], length: '10', width: '12', cornerRadius: '4' }
    const lidMark = async (planId: string, operationId: string) => {
      await s.run('plan.status.set', { planId, status: 'settledDesign' })
      await s.run('plan.design.operation.update', {
        planId,
        operationId,
        depth: '4',
        shape: { kind: 'rectangle', ...edit },
      })
      const p = s.plan(planId)
      const r = runCutMarks(run(p), p, s.d.doc.parts[s.lid], undefined, true, s.d.doc.parts)
      expect(r.kind).toBe('mark')
      const { marks } = runMarkUpdates(p, s.d.doc.parts, r.kind === 'mark' ? r.units : [])
      await s.run('design.cutMarks.update', { marks, cutByRun: planId })
      const { at: _, ...mark } = s.d.doc.parts[s.lid]!.alreadyCutMarks!['pocket1']!
      await s.run('design.part.update', { partId: s.partId, alreadyCut: [] })
      await s.run('design.part.update', { partId: s.lid, alreadyCut: [] })
      await s.run('project.apply', {})
      return mark
    }
    const together = await lidMark(
      await created(s, { partId: s.partId }),
      `pocket${1 + PART_ID_STEP}`,
    )
    // the as-cut pocket is the edited one, in the Lid's frame and ids
    const asCut = together.asCut!.find((o) => o.id === 'pocket1')!
    expect((asCut as { shape: { center: { source: string }[] } }).shape.center[0]!.source).toBe('8')
    expect((asCut as { depth: { source: string } }).depth.source).toBe('4')
    // the oracle: the Lid planned alone with the same plan-only edit, run and marked
    const alone = await lidMark(await created(s, { partId: s.lid, parts: [s.lid] }), 'pocket1')
    expect(together).toEqual(alone)
  }, 240_000)

  it('refuses parts of another stock and repeated parts', async () => {
    const s = await sheet(10)
    const stock = s.d.doc.snapshots[s.part().stock]!.libraryItemId!
    const { partId: own } = (await s.run('design.part.add', {
      name: 'Other',
      stockLibraryItemId: stock,
    })) as { partId: string }
    await s.failWith('plan.create', { partId: s.partId, parts: [s.partId, own] }, 'input.malformed')
    await s.failWith('plan.create', { partId: s.partId, parts: [s.lid, s.lid] }, 'input.malformed')
    // a part on its own stock plans alone, without parts or others
    const planId = await created(s, { partId: own })
    expect(s.plan(planId).design.parts).toBeUndefined()
    expect(s.plan(planId).design.others).toBeUndefined()
  }, 120_000)

  it('renames every id a part owns, wherever it stands', () => {
    const dto = {
      id: 'p',
      name: 'P',
      stock: 's',
      disabled: ['clones1'],
      operations: [
        { id: 'pocket2', name: 'Pocket 2', on: 'facing1.floor' },
        { id: 'clones1_3_pocket2', name: 'x', featureId: 'clones1', featureRole: '3_pocket2' },
      ],
      features: [{ id: 'clones1', name: 'Clones 1', kind: 'clones' }],
      shapes: [{ id: 'shape3', name: 'Shape pocket2' }],
    } as never
    const out = renamePartIds(dto, 20000) as unknown as PlanDTO['design']['part']
    expect(out.operations.map((o) => o.id)).toEqual(['pocket20002', 'clones20001_3_pocket20002'])
    expect((out.operations[0] as { on: string }).on).toBe('facing1.floor')
    expect((out.operations[1] as { featureRole: string }).featureRole).toBe('3_pocket20002')
    expect(out.disabled).toEqual(['clones20001'])
    // names are not ids
    expect(out.shapes?.[0]).toEqual({ id: 'shape20003', name: 'Shape pocket2' })
  })
})

function partOf(plan: PlanDTO, id: string): string {
  const parts = plan.design.parts!
  return parts[Math.floor(Number(/\d+/.exec(id)![0]) / PART_ID_STEP)]!.id
}
