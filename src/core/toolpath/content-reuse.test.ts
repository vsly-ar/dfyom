// DF1351: an edit cuts again only what it changes for the generator, and what is reused equals what
// a project without any toolpath generates: every edit is made twice, on a plan that keeps its
// toolpaths and on one that forgets them all before each generation.
// Spec: docs/architecture/workers.md#toolpath-cache
import { describe, expect, it } from 'vitest'
import { Ok, Some } from '../../shared/result'
import { createInProcessWorkers, type WorkerPort } from '../commands/jobs'
import { loadManifold } from '../geometry/manifold'
import { clamps, machineInput, port, queryPlan, type QueryPlan } from '../plan/plan-queries.fixture'
import { contentKey, toolpathId } from './content-key'
import type { Toolpath } from './model'

const SMALL = { pockets: 3, drills: 1, length: 160, width: 120 }
/** One pocket beside another, for what a single edit cuts again. */
const TWO = { pockets: 2, drills: 1, length: 130, width: 85 }

async function counted(size = SMALL) {
  const inner = createInProcessWorkers({ region2d: () => Ok(port), solids: loadManifold })
  const tasks: string[] = []
  const workers: WorkerPort = {
    run(task, input, ctl) {
      tasks.push(task.name)
      return inner.run(task, input, ctl)
    },
  }
  const p = await queryPlan(size, workers)
  const toolpaths = () =>
    p.ops().map((o) => {
      const got = p.query('plan.toolpath.get', { planOperationId: o.id }) as {
        toolpath: Toolpath | null
        stale: boolean
      }
      expect(got.stale).toBe(false)
      expect(got.toolpath).not.toBeNull()
      // the tool copy of now (its id differs between two projects: compared here, then left out)
      expect(got.toolpath!.tool).toBe(o.tool)
      return got.toolpath!
    })
  return {
    p,
    /**
     * The generations and trims of an edit (its Apply generates too) and a generate, and the plan's
     * toolpaths after it; `forget`: nothing is cached before that generate.
     */
    async after(edit: Edit = () => Promise.resolve(), forget = false) {
      tasks.length = 0
      await edit(p)
      if (forget) {
        p.services.toolpaths!.clear()
        tasks.length = 0
      }
      await p.generate()
      const of = (name: string) => tasks.filter((t) => t === `toolpath.${name}`).length
      return { cuts: of('generate'), trims: of('trim'), toolpaths: toolpaths() }
    },
  }
}

type Edit = (p: QueryPlan) => Promise<unknown>
const plain = (tps: readonly Toolpath[]) => tps.map((tp) => ({ ...tp, tool: '' }))

/** The edit, Apply and the jobs it starts. */
const applied =
  (edit: Edit): Edit =>
  async (p) => {
    await edit(p)
    const { jobIds = [] } = (await p.run('project.apply', {})) as { jobIds?: string[] }
    for (const id of jobIds) await p.d.job(id).unwrap().result
  }
const pocketDepth = (depth: string): Edit =>
  applied((p) => p.run('design.pocket.update', { partId: p.partId, operationId: 'pocket1', depth }))
const operation = (values: object): Edit => {
  return (p) =>
    p.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: p.pocketOps()[0]!.id,
      ...values,
    })
}
const setup = (values: object): Edit => {
  return (p) => p.run('plan.setup.update', { planId: p.planId, setupId: p.setupId, ...values })
}
const hold = (values: object): Edit => {
  return (p) => p.run('plan.workholding.set', { planId: p.planId, setupId: p.setupId, ...values })
}
const machine = (values: object): Edit => {
  return async (p) =>
    p.run('plan.machine.set', {
      planId: p.planId,
      machineLibraryItemId: await p.add('machine', machineInput(values)),
    })
}
/** Another tool like Flat 6, with these fields. */
const tool = (values: object): Edit => {
  return async (p) => {
    const id = await p.add('tool', {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '800',
          plungeRate: '200',
          stepdown: '1',
          stepover: '3',
        },
      ],
      ...values,
    })
    for (const o of p.pocketOps())
      await p.run('plan.tool.assign', {
        planId: p.planId,
        planOperationId: o.id,
        toolLibraryItemId: id,
      })
  }
}

/** Each input of a generation, a trim and a cap at least once; `moves`: whether some must change. */
const EDITS: readonly [name: string, edit: Edit, moves: boolean][] = [
  [
    'the part’s name',
    applied((p) => p.run('design.part.update', { partId: p.partId, name: 'B' })),
    false,
  ],
  ['the first pocket’s depth', pocketDepth('7'), true],
  ['and back', pocketDepth('4'), true],
  [
    'the facing’s depth',
    applied((p) =>
      p.run('design.facing.update', { partId: p.partId, operationId: 'facing1', depth: '0.9' }),
    ),
    true,
  ],
  ['a feed', operation({ passes: [{ feeds: { overrides: { feedRate: '640' } } }] }), true],
  ['a stepdown', operation({ passes: [{ feeds: { overrides: { stepdown: '2' } } }] }), true],
  // only in the tag of the finishing pass, not in the generator's request
  [
    'a finishing speed',
    operation({ passes: [{ type: 'walls', feeds: { overrides: { spindleSpeed: '15000' } } }] }),
    true,
  ],
  ['the clearance height', setup({ clearanceHeight: '24' }), true],
  ['the zero', setup({ zero: { at: ['3', '4.5'] } }), true],
  // (clear of every cut)
  ['a clamp’s top', hold({ items: clamps('30') }), false],
  ['a clamp’s place', hold({ items: clamps('30', '40') }), true],
  ['the clamps’ margin', hold({ margin: '9' }), true],
  ['the setup trusted', (p) => Promise.resolve((p.app.trustSetup = true)), false],
  ['not trusted', (p) => Promise.resolve((p.app.trustSetup = false)), false],
  ['the machine’s rates', machine({ maxFeedRate: { x: '500', y: '500', z: '300' } }), true],
  ['the tool’s max feed', tool({ maxFeedRate: '300' }), true],
  ['a higher max feed', tool({ maxFeedRate: '450' }), true],
  ['no max feed', tool({}), true],
  ['the tool’s diameter', tool({ diameter: '5' }), true],
]

describe('toolpaths kept by what they are made of (DF1351)', () => {
  it(
    'equal the ones of an empty cache after every edit',
    { timeout: 120_000, tags: ['heavy'] },
    async () => {
      const [kept, fresh] = [await counted(), await counted()]
      let before = (await kept.after()).toolpaths
      expect(before).toEqual((await fresh.after()).toolpaths)
      let saved = 0
      for (const [name, edit, moves] of EDITS) {
        const [a, b] = [await kept.after(edit), await fresh.after(edit, true)]
        expect(plain(a.toolpaths), name).toEqual(plain(b.toolpaths))
        expect(
          JSON.stringify(plain(a.toolpaths)) !== JSON.stringify(plain(before)),
          `${name}: changed`,
        ).toBe(moves)
        expect(a.cuts, name).toBeLessThanOrEqual(b.cuts)
        saved += b.cuts - a.cuts
        before = a.toolpaths
      }
      expect(saved).toBeGreaterThan(0)
    },
  )

  it('a rename cuts nothing, a pocket’s depth that pocket only', async () => {
    const t = await counted(TWO)
    const first = await t.after()
    expect(first.cuts).toBeGreaterThanOrEqual(t.p.ops().length)
    const renamed = await t.after(
      applied((p) => p.run('design.part.update', { partId: p.partId, name: 'Other' })),
    )
    expect([renamed.cuts, renamed.trims]).toEqual([0, 0])
    // the same objects, so nothing remembered by toolpath is lost
    renamed.toolpaths.forEach((tp, i) => expect(tp).toBe(first.toolpaths[i]))
    const deeper = await t.after(pocketDepth('7'))
    const changed = t.p.ops().filter((_, i) => deeper.toolpaths[i] !== first.toolpaths[i])
    expect(changed.map((o) => o.designOperationIds)).toEqual([['pocket1']])
  })
})

describe('contentKey', () => {
  it('tells infinite numbers and maps apart, reads absent and undefined alike, and the step', () => {
    const key = (x: object) => contentKey('trim', x)
    const all = [Infinity, -Infinity, null, 0].map((z) => key({ z }))
    expect(new Set(all).size).toBe(4)
    expect(key({ m: new Map([['a', 1]]) })).not.toBe(key({ m: new Map([['a', 2]]) }))
    expect(key({ s: new Set([1]) })).not.toBe(key({ s: new Set([2]) }))
    expect(key({ a: 1, b: undefined })).toBe(key({ a: 1 }))
    expect(contentKey('cap', { a: 1 })).not.toBe(key({ a: 1 }))
  })
  it('never matches what it cannot read: an Option hides its value', () => {
    const key = (x: unknown) => contentKey('generate', { x })
    expect(key(Some(1))).not.toBe(key(Some(2)))
    expect(key(Some(1))).not.toBe(key(Some(1)))
  })
  it('names a toolpath by its object', () => {
    const [a, b] = [{ passes: [] }, { passes: [] }] as unknown as Toolpath[]
    expect(toolpathId(a!)).toBe(toolpathId(a!))
    expect(toolpathId(a!)).not.toBe(toolpathId(b!))
  })
})
