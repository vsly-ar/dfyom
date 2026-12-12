// DF630 (D-df630): the dispatcher's backstop on the main-thread 2D port. A command, query or job
// during which the port trapped (twice on one call) fails with the `trap` error even when a
// fallback swallowed it; a query with `trapped` answers that value instead. Without a trap the
// results are unchanged. Doc: docs/architecture/shapes.md#traps-of-the-library
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { rect } from '../geometry/2d/testing/fixtures'
import { trappingRegion2d } from '../geometry/2d/testing/trapping'
import { isRegion2dTrap } from '../geometry/2d/traps'
import type { Region2dPort } from '../geometry/2d/port'
import { newProjectDoc } from '../project/document'
import { defineCommand, defineQuery } from './define'
import { createDispatcher } from './dispatcher'
import { inProcessWorkers } from './jobs'
import { createRegistry } from './registry'
import { fakeClock, fakeIds, uiSource } from './testing'

const t = trappingRegion2d()
const ui = uiSource()

/** An offset whose error falls back to a label: the swallow the backstop exists for. */
const swallowed = (port: Region2dPort | undefined): string => {
  const square = port!.normalise([rect(0, 0, 40, 30, 4)]).unwrap()
  return port!.offset(square, 2).isOk() ? 'offset' : 'fallback'
}

const nameFromOffset = defineCommand({
  kind: 'document',
  name: 'project.name.fromOffset',
  summary: 'Name the project after an offset (test).',
  title: () => 'Name',
  machine: false,
  args: z.object({}),
  result: z.object({ name: z.string() }),
  run(draft, _args, ctx) {
    draft.name = swallowed(ctx.services.region2d)
    return Ok({ name: draft.name })
  },
})

const offsetEffect = defineCommand({
  kind: 'effect',
  name: 'project.offset.effect',
  summary: 'An effect reading an offset (test).',
  title: () => 'Effect',
  machine: false,
  args: z.object({}),
  result: z.string(),
  run: async (_doc, _args, ctx) => Ok(swallowed(ctx.services.region2d)),
})

const offsetJob = defineCommand({
  kind: 'job',
  name: 'project.offset.job',
  summary: 'A job reading an offset (test).',
  title: () => 'Job',
  machine: false,
  args: z.object({}),
  result: z.string(),
  run: async (_doc, _args, ctx) => Ok(swallowed(ctx.services.region2d)),
})

const offsetQuery = defineQuery({
  name: 'project.offset.get',
  summary: 'An offset as a label (test).',
  args: z.object({}),
  result: z.string(),
  run: (_doc, _args, ctx) => Ok(swallowed(ctx.services.region2d)),
})

const findingsQuery = defineQuery({
  name: 'project.findings.list',
  summary: 'Findings read through an offset (test).',
  args: z.object({}),
  result: z.object({ findings: z.array(z.string()) }),
  run: (_doc, _args, ctx) => Ok({ findings: [swallowed(ctx.services.region2d)] }),
  trapped: (e) => ({ findings: [`trap: ${e.issues[0]?.rule ?? ''}`] }),
})

function setup() {
  const registry = expectOk(
    createRegistry({
      commands: [nameFromOffset, offsetEffect, offsetJob],
      queries: [offsetQuery, findingsQuery],
    }),
  )
  return createDispatcher({
    registry,
    doc: newProjectDoc({ name: 'Bracket', unitSystem: 'mm' }),
    ids: fakeIds(),
    clock: fakeClock(Date.UTC(2026, 0, 1)),
    services: { workers: inProcessWorkers, region2d: t.port },
  })
}

/** Every library call from now on traps (each call and its retry: a `trap` error). */
const trapAll = () => {
  t.reset()
  t.trapIf(() => true)
}

describe('dispatcher: 2D-library traps on the main-thread port (DF630)', () => {
  it('without a trap every kind answers as before', async () => {
    t.reset()
    const d = setup()
    expect(expectOk(await d.dispatch('project.name.fromOffset', {}, ui)).value).toEqual({
      name: 'offset',
    })
    expect(expectOk(await d.dispatch('project.offset.effect', {}, ui)).value).toBe('offset')
    expect(expectOk(d.query('project.offset.get', {}, ui)).value).toBe('offset')
    expect(expectOk(d.query('project.findings.list', {}, ui)).value).toEqual({
      findings: ['offset'],
    })
  })

  it('a document command that swallowed a trap fails and commits nothing', async () => {
    const d = setup()
    trapAll()
    const err = expectErrCode(
      await d.dispatch('project.name.fromOffset', {}, ui),
      'geometry.evaluation',
    )
    expect(isRegion2dTrap(err)).toBe(true)
    expect(d.revision).toBe(0)
    expect(d.doc.name).toBe('Bracket')
    t.reset()
  })

  it('an effect, a query and an async query that swallowed a trap fail with it', async () => {
    const d = setup()
    trapAll()
    const effect = expectErrCode(
      await d.dispatch('project.offset.effect', {}, ui),
      'geometry.evaluation',
    )
    expect(isRegion2dTrap(effect)).toBe(true)
    expect(
      isRegion2dTrap(expectErrCode(d.query('project.offset.get', {}, ui), 'geometry.evaluation')),
    ).toBe(true)
    const viaAsync = expectErrCode(
      await d.queryAsync('project.offset.get', {}, ui),
      'geometry.evaluation',
    )
    expect(isRegion2dTrap(viaAsync)).toBe(true)
    t.reset()
  })

  it('a findings query answers its trapped value instead of different findings', () => {
    const d = setup()
    trapAll()
    expect(expectOk(d.query('project.findings.list', {}, ui)).value).toEqual({
      findings: ['trap: trap'],
    })
    t.reset()
  })

  it('a compute job that swallowed a trap ends with it', async () => {
    const d = setup()
    trapAll()
    const { jobId } = expectOk(await d.dispatch('project.offset.job', {}, ui)).value as {
      jobId: string
    }
    const out = await d.job(jobId).unwrap().result
    expect(isRegion2dTrap(expectErrCode(out, 'geometry.evaluation'))).toBe(true)
    t.reset()
  })
})
