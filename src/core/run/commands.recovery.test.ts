// @module-tag heavy
// Run commands with an in-process machine host (real timers, time scale max): stop and start
// next (DF226 RO4) and resume a stopped operation (DF226 RO5).
// One file of the commands*.test.ts family (split by topic so they spread over the workers,
// proposal-test-tiers TT3; harness commands.fixture.ts).
// Spec: docs/modes/run-v0.1.md#commands-and-queries, #run-job, #testing (Commands)
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { prepareGcodeFile } from './gcode-file'
import { resumePoints, scanProgram, stopResumePoint, type ResumePoint } from './recovery'
import type { RecordEntry } from './operation-record'
import type { RunStatus } from './service'
import { fs, ui, closeClients, waitFor, setup, unfacedPart } from './commands.fixture'

afterEach(closeClients)

describe('run commands', () => {
  describe('stop and start next (DF226 RO4)', () => {
    type T = Awaited<ReturnType<typeof setup>>
    type Job = NonNullable<RunStatus['job']>
    /**
     * Continues every wait until the job ends or `stopWhen` holds; then Run's "Stop and start
     * next": `before` (the confirmation's check), `run.job.skip`, `job.abort`, the job's end.
     */
    const drive = async (
      t: T,
      jobId: string,
      result: Promise<unknown>,
      opts: {
        stopWhen?: (j: Job) => boolean
        before?: (j: Job) => Promise<void>
        afterAbort?: () => Promise<void>
        waits?: Job[]
      } = {},
    ): Promise<'done' | 'stopped'> => {
      let finished = false
      void result.then(() => (finished = true))
      for (;;) {
        const hit = await waitFor(() => {
          const j = t.status().job
          return (
            finished ||
            j?.phase === 'toolChange' ||
            j?.phase === 'programPause' ||
            (j !== undefined && opts.stopWhen?.(j) === true)
          )
        })
        expect(hit).toBe(true)
        if (finished) return 'done'
        const j = t.status().job!
        if (opts.stopWhen?.(j) === true) {
          await opts.before?.(j)
          expectOk(await t.run('run.job.skip', { jobId }, ui))
          expectOk(await t.run('job.abort', { jobId }))
          await opts.afterAbort?.()
          await result
          expect(await waitFor(() => t.status().job === undefined)).toBe(true)
          return 'stopped'
        }
        opts.waits?.push(j)
        expectOk(await t.run('run.job.continue', { zIsRight: true }))
        await waitFor(() => finished || t.status().job?.phase === 'streaming')
      }
    }
    /** The job's operation `j` is in and the one after it in the program. */
    const around = (t: T, jobId: string, j: Job) => {
      const ops = t.client.program(jobId)?.runOperations ?? []
      const k = ops.findIndex((o) => o.index === j.operation?.index)
      return { cur: ops[k], next: k < 0 ? undefined : ops[k + 1] }
    }
    const midway = (j: Job) =>
      j.phase === 'streaming' &&
      j.operation?.phase === 'running' &&
      j.operation.progress > 0.1 &&
      j.operation.progress < 0.8
    const scale = async (t: T, v: number | 'max') =>
      expectOk(await t.run('run.timeScale.set', { scale: v }))
    const setupOf = (t: T) => t.s.plan(t.planId).setups.at(-1)!.id
    /** The first motion line of a program moves Z alone: the tool rises out of the cut first. */
    const risesFirst = (lines: readonly string[]) => {
      const first = lines.find((l) => /^(G53 )?G[01]\b/.test(l) && /[XYZ]/.test(l))
      expect(first).toMatch(/Z/)
      expect(first).not.toMatch(/[XY]/)
    }

    it('records the skip, refuses keepTool for another tool and waits at its tool change', async () => {
      const t = await setup({ part: unfacedPart })
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      let target: { id: string; tool: number } | undefined
      const differs = (j: Job) => {
        const { cur, next } = around(t, first.jobId, j)
        return next !== undefined && cur !== undefined && next.tool?.n !== cur.tool?.n
      }
      const stopped = await drive(t, first.jobId, first.result, {
        stopWhen: (j) => midway(j) && differs(j),
        before: async (j) => {
          // real time first (DF852): at 20× under load the operation could end during the checks
          // below, and the skip then stopped the next one instead
          await scale(t, 1)
          expect(t.status().job?.operation?.index).toBe(j.operation?.index)
          const { next } = around(t, first.jobId, j)
          target = { id: next!.id!, tool: next!.tool!.n }
          // the confirmation's check while the run streams: the next operation's re-entry
          const check = expectOk(
            await t.run(
              'run.job.check',
              { planId: t.planId, setupId, from: target.id, piece: 'same' },
              ui,
            ),
          ) as { findings: unknown[] }
          expect(check.findings).toEqual([])
          // without `from` a check during a run stays refused
          expectErrCode(await t.run('run.job.check', { planId: t.planId, setupId }, ui), 'run.busy')
        },
      })
      expect(stopped).toBe('stopped')
      await scale(t, 'max')
      // the controlled stop keeps the position: Idle and homed, no alarm
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      expect(t.status().homed).toBe(true)
      const record = t.status().operationRecord!
      const at = record.operations.findIndex((e) => e.status === 'stopped')
      const entry = record.operations[at]!
      expect(entry).toMatchObject({ stoppedBy: 'skip', jobId: first.jobId })
      expect(entry.stopLine).toBeGreaterThanOrEqual(entry.first!)
      expect(entry.stopLine).toBeLessThanOrEqual(entry.last!)
      expect(record.operations[at + 1]).toMatchObject({ id: target!.id, status: 'pending' })
      // keepTool with another tool next: refused by the host (rule toolDiffers), nothing moves
      const refused = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        from: target!.id,
        piece: 'same',
        keepTool: true,
      })
      const e = expectErrCode(await refused.result, 'run.state')
      expect(e.issues.map((i) => i.rule)).toContain('toolDiffers')
      expect(t.status().operationRecord!.operations[at]).toEqual(entry)
      // keepTool goes with from only
      const alone = await t.job('run.job.start', { planId: t.planId, keepTool: true })
      expectErrCode(await alone.result, 'input.malformed')
      // the next operation: Z up first, then the run waits at its tool
      const second = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        from: target!.id,
        piece: 'same',
      })
      const waits: Job[] = []
      expect(await drive(t, second.jobId, second.result, { waits })).toBe('done')
      risesFirst(t.client.program(second.jobId)!.lines)
      expect(waits.find((w) => w.phase === 'toolChange')?.toolChange?.n).toBe(target!.tool)
      const after = t.status().operationRecord!.operations
      expect(after[at]).toEqual(entry)
      expect(after.slice(at + 1).every((x) => x.status === 'done')).toBe(true)
    })

    it('starts the next operation of the same tool without a wait (keepTool)', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      let target: { id: string; tool: number } | undefined
      const same = (j: Job) => {
        const { cur, next } = around(t, first.jobId, j)
        return next !== undefined && cur !== undefined && next.tool?.n === cur.tool?.n
      }
      const stopped = await drive(t, first.jobId, first.result, {
        stopWhen: (j) => midway(j) && same(j),
        before: async (j) => {
          // real time first, as above (DF852)
          await scale(t, 1)
          expect(t.status().job?.operation?.index).toBe(j.operation?.index)
          const { next } = around(t, first.jobId, j)
          // as Run's "Stop and start next" (run-skip.ts, PW7): a pass's row starts at that pass
          target = { id: next!.passId ?? next!.id!, tool: next!.tool!.n }
        },
      })
      expect(stopped).toBe('stopped')
      await scale(t, 'max')
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      const entry = t.status().operationRecord!.operations.find((x) => x.stoppedBy === 'skip')
      expect(entry?.tool?.n).toBe(target!.tool)
      const second = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        from: target!.id,
        piece: 'same',
        keepTool: true,
      })
      const waits: Job[] = []
      expect(await drive(t, second.jobId, second.result, { waits })).toBe('done')
      const lines = t.client.program(second.jobId)!.lines
      risesFirst(lines)
      // the re-entry's tool change is its marker alone: no M0, no lift to the tool-change height
      const marker = lines.findIndex((l) => l.startsWith('(DFYOM TOOL CHANGE'))
      expect(lines[marker + 1]).not.toMatch(/^M0/)
      // no wait at that tool: the first wait is a later operation's other tool (a later
      // operation of the same tool after another one, as the profile after the pocket, waits)
      const changes = waits.filter((w) => w.phase === 'toolChange')
      expect(changes.length).toBeGreaterThan(0)
      expect(changes[0]!.toolChange?.n).not.toBe(target!.tool)
    })

    it('a hold that does not come to a standstill: reset in motion, nothing can start', async () => {
      // 0.01 mm/s²: stopping from 10 mm/min or more takes longer than the 5 s hold limit
      const t = await setup({ acceleration: '0.01' })
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 50)
      const first = await t.job('run.job.start', { planId: t.planId })
      let target: string | undefined
      const stopped = await drive(t, first.jobId, first.result, {
        stopWhen: (j) =>
          j.phase === 'streaming' &&
          j.operation?.phase === 'running' &&
          j.operation.progress > 0.05 &&
          t.status().feed > 10 &&
          around(t, first.jobId, j).next !== undefined,
        before: async (j) => {
          target = around(t, first.jobId, j).next!.id
        },
      })
      expect(stopped).toBe('stopped')
      // GRBL's reset during motion: ALARM:3, the position (and homing) lost
      expect(await waitFor(() => t.status().state === 'Alarm')).toBe(true)
      expect(t.status().homed).toBe(false)
      const entry = t.status().operationRecord!.operations.find((x) => x.jobId === first.jobId)
      expect(entry).toBeDefined()
      const start = await t.job('run.job.start', { planId: t.planId, setupId, from: target! })
      expectErrCode(await start.result, 'run.state')
    })

    it('an alarm during the stop: the next operation does not start', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      let target: string | undefined
      await drive(t, first.jobId, first.result, {
        stopWhen: (j) => midway(j) && around(t, first.jobId, j).next !== undefined,
        before: async (j) => {
          target = around(t, first.jobId, j).next!.id
        },
        // a limit switch trips while the machine holds
        afterAbort: async () => void expectOk(await t.client.simulateInput('x', true)),
      })
      expect(await waitFor(() => t.status().state === 'Alarm')).toBe(true)
      const entry = t
        .status()
        .operationRecord!.operations.find(
          (x) => x.status === 'stopped' || x.status === 'completedStopped',
        )
      expect(entry?.stopLine).toBeDefined()
      const start = await t.job('run.job.start', { planId: t.planId, setupId, from: target! })
      expectErrCode(await start.result, 'run.state')
      expectOk(await t.client.simulateInput('x', false))
    })

    it('a file: the next operation from its line after the lead-in, the skip recorded', async () => {
      const file = '/files/fusion-grbl.nc'
      const text = fs.readFileSync(
        new URL('./__fixtures__/fusion-grbl.nc', import.meta.url),
        'utf8',
      )
      const t = await setup({ files: new Map([[file, text]]) })
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { file })
      let fromLine: number | undefined
      const stopped = await drive(t, first.jobId, first.result, {
        stopWhen: (j) =>
          j.phase === 'streaming' &&
          j.operation?.phase === 'running' &&
          j.operation.progress > 0.05 &&
          around(t, first.jobId, j).next !== undefined,
        before: async (j) => {
          fromLine = around(t, first.jobId, j).next!.first
          // the confirmation's check while the file runs: the lead-in and the rest
          const check = expectOk(await t.run('run.job.check', { file, fromLine }, ui)) as {
            findings: unknown[]
            resume: { fromLine: number }
          }
          expect(check.findings).toEqual([])
          expect(check.resume.fromLine).toBeGreaterThanOrEqual(fromLine)
        },
      })
      expect(stopped).toBe('stopped')
      await scale(t, 'max')
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      expect(t.status().homed).toBe(true)
      const entry = t.status().operationRecord!.operations.find((x) => x.stoppedBy === 'skip')
      expect(entry?.stopLine).toBeDefined()
      const second = await t.job('run.job.start', { file, fromLine })
      const waits: Job[] = []
      expect(await drive(t, second.jobId, second.result, { waits })).toBe('done')
      // the lead-in waits at the operation's tool (Q167)
      expect(waits[0]?.phase).toBe('toolChange')
      const after = t.status().operationRecord!
      expect(after.operations.find((x) => x.index === entry!.index)).toEqual(entry)
      expect(after.operations.at(-1)!.status).toBe('done')
    })
  })

  describe('resume a stopped operation (DF226 RO5)', () => {
    type T = Awaited<ReturnType<typeof setup>>
    type Job = NonNullable<RunStatus['job']>
    /** Continues every wait until the job ends, or Stops it (`job.abort`) once `stopWhen` holds. */
    const drive = async (
      t: T,
      jobId: string,
      result: Promise<unknown>,
      stopWhen?: (j: Job) => boolean,
      waits?: Job[],
    ): Promise<'done' | 'stopped'> => {
      let finished = false
      void result.then(() => (finished = true))
      for (;;) {
        const hit = await waitFor(() => {
          const j = t.status().job
          return (
            finished ||
            j?.phase === 'toolChange' ||
            j?.phase === 'programPause' ||
            (j !== undefined && stopWhen?.(j) === true)
          )
        })
        expect(hit).toBe(true)
        if (finished) return 'done'
        const j = t.status().job!
        if (stopWhen?.(j) === true) {
          expectOk(await t.run('job.abort', { jobId }))
          await result
          expect(await waitFor(() => t.status().job === undefined)).toBe(true)
          expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
          expect(t.status().homed).toBe(true)
          return 'stopped'
        }
        waits?.push(j)
        expectOk(await t.run('run.job.continue', { zIsRight: true }))
        await waitFor(() => finished || t.status().job?.phase === 'streaming')
      }
    }
    const inOp = (lo: number, hi: number) => (j: Job) =>
      j.phase === 'streaming' &&
      j.operation?.phase === 'running' &&
      j.operation.progress > lo &&
      j.operation.progress < hi
    const scale = async (t: T, v: number | 'max') =>
      expectOk(await t.run('run.timeScale.set', { scale: v }))
    const setupOf = (t: T) => t.s.plan(t.planId).setups.at(-1)!.id
    const stoppedEntry = (t: T) =>
      t
        .status()
        .operationRecord!.operations.find(
          (e) => e.status === 'stopped' || e.status === 'completedStopped',
        )
    /** Run's snap (`stopResumePoint`): the point at or before the stop line inside the operation. */
    const snap = (points: readonly ResumePoint[], entry: RecordEntry) => {
      const point = stopResumePoint(points, entry)
      expect(point).toBeDefined()
      expect(point!.line).toBeGreaterThanOrEqual(entry.first!)
      return point!
    }
    /** "Resume from where it stopped…": the resume point at or before the stop line, checked. */
    const resumeAt = async (t: T, setupId: string, entry: RecordEntry) => {
      const read = expectOk(
        await t.run('run.job.check', { planId: t.planId, setupId, program: true }, ui),
      ) as { program: { points: ResumePoint[] } }
      const point = snap(read.program.points, entry)
      const at = { planId: t.planId, setupId, fromLine: point.line }
      // DF694: past the operation's first cut (a One way floor pass's rows each start a pass) the
      // start counts on the stopped run: refused without the piece it runs on. The operation's
      // first resume point comes before its first cut; its record starts earlier, at the
      // operation's comment and tool change, so a start there cuts nothing of it first (the
      // facing's zigzag clearing has that point only, DF1002)
      const opFirst = read.program.points.find((p) => p.line >= entry.first!)!
      expect(opFirst.line).toBeGreaterThan(entry.first!)
      if (point.line > opFirst.line)
        expect(
          expectErrCode(await t.run('run.job.check', at, ui), 'run.state').issues[0]?.rule,
        ).toBe('pieceUnknown')
      else expectOk(await t.run('run.job.check', at, ui))
      const check = expectOk(await t.run('run.job.check', { ...at, piece: 'same' }, ui)) as {
        findings: unknown[]
        resume: { fromLine: number; programHash: string }
      }
      expect(check.findings).toEqual([])
      return check.resume
    }
    /** The lead-out: Z up to the top (machine), then spindle and coolant off, then the end. */
    const endsWithLeadOut = (lines: readonly string[]) => {
      const k = lines.findIndex((l) => /^\(Stop after line \d+: lead-out\)$/.test(l))
      expect(k).toBeGreaterThan(0)
      const tail = lines.slice(k + 1)
      expect(tail[0]).toMatch(/^G53 G0 Z-?[\d.]+$/)
      expect(tail.slice(1, 3)).toEqual(['M5', 'M9'])
      expect(tail.at(-1)).toBe('M30')
      return Number(/Z(-?[\d.]+)/.exec(tail[0]!)![1])
    }

    it('resumes from the stop line with the lead-in; "Stop after" ends at the operation, Z up, spindle off', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      expect(await drive(t, first.jobId, first.result, inOp(0.1, 0.8))).toBe('stopped')
      await scale(t, 'max')
      const entry = stoppedEntry(t)!
      expect(entry.stopLine).toBeDefined()
      const record = t.status().operationRecord!
      const later = record.operations.filter((e) => e.index > entry.index)
      expect(later.length).toBeGreaterThan(0)
      // the snap: the pass start at or before the stop line, in the same operation
      const resume = await resumeAt(t, setupId, entry)
      expect(resume.fromLine).toBeGreaterThanOrEqual(entry.first!)
      // the record knows the program its stop lines number: the same as the check's
      expect(record.programHash).toBe(resume.programHash)
      // untilOperationEnd goes with fromLine only
      const bad = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        untilOperationEnd: true,
      })
      const e = expectErrCode(await bad.result, 'input.malformed')
      expect(e.issues.map((i) => i.rule)).toContain('fromLineOnly')
      // Stop after: the lead-in (tool wait), the rest of the operation, the lead-out, the end
      const second = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        fromLine: resume.fromLine,
        programHash: resume.programHash,
        piece: 'same',
        untilOperationEnd: true,
      })
      const waits: Job[] = []
      expect(await drive(t, second.jobId, second.result, undefined, waits)).toBe('done')
      expect(waits[0]?.phase).toBe('toolChange')
      // one tool wait only (the lead-in's): no later operation's tool change was streamed
      expect(waits.filter((w) => w.phase === 'toolChange')).toHaveLength(1)
      const lines = t.client.program(second.jobId)!.lines
      const topZ = endsWithLeadOut(lines)
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      expect(t.status().mpos[2]).toBeCloseTo(topZ, 2)
      expect(t.status().spindleDirection).toBeUndefined()
      const after = t.status().operationRecord!
      expect(after.operations.find((x) => x.index === entry.index)).toMatchObject({
        status: 'done',
        jobId: second.jobId,
      })
      // the later operations kept out: left as they were (pending ones skipped), never done
      for (const l of later)
        expect(after.operations.find((x) => x.index === l.index)?.status).toBe(
          l.status === 'pending' ? 'skipped' : l.status,
        )
      // the record keeps the program's hash across the jobs
      expect(after.programHash).toBe(resume.programHash)
    })

    it('DF1157: a line of a run made in the other mode is refused, with its hash or without', async () => {
      let trusted = true
      const t = await setup({ trustSetup: () => trusted })
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      expect(await drive(t, first.jobId, first.result, inOp(0.1, 0.8))).toBe('stopped')
      await scale(t, 'max')
      const { fromLine, programHash } = await resumeAt(t, setupId, stoppedEntry(t)!)
      trusted = false
      const at = { planId: t.planId, setupId, fromLine, piece: 'same' }
      for (const hash of [{ programHash }, {}]) {
        const r = await t.job('run.job.start', { ...at, ...hash })
        const e = expectErrCode(await r.result, 'input.malformed')
        expect(e.issues.map((i) => i.rule)).toEqual(['programChanged'])
      }
      // the check numbers the program of the mode now, and says so by its hash
      const check = expectOk(await t.run('run.job.check', at, ui)) as {
        resume: { programHash: string }
      }
      expect(check.resume.programHash).not.toBe(programHash)
      // switched back it is the same program again
      trusted = true
      const second = await t.job('run.job.start', { ...at, programHash, untilOperationEnd: true })
      expect(await drive(t, second.jobId, second.result)).toBe('done')
    })

    it('resumes a completed (stopped) operation and continues with the program', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      expect(await drive(t, first.jobId, first.result, inOp(0.905, 1))).toBe('stopped')
      await scale(t, 'max')
      const entry = stoppedEntry(t)!
      expect(entry.status).toBe('completedStopped')
      const resume = await resumeAt(t, setupId, entry)
      // Continue: the rest of the program after the operation, every later operation done
      const second = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        fromLine: resume.fromLine,
        programHash: resume.programHash,
        piece: 'same',
      })
      expect(await drive(t, second.jobId, second.result)).toBe('done')
      const lines = t.client.program(second.jobId)!.lines
      expect(lines.at(-1)).toBe('M30')
      expect(lines.some((l) => l.includes('lead-out'))).toBe(false)
      const ops = t.status().operationRecord!.operations
      expect(ops.filter((x) => x.index >= entry.index).every((x) => x.status === 'done')).toBe(true)
    })

    it('a re-entry before any full run has no stop line: the operation start is the way back', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      const target = t.s.plan(t.planId).setups.at(-1)!.operations.at(-1)!.id
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId, setupId, from: target })
      expect(await drive(t, first.jobId, first.result, inOp(0.1, 0.8))).toBe('stopped')
      await scale(t, 'max')
      const entry = stoppedEntry(t)!
      expect(entry.id).toBe(target)
      // M5's gap (RO3): the re-entry's lines do not map to the full program yet
      expect(entry.stopLine).toBeUndefined()
      expect(t.status().operationRecord!.programHash).toBeUndefined()
      // the way back is M5's operation start (Run offers it for this row)
      const second = await t.job('run.job.start', { planId: t.planId, setupId, from: entry.id })
      expect(await drive(t, second.jobId, second.result)).toBe('done')
      expect(
        t.status().operationRecord!.operations.find((x) => x.index === entry.index)?.status,
      ).toBe('done')
    })

    it('a file: resumes from the stop line and stops after its operation', async () => {
      const file = '/files/fusion-grbl.nc'
      const text = fs.readFileSync(
        new URL('./__fixtures__/fusion-grbl.nc', import.meta.url),
        'utf8',
      )
      const t = await setup({ files: new Map([[file, text]]) })
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { file })
      expect(await drive(t, first.jobId, first.result, inOp(0.05, 0.8))).toBe('stopped')
      await scale(t, 'max')
      const entry = stoppedEntry(t)!
      expect(entry.stopLine).toBeDefined()
      const record = t.status().operationRecord!
      expect(record.operations.at(-1)!.index).toBeGreaterThan(entry.index)
      const prepared = prepareGcodeFile(text)
      const points = resumePoints(scanProgram(prepared.lines))
      const point = snap(points, entry)
      const check = expectOk(await t.run('run.job.check', { file, fromLine: point.line }, ui)) as {
        resume: { fromLine: number; programHash: string }
      }
      expect(record.programHash).toBe(check.resume.programHash)
      const second = await t.job('run.job.start', {
        file,
        fromLine: check.resume.fromLine,
        programHash: check.resume.programHash,
        untilOperationEnd: true,
      })
      expect(await drive(t, second.jobId, second.result)).toBe('done')
      const lines = t.client.program(second.jobId)!.lines
      const topZ = endsWithLeadOut(lines)
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      expect(t.status().mpos[2]).toBeCloseTo(topZ, 2)
      const after = t.status().operationRecord!
      expect(after.operations.find((x) => x.index === entry.index)?.status).toBe('done')
      // the operations after it were not run (the lead-out's lines map to the operation's end)
      expect(
        after.operations.filter((x) => x.index > entry.index).some((x) => x.status === 'done'),
      ).toBe(false)
    })
  })
})
