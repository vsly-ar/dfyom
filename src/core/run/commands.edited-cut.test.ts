// @module-tag heavy
// An operation changed after the last run cut it (hardening DF1629): it does not read as finished,
// and a start past it waits for the operator's word. Through the run commands, on a virtual
// machine and a loopback serial connection.
// Doc: docs/modes/run-operations.md#a-finished-operation-changed-since-df1629
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, setup, ui, waitFor } from './commands.fixture'
import {
  check,
  connect,
  finish,
  begin,
  kept,
  part,
  run,
  waits,
  zRight,
} from './commands.run.fixture'
import type { T } from './commands.run.fixture'
import type { ResumePoint } from './recovery'

afterEach(closeClients)

/** Two pockets apart and a hole beside them: none counts on another. */
const apart = () =>
  setup({
    region2d: true,
    client: kept().client,
    serial: (settings) => ({ emulator: { settings }, timeScale: 50 }),
    part: async (s) => {
      for (const [x, size] of [
        ['25', '20'],
        ['70', '24'],
      ])
        await s.run('design.pocket.add', {
          partId: s.partId,
          shape: { kind: 'rectangle', center: [x, '30'], length: size, width: '24' },
          depth: '3',
        })
    },
  })

const ops = (t: T, planId = t.planId) =>
  t.s
    .plan(planId)
    .setups.at(-1)!
    .operations.map((o) => o.id)
const setupOf = (t: T) => t.s.plan(t.planId).setups.at(-1)!.id

/** Runs until the tool cuts inside `id`, and stops there. */
async function stopIn(t: T, id: string) {
  const r = await begin(t, {})
  const inside = () => {
    const o = t.status().job?.operation
    return o?.id === id && o.phase === 'running'
  }
  while (!inside()) {
    expect(await waitFor(() => r.over() || inside() || waits(t))).toBe(true)
    expect(r.over()).toBe(false)
    if (!waits(t)) continue
    expectOk(await t.run('run.job.continue', zRight(t), ui))
    await waitFor(() => !waits(t))
  }
  expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
  await r.result
  expect(await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')).toBe(
    true,
  )
}

const changed = async (t: T, planId = t.planId) =>
  (
    expectOk(await t.d.queryAsync('run.operations.changed', { planId, setupId: setupOf(t) }, ui))
      .value as { operationIds: string[] }
  ).operationIds
const warned = async (t: T, args: object) =>
  (
    expectOk(await t.run('run.job.check', { planId: t.planId, ...args }, ui)) as {
      warnings?: { rule?: string; planOperationId?: string }[]
    }
  ).warnings
    ?.filter((w) => w.rule === 'cutEdited')
    .map((w) => w.planOperationId) ?? []
const deepen = async (t: T, operationId: string, depth: string) => {
  expectOk(await t.run('design.pocket.update', { partId: t.s.partId, operationId, depth }, ui))
  expectOk(await t.run('project.apply', {}, ui))
}

describe('an operation changed after it was cut (DF1629)', () => {
  it('made deeper after a stop later on: named, and a start past it waits for the word', async () => {
    const t = await apart()
    await connect(t, 'virtual', true)
    const [first, second] = ops(t)
    await stopIn(t, second!)
    const at = { from: second, piece: 'same' }
    expect(await changed(t)).toEqual([])
    expect(await warned(t, at)).toEqual([])

    await deepen(t, 'pocket1', '5')
    expect(await changed(t)).toEqual([first])
    expect(await warned(t, at)).toEqual([first])
    // at the operation itself, or from the beginning, it is cut again
    expect(await warned(t, { from: first, piece: 'same' })).toEqual([])
    expect(await warned(t, {})).toEqual([])
    const refused = await begin(t, at)
    const e = expectErrCode((await refused.result) as never, 'run.state')
    expect(e.issues[0]).toMatchObject({ path: ['piece'], rule: 'cutEdited' })
    // the operator's word
    expect(await warned(t, { ...at, piece: 'cut' })).toEqual([])
    expectOk(await finish(t, await begin(t, { ...at, piece: 'cut' })))
    expect(await changed(t)).toEqual([])
  })

  it('a start at a line past it waits for the word too, one before it does not', async () => {
    const t = await apart()
    await connect(t, 'virtual', true)
    const [first, second] = ops(t)
    await stopIn(t, second!)
    await deepen(t, 'pocket1', '5')
    const v = expectOk(await check(t, { program: true, piece: 'same' })) as {
      program: { points: ResumePoint[] }
    }
    const lines = v.program.points.filter((p) => p.kind === 'operation').map((p) => p.line)
    const at = { fromLine: lines.at(-1), piece: 'same' }
    expect(await warned(t, at)).toEqual([first])
    const refused = await begin(t, at)
    const e = expectErrCode((await refused.result) as never, 'run.state')
    expect(e.issues[0]).toMatchObject({ path: ['piece'], rule: 'cutEdited' })
    expect(await warned(t, { fromLine: lines[0], piece: 'same' })).toEqual([])
    expect(await warned(t, { ...at, piece: 'cut' })).toEqual([])
    expectOk(await finish(t, await begin(t, { ...at, piece: 'cut' })))
  })

  it('names only what changed, and nothing once it is as it was cut', async () => {
    const t = await apart()
    await connect(t, 'virtual', true)
    const [first, second] = ops(t)
    await stopIn(t, second!)
    const at = { from: second, piece: 'same' }
    await deepen(t, 'pocket1', '5')
    expect(await changed(t)).toEqual([first])
    await deepen(t, 'pocket1', '3')
    expect(await changed(t)).toEqual([])
    // the design changed, this operation did not
    await deepen(t, 'pocket2', '4')
    expect(await changed(t)).toEqual([])
    expect(await warned(t, at)).toEqual([])
  })

  it('changed after a run finished in full', async () => {
    const t = await apart()
    await connect(t, 'virtual', true)
    const [first, second] = ops(t)
    expectOk(await run(t))
    expect(await changed(t)).toEqual([])
    await deepen(t, 'pocket1', '5')
    expect(await changed(t)).toEqual([first])
    expect(await warned(t, { from: second })).toEqual([first])
    expect(await warned(t, {})).toEqual([])
  })

  it('a start refused for it says that it changed', async () => {
    const t = await part(undefined, true)
    await connect(t, 'virtual', true)
    const [facing, , drilling] = ops(t)
    await stopIn(t, drilling!)
    const { id } = t.d.doc.parts[t.s.partId]!.operations[0]!
    expectOk(
      await t.run('design.facing.update', { partId: t.s.partId, operationId: id, depth: '2' }, ui),
    )
    expectOk(await t.run('project.apply', {}, ui))
    // what stands on its floor starts lower too
    expect((await changed(t))[0]).toBe(facing)
    const at = { planId: t.planId, from: drilling, piece: 'same' }
    const e = (await t.run('run.job.check', at, ui)).unwrapErr()
    expect(e.message).toContain('Changed after the last run cut it: Facing 1')
  })

  it('real machine: a duplicate of the plan with the pocket deeper', async () => {
    const t = await apart()
    await connect(t, 'serial')
    const [first, second] = ops(t)
    const setupId = setupOf(t)
    await stopIn(t, second!)
    await deepen(t, 'pocket1', '5')
    const { planId } = expectOk(await t.run('plan.duplicate', { planId: t.planId }, ui)) as {
      planId: string
    }
    expectOk(await t.run('plan.rebuild', { planId }, ui))
    for (const status of ['settledDesign', 'finalized'])
      expectOk(await t.run('plan.status.set', { planId, status }, ui))
    expect(await changed(t, planId)).toEqual([first])
    const r = await begin(t, { planId, setupId, from: second, piece: 'same' })
    const e = expectErrCode((await r.result) as never, 'run.state')
    expect(e.issues[0]).toMatchObject({ rule: 'cutEdited' })
  })
})
