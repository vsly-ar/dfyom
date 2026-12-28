// @module-tag heavy
// Every answer the plan's queries keep equals the one computed afresh, over seeded edits, undo,
// Apply, generation, evaluation and changes of the library and the settings (DF1257). Fresh: the
// queries of an unfrozen copy of the document (nothing is kept by record), with nothing kept by
// content. Heavy: each step computes every answer twice; about 22 s alone.
// Spec: docs/architecture/commands.md#kept-by-content
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { pendingChanges, type PendingChange } from '../commands/apply'
import type { QueryContext, Services } from '../commands/context'
import { createAppRegistry, PENDING_SOURCES } from '../commands/registry'
import { line, type Loop, type Region } from '../geometry/2d/model'
import type { Vec2 } from '../geometry/model'
import type { SetupWcs } from '../toolpath/wcs'
import { keptAnswers, keptByContent } from './kept-by-content'
import { differencesComputed } from './kept-difference'
import { clamps, machineInput, port, queryPlan, ui, type QueryPlan } from './plan-queries.fixture'
import { moveChecks } from './workholding/kept-check'
import { airTrimFlag } from './flags'
import { planOf, rim } from './left-out.fixture'
import { planInputPending } from './pending'
import { chamfer, pocket as pocketOn, rect } from '../design/edge-break.fixture'
import type { Dispatcher } from '../commands/dispatcher'
import { spotSearches, surfaceSpot } from './z-reference'

const registry = expectOk(createAppRegistry())
const SMALL = { pockets: 2, drills: 1, length: 160, width: 120 }

afterEach(() => {
  keptAnswers.on = true
})

/** What the window asks after an edit, by query (and operation). */
const asked = (p: QueryPlan): [string, object][] => [
  ['plan.operation.list', {}],
  ['plan.warning.list', {}],
  ['plan.stale.list', {}],
  ...p.ops().flatMap((o): [string, object][] => [
    ['plan.toolpath.get', { planOperationId: o.id }],
    ['plan.operation.feeds.get', { planOperationId: o.id }],
  ]),
]

const withoutSource = (pending: readonly PendingChange[]) =>
  pending.map((c) => ({ ...c, source: undefined, revision: undefined }))

/** An answer as text: what a client gets, whatever object it was kept in. */
const answer = (p: QueryPlan, run: () => unknown) => {
  try {
    return JSON.stringify(run())
  } catch (e) {
    return `${p.planId}: ${(e as Error).message}`
  }
}

/** The pending changes of `doc` since `base`, derived once more. */
function freshPending(
  p: { readonly services: Services },
  doc: Dispatcher['doc'],
  base: Dispatcher['doc'],
): PendingChange[] {
  const design = pendingChanges(doc, base)
  const out = [
    ...design,
    ...PENDING_SOURCES.flatMap((x) => x.changes(doc, base, design, { services: p.services })),
  ]
  const keys = new Set<string>()
  return out.filter((c) => {
    const key = JSON.stringify({ ...c, label: undefined })
    return !keys.has(key) && keys.add(key)
  })
}

/** The document of the last Apply (the dispatcher's own). */
const baselineOf = (d: Dispatcher): Dispatcher['doc'] =>
  (d as unknown as { baselineDoc(): Dispatcher['doc'] }).baselineDoc()

function expectFresh(p: QueryPlan, step: string): void {
  const kept = [1, 2].map(() => ({
    pending: answer(p, () => withoutSource(p.d.applyState.pending())),
    ...Object.fromEntries(
      asked(p).map(([name, args]) => [
        `${name} ${JSON.stringify(args)}`,
        answer(p, () => p.query(name, args)),
      ]),
    ),
  }))
  const { doc, base } = structuredClone({ doc: p.d.doc, base: baselineOf(p.d) })
  keptAnswers.on = false
  const pending = freshPending(p, doc, base)
  const ctx = {
    source: ui,
    services: p.services,
    apply: { pending: () => pending, applying: [], lastApply: null },
  } as unknown as QueryContext
  const fresh = {
    pending: answer(p, () => withoutSource(pending)),
    ...Object.fromEntries(
      asked(p).map(([name, args]) => {
        const def = registry.query(name).unwrap()
        const run = () => {
          const r = def.run(doc, def.args.parse({ planId: p.planId, ...args }) as never, ctx)
          if (r instanceof Promise) throw new Error('async query')
          return expectOk(r)
        }
        return [`${name} ${JSON.stringify(args)}`, answer(p, run)]
      }),
    ),
  }
  keptAnswers.on = true
  expect(kept[0], `${step}: first asked`).toEqual(fresh)
  expect(kept[1], `${step}: asked again`).toEqual(fresh)
}

type Edit = (p: QueryPlan, r: () => number) => Promise<unknown>
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
const setup = (more: (r: () => number) => object): Edit => {
  return (p, r) => p.run('plan.setup.update', { planId: p.planId, setupId: p.setupId, ...more(r) })
}
const hold = (more: (r: () => number) => object): Edit => {
  return (p, r) =>
    p.run('plan.workholding.set', { planId: p.planId, setupId: p.setupId, ...more(r) })
}
const machine = (more: object): Edit => {
  return async (p) =>
    p.run('plan.machine.set', {
      planId: p.planId,
      machineLibraryItemId: await p.add('machine', machineInput(more)),
    })
}

const facing: Edit = (p, r) =>
  p.run('design.facing.update', {
    partId: p.partId,
    operationId: 'facing1',
    depth: `${0.4 + Math.floor(r() * 5) / 10}`,
  })
const pocket: Edit = (p, r) =>
  p.run('design.pocket.update', {
    partId: p.partId,
    operationId: 'pocket1',
    depth: `${3 + Math.floor(r() * 5)}`,
    shape: {
      kind: 'rectangle',
      center: ['50', '50'],
      length: `${20 + Math.floor(r() * 10)}`,
      width: '20',
      cornerRadius: '4',
    },
  })

/** By what they change: each input of a key at least once. */
const EDITS: Readonly<Record<string, Edit>> = {
  // nothing a spot or the workholding check reads
  feed: (p, r) => p.feed(pick(r, p.pocketOps()).id, 500 + Math.floor(r() * 300)),
  rename: (p, r) => p.run('plan.update', { planId: p.planId, name: `Plan ${r()}` }),
  // the patch, before and after the plan follows its part
  facing,
  pocket,
  facingApplied: (p, r) => facing(p, r).then(() => p.run('project.apply', {})),
  pocketApplied: (p, r) => pocket(p, r).then(() => p.run('project.apply', {})),
  // the tool, its radius
  tool: (p, r) =>
    p.run('plan.tool.assign', {
      planId: p.planId,
      planOperationId: pick(r, p.pocketOps()).id,
      toolLibraryItemId: pick(r, [p.tools.flat4, p.tools.flat6]),
    }),
  stickout: (p, r) =>
    p.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: pick(r, p.pocketOps()).id,
      stickout: pick(r, ['22', '26', '30']),
    }),
  // the plate, the bridging, the grid, the holder
  bigPlate: machine({ probePlateSize: '60' }),
  probe3d: machine({ probe: { kind: '3d' } }),
  inches: machine({ programUnits: 'in' }),
  holder: machine({ holder: { preset: 'er11' } }),
  // the setup's frame
  turn: setup((r) => ({ rotation: pick(r, [0, 90, 180, 270]) })),
  zero: setup((r) => ({ zero: { at: [`${Math.floor(r() * 9)}`, `${Math.floor(r() * 9)}.5`] } })),
  clearance: setup((r) => ({ clearanceHeight: `${15 + Math.floor(r() * 10)}` })),
  links: setup((r) => ({ retraction: pick(r, ['full', 'minimum']) })),
  // the workholding
  clampTop: hold((r) => ({ items: clamps(pick(r, ['8', '15', '30'])) })),
  clampAt: hold((r) => ({ items: clamps('12', pick(r, ['40', '60', '80'])) })),
  margin: hold((r) => ({ margin: pick(r, ['1', '3', '6']) })),
  plate: hold(() => ({ items: [{ kind: 'base', type: 'fixturePlate' }, ...clamps()] })),
  // what the pending changes read besides the document
  libraryTool: (p, r) =>
    p.run('library.tool.update', {
      id: p.tools.flat6,
      revision: p.library.list('tool').items.find((i) => i.id === p.tools.flat6)!.revision,
      values: { ...FLAT6, name: `Flat 6 ${r()}` },
    }),
  trust: (p) => Promise.resolve((p.app.trustSetup = !p.app.trustSetup)),
  forgotten: (p) => Promise.resolve(p.services.toolpaths!.clear()),
  evaluate: (p) => p.evaluate(),
  apply: (p) => p.run('project.apply', {}),
  generate: (p) => p.generate(),
}
const FLAT6 = {
  type: 'flatEndMill',
  diameter: '6',
  fluteLength: '25',
  overallLength: '60',
  fluteCount: '2',
  toolMaterial: 'carbide',
  presets: [],
}

const loop = (...at: Vec2[]): Loop => ({
  elements: at.map((a, i) => line(a, at[(i + 1) % at.length]!)),
})

/** Mulberry32. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
}

describe('answers kept by content (DF1257)', () => {
  // the edits in the seed's order, one half each: every edit once, on two plans
  it.each([0, 1])('equal the fresh ones after every edit, half %i', async (half) => {
    const order = random(1)
    const names = Object.keys(EDITS)
      .map((name) => [order(), name] as const)
      .sort(([a], [b]) => a - b)
      .map(([, name]) => name)
      .filter((_, i) => i % 2 === half)
    const r = random(2 + half)
    const p = await queryPlan(SMALL)
    await p.generate()
    expectFresh(p, 'start')
    for (const name of names) {
      const { doc } = p.d
      await EDITS[name]!(p, r)
      expectFresh(p, name)
      if (p.d.doc !== doc && r() < 0.4) {
        await p.undo()
        expectFresh(p, `${name}, undone`)
      }
      if (r() < 0.4) {
        await p.generate()
        expectFresh(p, `${name}, generated`)
      }
    }
  })

  it('a spot equals the fresh one, whichever input differs', () => {
    const slab = (x: number, holes: number): Region => ({
      pieces: [
        {
          outer: loop([0, 0], [80 + x, 0], [80 + x, 50], [0, 50]),
          holes: Array.from({ length: holes }, (_, i) =>
            loop([20 * i + 8, 20], [20 * i + 8, 28], [20 * i + 16, 28], [20 * i + 16, 20]),
          ),
        },
      ],
    })
    const patches = [slab(0, 0), slab(7, 0), slab(0, 3), slab(0, 4)]
    const wcs = (rotation: 0 | 90, x: number): SetupWcs => ({
      rotation,
      size: [80, 50],
      zero: [x, 0.4],
    })
    let searched = 0
    const answers = new Set<string>()
    const base = { patch: 0, toolRadius: 3, plate: 0, bridge: 0, grid: 1, wcs: undefined }
    const other: Partial<Record<keyof typeof base, readonly unknown[]>> = {
      patch: [1, 2, 3],
      toolRadius: [1, 12],
      plate: [30],
      bridge: [25],
      grid: [1.27],
      wcs: [wcs(0, 0.3), wcs(90, 0.3), wcs(90, 5.7)],
    }
    // two inputs at a time, so that each matters somewhere (bridging needs a patch with holes)
    const cases = Object.entries(other).flatMap(([a, xs]) =>
      Object.entries(other).flatMap(([b, ys]) =>
        xs.flatMap((x) => ys.map((y) => ({ ...base, [a]: x, [b]: y }))),
      ),
    )
    for (const again of [false, true])
      for (const { patch, ...room } of cases) {
        const before = spotSearches()
        const kept = surfaceSpot(port, { patch: structuredClone(patches[patch]!) }, room)
        searched += again ? spotSearches() - before : 0
        keptAnswers.on = false
        const fresh = surfaceSpot(port, { patch: patches[patch]! }, room)
        keptAnswers.on = true
        expect(kept, JSON.stringify([patch, room])).toEqual(fresh)
        answers.add(JSON.stringify(fresh ?? null))
      }
    expect(searched).toBe(0)
    expect(answers.size).toBeGreaterThan(20)
  })

  it('a feed or a name searches no touch-off spot, an undo none again', async () => {
    // a size of its own: spots are kept for every project of the process
    const p = await queryPlan({ ...SMALL, length: 170 })
    p.query('plan.warning.list')
    const count = async (edit: () => Promise<unknown>) => {
      const before = spotSearches()
      await edit()
      p.query('plan.warning.list')
      p.query('plan.operation.list')
      return spotSearches() - before
    }
    expect(await count(() => p.feed(p.pocketOps()[0]!.id, 640))).toBe(0)
    expect(await count(() => EDITS['rename']!(p, () => 0.5))).toBe(0)
    expect(await count(() => EDITS['bigPlate']!(p, () => 0.5))).toBeGreaterThan(0)
    expect(await count(() => p.undo())).toBe(0)
  })

  it('a feed takes no cut from a face again, a wider pocket does (DF1512)', async () => {
    const p = await queryPlan({ ...SMALL, length: 190 })
    p.query('plan.warning.list')
    const count = async (edit: () => Promise<unknown>) => {
      const before = differencesComputed()
      await edit()
      p.query('plan.warning.list')
      return differencesComputed() - before
    }
    expect(await count(() => p.feed(p.pocketOps()[0]!.id, 640))).toBe(0)
    const wider = async () => {
      const shape = { kind: 'circle', center: ['60', '60'], diameter: '21' }
      await p.run('design.pocket.update', { partId: p.partId, operationId: 'pocket1', shape })
      await p.run('project.apply', {})
    }
    expect(await count(wider)).toBeGreaterThan(0)
    expect(await count(() => p.undo())).toBe(0)
  })

  it('the workholding is checked again only for new inputs, a stale plan not at all', async () => {
    const p = await queryPlan({ ...SMALL, length: 180 })
    await p.generate()
    const count = async (edit: () => unknown) => {
      const before = moveChecks()
      await edit()
      p.query('plan.warning.list')
      return moveChecks() - before
    }
    // Generate had it checked on the toolpath lane (KE5, lane-check.test.ts)
    expect(await count(() => undefined)).toBe(0)
    expect(await count(() => EDITS['rename']!(p, () => 0.5))).toBe(0)
    expect(await count(() => p.feed(p.pocketOps()[0]!.id, 640))).toBe(0)
    expect(await count(() => p.undo())).toBe(0)
    await p.feed(p.pocketOps()[0]!.id, 640)
    expect(await count(() => p.generate())).toBe(0)
    // not checked there: once, by the first reading
    const { workers } = p.services
    const run = workers.run.bind(workers)
    vi.spyOn(workers, 'run').mockImplementation((task, input, ctl) =>
      task.name === 'plan.check'
        ? Promise.resolve(fail('op.timeout', 'too long'))
        : run(task, input, ctl),
    )
    await p.feed(p.pocketOps()[0]!.id, 660)
    expect(await count(() => p.generate())).toBe(1)
    expect(await count(() => undefined)).toBe(0)
  })
})

describe('the pending set (DF1259)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is derived once per edit, however many queries read it', async () => {
    const p = await queryPlan(SMALL)
    await p.generate()
    const derived = vi.spyOn(planInputPending, 'changes')
    const count = async (edit: () => unknown) => {
      derived.mockClear()
      await edit()
      for (const o of p.ops()) p.query('plan.toolpath.get', { planOperationId: o.id })
      p.query('plan.operation.list')
      p.d.applyState.pending()
      return derived.mock.calls.length
    }
    expect(await count(() => undefined)).toBeLessThanOrEqual(1)
    expect(await count(() => undefined)).toBe(0)
    expect(await count(() => p.feed(p.pocketOps()[0]!.id, 640))).toBe(1)
    expect(await count(() => p.services.toolpaths!.clear())).toBe(1)
  })

  it('each source states what it reads: the same reads give the same changes', async () => {
    const p = await queryPlan(SMALL)
    // the last Apply after the plan was made
    await EDITS['facingApplied']!(p, () => 0.5)
    // a feed edit whose toolpath is there from before: nothing is pending while it is
    const op = p.pocketOps()[0]!.id
    for (const feed of [640, 700]) {
      await p.feed(op, feed)
      await p.generate()
    }
    await p.feed(op, 640)
    expect(p.d.applyState.pending()).toEqual([])
    const { doc } = p.d
    const flip = (flag: { on: boolean }) => () => Promise.resolve((flag.on = !flag.on))
    const steps: [name: string, step: () => Promise<unknown>, matters: string][] = [
      ['trusted setups', () => EDITS['trust']!(p, () => 0), 'plan.inputs'],
      ['and back', () => EDITS['trust']!(p, () => 0), 'plan.inputs'],
      ['no air trim', flip(airTrimFlag), 'plan.inputs'],
      ['and back', flip(airTrimFlag), 'plan.inputs'],
      ['trusted again', () => EDITS['trust']!(p, () => 0), 'plan.inputs'],
      ['none generated', () => EDITS['forgotten']!(p, () => 0), 'plan.inputs'],
      [
        'a tool changed in the library',
        () =>
          p.run('library.tool.update', {
            id: p.tools.flat6,
            revision: 1,
            values: { ...FLAT6, name: 'Flat 6', fluteLength: '24' },
          }),
        'plan.libraryFollow',
      ],
      [
        'a tool removed: another one is chosen',
        () => p.run('library.tool.remove', { id: p.tools.flat6, revision: 2, confirm: true }),
        'design.toolRechoice',
      ],
    ]
    const look = () => {
      const design = pendingChanges(doc, baselineOf(p.d))
      return PENDING_SOURCES.map((x) => ({
        name: x.name,
        reads: x.reads!(doc, { services: p.services }),
        changes: JSON.stringify(x.changes(doc, baselineOf(p.d), design, { services: p.services })),
      }))
    }
    let last = look()
    for (const [name, step, matters] of steps) {
      await step()
      const now = look()
      now.forEach((x, i) => {
        const before = last[i]!
        if (x.reads.every((v, k) => Object.is(v, before.reads[k])))
          expect(x.changes, `${name}: ${x.name}`).toBe(before.changes)
        else if (x.name === matters) expect(x.changes, name).not.toBe(before.changes)
      })
      const kept = withoutSource(p.d.applyState.pending())
      expect(kept, name).toEqual(withoutSource(freshPending(p, doc, baselineOf(p.d))))
      last = now
    }
    expect(p.d.doc).toBe(doc)
  })

  it('follows the evaluation of the plan’s part: a chamfer whose edge is gone', async () => {
    const p = await planOf([rim, pocketOn(5, rect(50, 30, 60, 40, 3)), chamfer('pocket1')])
    const op = p.d.doc.plans[p.planId]!.setups[0]!.operations[0]!.id
    await p.run('plan.operation.update', { planOperationId: op, stickout: '30' })
    await p.generate()
    const both = () => {
      const kept = withoutSource(p.d.applyState.pending())
      expect(kept).toEqual(withoutSource(freshPending(p, p.d.doc, baselineOf(p.d))))
      return kept.length
    }
    // evaluated: all toolpaths are there; not evaluated: the chamfer's is missing
    expect(both()).toBe(0)
    const state = vi.spyOn(p.evaluations, 'planState')
    state.mockReturnValue({ status: 'pending', inputHash: 'x' })
    expect(both()).toBeGreaterThan(0)
    state.mockRestore()
    expect(both()).toBe(0)
  })
})

describe('keptByContent', () => {
  it('keeps a bounded number of answers, the least recently used goes first', () => {
    const kept = keptByContent<string>({ entries: 2, chars: 100 })
    const ask = (key: string) => {
      const before = kept.computed()
      expect(kept(key, () => key.toUpperCase())).toBe(key.toUpperCase())
      return kept.computed() - before
    }
    expect(['a', 'b', 'a', 'c', 'a', 'b'].map(ask)).toEqual([1, 1, 0, 1, 0, 1])
  })

  it('and of characters: a key longer than all of them is not kept', () => {
    const kept = keptByContent<number>({ entries: 9, chars: 10 })
    for (const key of ['x'.repeat(6), 'y'.repeat(4), 'z'.repeat(11)]) kept(key, () => 1)
    expect(kept.computed()).toBe(3)
    kept('x'.repeat(6), () => 2)
    kept('y'.repeat(4), () => 2)
    expect(kept.computed()).toBe(3)
    kept('z'.repeat(11), () => 2)
    expect(kept.computed()).toBe(4)
    kept('w', () => 2) // x is the least recently used
    kept('x'.repeat(6), () => 2)
    expect(kept.computed()).toBe(6)
  })
})
