// @module-tag heavy
// Hardening DF968: a run stopped in a roughing pass of its own tool, then resumed there, through
// the run commands on the emulator: it waits at the rougher, then cuts the roughing before the
// finishing cut. Doc: docs/modes/run-layout.md#tools-of-the-setup-df972
import { afterEach, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { libraryInput } from '../library/library.fixture'
import { addRoughPass, flat6, planSetup } from '../plan/plan.fixture'
import { closeClients, setup, waitFor } from './commands.fixture'

afterEach(closeClients)

describe('a resume at a roughing pass with its own tool (DF968)', () => {
  it('names the pass it stopped in, waits at the rougher and roughs again', async () => {
    const s = await planSetup({ part: false })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '40',
        width: '30',
        cornerRadius: '4',
      },
      depth: '4',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const at = s.plan(planId).setups.at(-1)!
    const pocket = at.operations[0]!.id
    const { id: tool } = (await s.run('library.tool.add', {
      values: libraryInput({ ...flat6(), name: 'Rougher' }),
    })) as { id: string }
    const pass = await addRoughPass(s, planId, [pocket])
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket,
      passes: [{ id: pass, tool }],
    })
    const rough = `${pocket}_rough`
    const t = await setup({ region2d: true, made: { s, planId, machineId: s.machineId } })
    expectOk(await t.open({ prepare: true, timeScale: 50 }))
    /** Runs until the roughing cuts and stops there: the waits before it and the tool it cut with. */
    const start = async (args: object) => {
      const { jobId, result } = await t.job('run.job.start', { planId, setupId: at.id, ...args })
      const waits: string[] = []
      for (;;) {
        const job = () => t.status().job
        const waiting = () => ['toolChange', 'programPause'].includes(job()?.phase ?? '')
        const cutting = () => (job()?.operation?.progress ?? 0) > 0.05
        expect(await waitFor(() => waiting() || cutting())).toBe(true)
        if (cutting()) break
        const { phase, line, toolChange, pause } = job()!
        waits.push(phase === 'toolChange' ? `T${String(toolChange!.n)} ${toolChange!.name}` : phase)
        expectOk(
          await t.run('run.job.continue', {
            jobId,
            ...(phase === 'toolChange' ? { toolChange: toolChange!.n } : { pause: pause! }),
          }),
        )
        // the next wait may follow at once: the same one is over when its phase or line changes
        expect(await waitFor(() => job()?.phase !== phase || job()?.line !== line)).toBe(true)
      }
      const { id, tool: used } = t.status().job!.operation!
      expectOk(await t.run('job.abort', { jobId }))
      await result
      expect(await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')).toBe(
        true,
      )
      return { waits, id, used }
    }
    const rougher = { n: 1, name: expect.stringContaining('Rougher') as string }
    expect(await start({})).toMatchObject({ id: rough, used: rougher })
    expect(t.status().lastRun).toMatchObject({ outcome: 'stopped', planOperationId: rough })
    const again = await start({ from: rough, piece: 'same' })
    expect(again).toMatchObject({ id: rough, used: rougher })
    expect(again.waits[0]).toMatch(/^T1 Rougher/)
  })
})
