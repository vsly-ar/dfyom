// @module-tag heavy
// "Z0 confirmed" (DF1675) through the run commands and the machine client: one test per event that
// clears it, what keeps it, and that it outlives neither a connection nor the app. The values and
// actions one by one: z-confirmed.test.ts. Doc: docs/modes/run.md#z0-confirmed-df1675
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { setupTools } from '../plan/program-tools'
import { loadPlanDTO } from '../plan/plan'
import { agent, closeClients, region2d, ui, waitFor } from './commands.fixture'
import {
  begin,
  connect,
  connectAgain,
  finish,
  home,
  kept,
  moving,
  part,
  waits,
  type Run,
  type Target,
  type T,
} from './commands.run.fixture'
import { loopbackSerialNumber } from './grbl/loopback.fixture'
import type { MachineAction } from './host/protocol'
import { spindleToolKey, type SpindleRecord } from './spindle-tool'
import { followPlans } from './z-confirmed'

afterEach(closeClients)

const FILE = '/files/plain.nc'
const FILES = new Map([[FILE, 'G21 G90\nG0 Z5\nG1 X1 F600\nM30\n']])

const setupOf = (t: T) => t.s.plan(t.planId).setups.at(-1)!
/** The setup's first tool as it sits in the spindle. */
function firstTool(t: T) {
  const plan = t.s.plan(t.planId)
  const tools = setupTools(expectOk(loadPlanDTO(plan, 'mm', 'test')), setupOf(t), region2d)
  if (tools === 'leg') throw new Error('a milled setup')
  const { toolId, stickout, tool } = tools[0]!
  const copy = plan.snapshots.find((s) => s.id === toolId)!
  return { key: spindleToolKey(copy, [stickout!]), name: tool.name }
}

/** Connected, homed, zeroed, the setup's first tool known to be in the spindle. */
async function ready(
  o: {
    target?: Target
    two?: boolean
    bottom?: boolean
    tool?: false
    draft?: true
    on?: { record?: SpindleRecord }
  } = {},
): Promise<T> {
  const k = kept()
  const on = o.on ?? {}
  const spindleTool = {
    recall: () => Promise.resolve(on.record),
    save: (r: SpindleRecord) => void (on.record = r),
  }
  const t = await part(
    { ...k, client: { ...k.client, spindleTool } as typeof k.client },
    o.two === true,
    o.bottom === true,
    false,
    FILES,
  )
  followPlans(t.d, t.client)
  if (o.target === 'virtual') {
    await connect(t, 'virtual')
    expectOk(await finish(t, await begin(t, {})))
    return t
  }
  await connect(t, 'serial', o.draft)
  if (o.tool === false) return t
  // known from the connection before
  expectOk(await t.client.disconnect())
  on.record = {
    format: 1,
    machine: { id: `library:${t.s.machineId}`, link: `usb:${loopbackSerialNumber(0)}` },
    tool: firstTool(t),
    at: '2026-12-30T00:00:00.000Z',
  }
  await connectAgain(t)
  return t
}

const seen = (t: T) => ({
  planId: t.planId,
  setupId: setupOf(t).id,
  tool: t.status().toolInSpindle?.tool?.key ?? 'none',
  workZero: t.status().workZero,
})
const confirm = (t: T, over: object = {}, source = ui) =>
  t.run('run.workZero.confirm', { ...seen(t), ...over }, source)
const stands = (t: T) => t.status().zConfirmed !== undefined
async function confirmed(o: Parameters<typeof ready>[0] = {}): Promise<T> {
  const t = await ready(o)
  expect(stands(t)).toBe(false)
  expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
  expectOk(await confirm(t))
  expect(t.status().zConfirmed).toEqual({
    tool: t.status().toolInSpindle!.tool,
    planId: t.planId,
    setupId: setupOf(t).id,
  })
  return t
}
const idle = (t: T) =>
  waitFor(() => t.status().state === 'Idle' && t.status().job === undefined).then((ok) =>
    expect(ok).toBe(true),
  )
const port = (t: T) => t.serial!.opened.at(-1)!
const job = async (t: T, name: string, args: object) => {
  const { jobId } = expectOk(await t.run(name, args, ui)) as { jobId: string }
  return t.d.job(jobId).unwrap().result
}
const zeroZ = (t: T, z: number) => t.run('run.workZero.set', { axes: ['z'], values: [0, 0, z] }, ui)

/** To the wait for the second tool, through the spindle's pauses. */
async function toolWait(t: T, r: Run): Promise<void> {
  for (;;) {
    expect(await waitFor(() => waits(t) || r.over())).toBe(true)
    expect(r.over()).toBe(false)
    if (t.status().job?.phase === 'toolChange') break
    expect(stands(t)).toBe(true)
    expectOk(await t.run('run.job.continue', {}, ui))
    await waitFor(() => !waits(t))
  }
  expect(t.status().job?.toolChange?.n).toBe(2)
  await waitFor(() => t.status().state === 'Idle')
}

describe('what keeps it', () => {
  it('a jog, the spindle, overrides, a hold, a clean Stop and the end of a run of its plan', async () => {
    const t = await confirmed()
    const up = t.status().mpos[2] + 1
    expectOk(await t.client.machine({ kind: 'jog', by: [0, 0, 1], feed: 1000 }))
    // at its end: answered before a report shows it, the state still reads Idle from before it
    expect(await waitFor(() => t.status().mpos[2] > up - 0.01)).toBe(true)
    await idle(t)
    expectOk(await t.client.machine({ kind: 'overrideTo', which: 'feed', percent: 90 }))
    expect(stands(t)).toBe(true)

    // its tool is in: the run starts without a wait
    const r = await begin(t, { piece: 'same' })
    expect(await moving(t)).toBe(true)
    expect(stands(t)).toBe(true)
    expectOk(await t.run('job.pause', { jobId: r.jobId }, ui))
    expect(await waitFor(() => t.status().state.startsWith('Hold'))).toBe(true)
    expect(stands(t)).toBe(true)
    expectOk(await t.run('job.resume', { jobId: r.jobId }, ui))
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
    await idle(t)
    expect(stands(t)).toBe(true)

    expectOk(await finish(t, await begin(t, { piece: 'same' })))
    expect(stands(t)).toBe(true)
  })

  it('it replaces no question: a run asks the same with and without it', async () => {
    const t = await ready()
    const check = () => t.run('run.job.check', { planId: t.planId }, ui)
    const before = expectOk(await check())
    expectOk(await confirm(t))
    expect(expectOk(await check())).toEqual(before)
  })
})

describe('the tool', () => {
  it('a tool-change wait begins; confirmed there for the tool asked for, it goes on with it', async () => {
    const t = await confirmed({ two: true })
    const r = await begin(t, { piece: 'same' })
    await toolWait(t, r)
    expect(stands(t)).toBe(false)
    const asked = { tool: spindleKeyOf(t, 1) }
    // not set for this tool yet
    const early = expectErrCode(await confirm(t, asked), 'run.state')
    expect(early.issues[0]?.rule).toBe('zeroUnset')
    expectOk(await zeroZ(t, t.status().wpos[2]))
    expect(await waitFor(() => t.status().job?.zUnset === undefined)).toBe(true)
    expectOk(await confirm(t, asked))
    expect(t.status().zConfirmed?.tool.key).toBe(asked.tool)
    expectOk(await t.run('run.job.continue', {}, ui))
    expect(await waitFor(() => t.status().toolInSpindle?.tool?.key === asked.tool)).toBe(true)
    expect(stands(t)).toBe(true)
    expectOk(await finish(t, r))
    expect(stands(t)).toBe(true)
  })

  it('a wait that ends by Stop leaves the tool, and so Z0, not known', async () => {
    const t = await confirmed({ two: true })
    const r = await begin(t, { piece: 'same' })
    await toolWait(t, r)
    expectOk(await zeroZ(t, t.status().wpos[2]))
    expect(await waitFor(() => t.status().job?.zUnset === undefined)).toBe(true)
    expectOk(await confirm(t, { tool: spindleKeyOf(t, 1) }))
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
    await idle(t)
    expect(t.status().toolInSpindle).toEqual({})
    expect(stands(t)).toBe(false)
  })

  it('the laser head: a move of its beam and its settings', async () => {
    const t = await confirmed()
    await t.client.machine({ kind: 'laserMove', from: [0, 0, 0], steps: [] } as never)
    expect(stands(t)).toBe(false)
    expectOk(await confirm(t))
    await t.client.headRestore(false)
    expect(stands(t)).toBe(false)
  })
})

/** The key of the setup's `i`-th tool. */
function spindleKeyOf(t: T, i: number): string {
  const plan = t.s.plan(t.planId)
  const tools = setupTools(expectOk(loadPlanDTO(plan, 'mm', 'test')), setupOf(t), region2d)
  if (tools === 'leg') throw new Error('a milled setup')
  const { toolId, stickout } = tools[i]!
  return spindleToolKey(
    plan.snapshots.find((s) => s.id === toolId)!,
    [stickout!],
  )
}

describe('homing and position', () => {
  it.each([
    ['all axes', {}],
    ['one axis', { axis: 'Z' }],
  ])('homing starts: %s', async (_n, args) => {
    const t = await confirmed()
    // cleared as it starts, whatever becomes of it
    const going = t.client.machine({ kind: 'home', ...args } as MachineAction)
    expect(stands(t)).toBe(false)
    await going
    await idle(t)
    expect(stands(t)).toBe(false)
  })

  it('the position is lost: the homing forgotten', async () => {
    const t = await confirmed()
    expectOk(await t.client.machine({ kind: 'forgetHoming' }))
    expect(stands(t)).toBe(false)
    expect(await waitFor(() => !t.status().homed)).toBe(true)
    await home(t)
    // homed again at the same place, with the same zero: nobody has looked
    expect(stands(t)).toBe(false)
  })
})

describe('the zero', () => {
  it('any write to G54, also of the same Z, and of X or Y alone', async () => {
    const t = await confirmed()
    const g54 = t.status().workZero
    expectOk(await zeroZ(t, t.status().wpos[2]))
    expect(t.status().workZero).toEqual(g54)
    expect(stands(t)).toBe(false)
    expectOk(await confirm(t))
    expect(stands(t)).toBe(true)
    expectOk(await t.run('run.workZero.set', { axes: ['x'] }, ui))
    expect(stands(t)).toBe(false)
  })

  it('a probe and the tool setter', async () => {
    const t = await confirmed()
    await job(t, 'run.machine.probeZ', { plateThickness: 1, maxTravel: 1 })
    expect(stands(t)).toBe(false)
    const again = await confirmed()
    await again.client.machine({ kind: 'probeSetter', step: 'clear' } as MachineAction)
    expect(stands(again)).toBe(false)
  })

  it.each(['G10 L20 P1 Z0', 'G92 Z0', 'G43.1 Z1', 'G55', 'G10 L2 P1 Z-30', 'T2'])(
    'the console: %s',
    async (line) => {
      const t = await confirmed()
      expectOk(await t.client.machine({ kind: 'console', line: '$$' }))
      expect(stands(t)).toBe(true)
      await t.client.machine({ kind: 'console', line })
      expect(stands(t)).toBe(false)
    },
  )

  it('G54 written by a pendant or another sender, which DFYOM only sees in the reports', async () => {
    const t = await confirmed()
    port(t).pendant('G10 L20 P1 Z0')
    expect(await waitFor(() => !stands(t))).toBe(true)
  })
})

describe('the reference', () => {
  it('a change of the plan, of its Z reference too, and an undo does not bring it back', async () => {
    const t = await ready({ draft: true })
    expectOk(await confirm(t))
    const op = setupOf(t).operations[0]!
    const { zConfirmed } = t.status()
    expect(zConfirmed).toBeDefined()
    expectOk(
      await t.run(
        'plan.operation.update',
        { planId: t.planId, planOperationId: op.id, zRef: { surface: 'stock.top', at: [20, 20] } },
        ui,
      ),
    )
    expect(stands(t)).toBe(false)
    expectOk(await t.run('history.undo', {}, ui))
    expect(stands(t)).toBe(false)
  })

  it('another setup, a new piece', async () => {
    const t = await confirmed({ bottom: true })
    const other = t.s.plan(t.planId).setups[0]!
    expect(other.id).not.toBe(setupOf(t).id)
    // whatever becomes of the start
    await t.run('run.job.start', { planId: t.planId, setupId: other.id }, ui).then(async (r) => {
      if (r.isErr()) return
      const { jobId } = r.unwrap() as { jobId: string }
      await waitFor(() => t.status().job !== undefined)
      expect(stands(t)).toBe(false)
      await t.run('job.abort', { jobId }, ui)
      await t.d.job(jobId).unwrap().result
    })
    await idle(t)
    expect(stands(t)).toBe(false)
    const n = await confirmed()
    const r = await begin(n, { piece: 'new' })
    expect(await waitFor(() => n.status().job !== undefined || r.over())).toBe(true)
    expect(stands(n)).toBe(false)
  })

  it('the simulated stock turned over', async () => {
    const t = await confirmed()
    await t.client.machine({ kind: 'simStock', turn: 'x180' } as unknown as MachineAction)
    expect(stands(t)).toBe(false)
  })
})

describe('the connection', () => {
  it('an alarm; unlocked, it is not back', async () => {
    const t = await confirmed()
    port(t).emulator.triggerHardLimit()
    expect(await waitFor(() => t.status().alarm !== undefined)).toBe(true)
    expect(stands(t)).toBe(false)
    await t.client.machine({ kind: 'resetUnlock' })
    await waitFor(() => t.status().state === 'Idle')
    expect(stands(t)).toBe(false)
  })

  it('Reset, and a controller that restarts by itself', async () => {
    const t = await confirmed()
    expectOk(await t.client.machine({ kind: 'reset' }))
    expect(stands(t)).toBe(false)
    const again = await confirmed()
    port(again).emulator.powerCycle()
    await again.client.machine({ kind: 'jog', by: [0, 0, 1], feed: 1000 })
    expect(await waitFor(() => !stands(again))).toBe(true)
  })

  it('"The machine lost power"', async () => {
    const t = await confirmed()
    expectOk(await t.client.markMachinePowerLost())
    expect(stands(t)).toBe(false)
  })

  it('it never survives a disconnect and a connect, with everything else as it was', async () => {
    const t = await confirmed()
    const { tool, workZero } = seen(t)
    expectOk(await t.client.disconnect())
    expect(stands(t)).toBe(false)
    await connectAgain(t)
    await idle(t)
    expect(seen(t)).toMatchObject({ tool, workZero })
    expect(stands(t)).toBe(false)
  })

  it('it never survives a lost connection', async () => {
    const t = await confirmed()
    port(t).unplug()
    expect(await waitFor(() => t.status().connection.state === 'closed')).toBe(true)
    expect(stands(t)).toBe(false)
    port(t).replug()
    await connectAgain(t)
    expect(stands(t)).toBe(false)
  })

  it('it never survives a restart of the app: another client, the same machine and tool record', async () => {
    const on: { record?: SpindleRecord } = {}
    const t = await confirmed({ on })
    const { tool } = seen(t)
    t.client.close()
    // the tool is on record, Z0 is not
    expect(on.record?.tool?.key).toBe(tool)
    const restarted = await ready({ on })
    expect(restarted.status().toolInSpindle?.tool?.key).toBe(tool)
    expect(stands(restarted)).toBe(false)
  })
})

describe('a program of unknown effect, and by hand', () => {
  it('a gCode file, from its start', async () => {
    const t = await confirmed()
    const r = await begin(t, { file: FILE })
    expect(await waitFor(() => r.over() || t.status().job !== undefined)).toBe(true)
    expect(stands(t)).toBe(false)
    await finish(t, r)
    expect(stands(t)).toBe(false)
  })

  it('taken back by hand', async () => {
    const t = await confirmed()
    expectOk(await t.run('run.workZero.unconfirm', {}, ui))
    expect(stands(t)).toBe(false)
  })
})

describe('who and when', () => {
  it('a real machine: the window only; the tool must be known', async () => {
    const t = await ready({ tool: false })
    const r = expectErrCode(await confirm(t), 'run.state')
    expect(r.issues[0]?.rule).toBe('toolUnknown')
    const k = await ready()
    expectErrCode(await confirm(k, {}, agent), 'permission.denied')
    expect(stands(k)).toBe(false)
  })

  it('what the window showed is not live any more: refused', async () => {
    const t = await ready()
    const old = seen(t)
    expectOk(await zeroZ(t, 3))
    const r = expectErrCode(await t.run('run.workZero.confirm', old, ui), 'run.state')
    expect(r.issues[0]?.rule).toBe('changed')
  })

  it('the virtual machine the same', async () => {
    const t = await confirmed({ target: 'virtual' })
    expectOk(await t.run('run.simulation.stock', { reset: true }, ui))
    expect(stands(t)).toBe(false)
  })
})
