// Flush inserts (hardening DF198 BH8): with `bed.inserts` a through cut whose breakthrough passes
// over a hole ring (hole Ø + 4 mm) warns `plan.workholding.bedInsert`; without it nothing; an
// unplaced setup says the inserts are not checked; a fixture plate keeps its own error. The bed is
// the doc's worked example (BQ1 open: a fixture, not the user's bed).
// Spec: docs/modes/bed-hole-pattern.md#implementation-notes-bh8, #safety
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { uiSource } from '../../commands/testing'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { exampleBedValues, len, libraryInput, machineValues } from '../../library/library.fixture'
import { createToolpathCache } from '../../toolpath/cache'
import type { Move } from '../../toolpath/model'
import type { PlanWarning } from '../checks'
import { planSetup } from '../plan.fixture'
import { insertHits, INSERT_RING_MARGIN } from './bed-inserts'

const region2d = nodeRegion2d()

describe('insertHits', () => {
  const holes = [
    { label: 'A1', x: 0, y: 0 },
    { label: 'B1', x: 20, y: 0 },
    { label: 'C1', x: 40, y: 0 },
  ]
  // hole Ø 6.5: ring radius 5.25; a 6 mm tool reaches 8.25 from its centre
  const ringRadius = 6.5 / 2 + INSERT_RING_MARGIN
  const run = (moves: Move[], stockBottom = -10) =>
    insertHits({
      operations: [{ planOperationId: 'op', tool: { diameter: 6 }, moves }],
      holes,
      ringRadius,
      stockBottom,
    })
  const pass = (y: number, z: number): Move[] => [
    { kind: 'rapid', to: [-20, y, 5], role: 'retract' },
    { kind: 'line', to: [-20, y, z], feed: 100, role: 'plunge' },
    { kind: 'line', to: [60, y, z], feed: 500, role: 'cut' },
  ]

  it('a breakthrough pass over the rings names every hole it crosses, in order', () => {
    const r = run(pass(8, -10.5))
    expect(r.through).toBe('op')
    expect(r.hits).toEqual([
      {
        planOperationId: 'op',
        holes: ['A1', 'B1', 'C1'],
        moveIndex: 2,
        at: [0, 0, -10.5],
        lowestZ: -10.5,
      },
    ])
  })

  it('just clear of the rings, at the stock bottom, or a rapid: nothing', () => {
    expect(run(pass(8.3, -10.5)).hits).toEqual([])
    // flush with the stock bottom is no breakthrough
    expect(run(pass(0, -10))).toEqual({ hits: [] })
    expect(
      run([
        { kind: 'rapid', to: [-20, 0, -11], role: 'retract' },
        { kind: 'rapid', to: [60, 0, -11], role: 'traverse' },
      ]),
    ).toEqual({ hits: [] })
  })

  it('only the part of a ramp below the bottom counts; arcs by their chords', () => {
    // a ramp from Z−9 at X−20 to Z−11 at X60 crosses −10 at X20: B1 and C1, not A1
    const ramp: Move[] = [
      { kind: 'rapid', to: [-20, 0, -9], role: 'retract' },
      { kind: 'line', to: [60, 0, -11], feed: 100, role: 'ramp' },
    ]
    expect(run(ramp).hits[0]?.holes).toEqual(['B1', 'C1'])
    // a full circle of radius 11 round B1 at Z−10.5: no ring (5.25 + 3) is reached
    const arc = (r: number): Move[] => [
      { kind: 'rapid', to: [20 + r, 0, -10.5], role: 'retract' },
      {
        kind: 'arc',
        to: [20 + r, 0, -10.5],
        center: [20, 0],
        cw: false,
        feed: 100,
        role: 'cut',
      },
    ]
    expect(run(arc(11)).hits).toEqual([])
    expect(run(arc(8)).hits[0]?.holes).toEqual(['B1'])
  })
})

/**
 * The test block (100 × 60 × 20) on a 300 × 200 router with the example bed (Ø 6.5 holes on a
 * 20 mm grid from X 16.8, Y 10), a through profile round a Ø 20 circle at (50, 30).
 */
async function insertPlan(opts: {
  inserts: boolean
  placement?: { x?: string; y?: string }
  diameter?: string
  /** A Ø 6 hole at (50, 30) instead of the profile. */
  hole?: boolean
}) {
  const s = await planSetup({
    part: false,
    services: {
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
      toolpaths: createToolpathCache(),
      region2d,
    },
  })
  if (opts.hole === true)
    await s.run('design.hole.add', { partId: s.partId, center: ['50', '30'], diameter: '6' })
  else
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['50', '30'], diameter: opts.diameter ?? '20' },
      side: 'inside',
      slotWidth: '6',
      tabs: { count: '0' },
    })
  await s.run('project.apply', {})
  const values = libraryInput({
    ...machineValues(),
    travel: { x: len('300'), y: len('200'), z: len('80') },
    bed: { ...exampleBedValues(), ...(opts.inserts ? { inserts: true } : {}) },
  })
  const { kind: _k, ...m } = values as { kind?: string }
  const machine = (await s.run('library.machine.add', { values: m })) as { id: string }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const setupId = s.plan(planId).setups.at(-1)!.id
  // entered feeds: the test drill has no calculator data
  if (opts.hole === true)
    for (const op of s.plan(planId).setups.at(-1)!.operations)
      await s.run('plan.operation.update', {
        planId,
        planOperationId: op.id,
        passes: [
          { feeds: { overrides: { spindleSpeed: '10000', feedRate: '600', plungeRate: '200' } } },
        ],
      })
  if (opts.placement !== undefined)
    await s.run('plan.setup.update', { planId, setupId, placement: opts.placement })
  const generate = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  }
  await generate()
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  const inserts = () => warnings().filter((w) => w.code === 'plan.workholding.bedInsert')
  return { s, planId, setupId, machine, warnings, inserts, generate }
}

describe('plan.workholding.bedInsert', () => {
  it('a through profile over a hole with inserts warns, without it nothing', async () => {
    // placed at X 6.8, Y 20: C3 (56.8, 50) under the circle's centre (50, 30)
    const on = await insertPlan({ inserts: true, placement: { x: '6.8', y: '20' } })
    const [w, ...more] = on.inserts()
    expect(more).toEqual([])
    expect(w).toMatchObject({
      severity: 'warning',
      field: 'strategy.breakthrough',
      rule: 'bedInsert',
      message: expect.stringMatching(
        /breaks through to Z-20\.\d+ over bed hole C3 \(flush inserts\) near X50 Y30: the bit cuts into the insert/,
      ),
      params: { setupId: on.setupId, holes: 'C3', x: 50, y: 30, ringDiameter: 10.5 },
    })
    expect(w!.planOperationId).toBe(on.s.plan(on.planId).setups.at(-1)!.operations[0]!.id)
    // a warning: the export is not blocked
    expect(on.warnings().filter((x) => x.severity === 'error')).toEqual([])
    const off = await insertPlan({ inserts: false, placement: { x: '6.8', y: '20' } })
    expect(off.inserts()).toEqual([])
  })

  it('a through hole over a hole ring warns too (the drill cycle expanded)', async () => {
    const p = await insertPlan({ inserts: true, placement: { x: '6.8', y: '20' }, hole: true })
    expect(p.inserts().map((w) => [w.severity, w.params['holes'], w.params['x']])).toEqual([
      ['warning', 'C3', 50],
    ])
  })

  it('a cut between the holes is clear', async () => {
    // placed at X 16.8, Y 10: the Ø 10 circle's centre (66.8, 40) midway between four holes
    const p = await insertPlan({ inserts: true, placement: { x: '16.8', y: '10' }, diameter: '10' })
    expect(p.inserts()).toEqual([])
  })

  it('an unplaced axis: an info that the inserts are not checked; none unplaced without inserts', async () => {
    const p = await insertPlan({ inserts: true, placement: { x: '6.8' } })
    expect(p.inserts()).toEqual([
      expect.objectContaining({
        severity: 'info',
        rule: 'bedInsertUnplaced',
        field: 'setup.placement',
        message: expect.stringContaining(
          "breaks through, but the stock's Y placement is not set: the bed's flush inserts are not checked",
        ),
        params: { setupId: p.setupId, axes: 'y' },
      }),
    ])
    const none = await insertPlan({ inserts: true })
    expect(none.inserts()[0]?.params).toMatchObject({ axes: 'x,y' })
    expect((await insertPlan({ inserts: false })).inserts()).toEqual([])
  })

  it('on a fixture plate the plate takes the breakthrough (its error), not the inserts', async () => {
    const p = await insertPlan({ inserts: true, placement: { x: '6.8', y: '20' } })
    await p.s.run('plan.workholding.set', {
      planId: p.planId,
      setupId: p.setupId,
      items: [{ kind: 'base', type: 'fixturePlate', sacrificial: false }],
    })
    await p.generate()
    expect(p.inserts()).toEqual([])
    expect(p.warnings().map((w) => w.code)).toContain('plan.workholding.breakthrough')
  })

  it('the machine round trip keeps inserts; false is not stored', async () => {
    const on = await insertPlan({ inserts: true })
    const got = on.s.query('library.machine.get', { id: on.machine.id }) as {
      bed: { inserts?: boolean }
    }
    expect(got.bed.inserts).toBe(true)
    const off = await insertPlan({ inserts: false })
    const plain = off.s.query('library.machine.get', { id: off.machine.id }) as { bed: object }
    expect(plain.bed).not.toHaveProperty('inserts')
  })
})
