// @module-tag heavy
// Mirrored copies placed by an earlier version (projects saved by 6a4a51483,
// `design/clones/__fixtures__/old-*.json`): a mirror row `about` a mark, an engraved pattern or a
// finish, or `keep` of one, put them about another line. The files open, the design and the plan
// say it, the program stops, and the same rows again put them right.
// Spec: docs/modes/clones-mirror.md#copies-placed-by-an-earlier-version
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { agentSource, fakeClock, fakeIds, uiSource } from '../commands/testing'
import { loadPart } from '../design/load'
import type { OperationDTO } from '../design/part.dto'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, len, libraryInput, machineValues, num } from '../library/library.fixture'
import { Library } from '../library/library'
import { createMemoryLibraryStorage } from '../library/memory-storage'
import { exportPlan } from '../post/plan-export'
import { loadProjectFiles } from '../project/layout'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { flat6 } from './plan.fixture'

// node:fs without an import: core stays free of Node imports, tests included
interface NodeProcess {
  getBuiltinModule(id: 'node:fs'): { readFileSync(path: URL, encoding: 'utf8'): string }
}
const fs = (globalThis as unknown as { process: NodeProcess }).process.getBuiltinModule('node:fs')
const region2d = nodeRegion2d()
const ui = uiSource()

/** File → the copies' numbers in the wrong place, and where the copy belongs (u of its centre). */
const WRONG = {
  'about-mark': 50,
  'about-engraving': 60,
  'about-finish': 45,
  'mark-kept': 60,
  'engraving-kept': 60,
  // on the line the old version read, so it left the copy out; and on the line there is now
  'left-out': 20,
  'on-the-mark': undefined,
} as const
type Name = keyof typeof WRONG | 'mirrored-engraving' | 'right' | 'mark-off' | 'pieces' | 'parts'

async function open(name: Name) {
  const url = new URL(`../design/clones/__fixtures__/old-${name}.json`, import.meta.url)
  const files = JSON.parse(fs.readFileSync(url, 'utf8')) as Record<string, unknown>
  const doc = expectOk(
    loadProjectFiles(new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]))),
  )
  const services = {
    region2d,
    library: expectOk(await Library.open(createMemoryLibraryStorage())),
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    exportFiles: { write: async (filePath: string) => Ok({ filePath }) },
  }
  const ids = fakeIds()
  // new records do not take the file's ids
  for (let i = 0; i < 500; i++) ids.next('part')
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc,
    ids,
    clock: fakeClock(Date.UTC(2026, 11, 27, 10)),
    services,
  })
  const run = async (command: string, args: object) =>
    expectOk(await d.dispatch(command, args, ui)).value as Record<string, unknown>
  const generate = async (planId: string) => {
    const { jobId } = (await run('plan.toolpath.generate', { planId })) as { jobId: string }
    return expectOk(await d.job(jobId).unwrap().result) as { warnings?: PlanWarning[] }
  }
  const found = (partId: string) =>
    (
      expectOk(d.query('design.warning.list', { partId }, ui)).value as {
        warnings: { code: string; operation: string; params: Record<string, unknown> }[]
      }
    ).warnings.filter((w) => w.code === 'dfm.cloneMisplaced')
  const said = (planId: string) =>
    (
      expectOk(d.query('plan.warning.list', { planId }, ui)).value as { warnings: PlanWarning[] }
    ).warnings.filter((w) => w.rule === 'misplacedCopies')
  const program = (planId: string, more: object = {}) => exportPlan(d.doc, planId, services, more)
  return {
    d,
    run,
    generate,
    found,
    said,
    program,
    partId: Object.keys(doc.parts)[0]!,
    planId: Object.keys(doc.plans)[0]!,
  }
}
type Opened = Awaited<ReturnType<typeof open>>

const mm = (q: { exact: { num: string; den: string } }) => Number(q.exact.num) / Number(q.exact.den)
const centreOf = (o: OperationDTO): number => {
  const at = 'shape' in o ? o.shape : 'paths' in o ? o.paths[0] : undefined
  return mm((at as { center: Parameters<typeof mm>[0][] }).center[0]!)
}
const copiesOf = (t: Opened, partId = t.partId) =>
  t.d.doc.parts[partId]!.operations.filter((o) => o.id.startsWith('clones1_'))

/** The X range the tool cuts in (feed moves), of a whole program. */
function cutsX(lines: readonly string[]): [number, number] {
  let [x, feeds] = [0, false]
  const xs: number[] = []
  for (const l of lines) {
    const g = /\bG0*([0-3])\b/.exec(l)
    if (g !== null) feeds = g[1] !== '0'
    const m = /\bX(-?[\d.]+)/.exec(l)
    if (m !== null) x = Number(m[1])
    if (feeds && m !== null) xs.push(x)
  }
  return [Math.min(...xs), Math.max(...xs)]
}

describe('a project with copies an earlier version misplaced', () => {
  it.each(Object.entries(WRONG))('%s: opens, is said, stops, and is put right', async (name, u) => {
    const t = await open(name as Name)
    const { partId, planId } = t
    expectOk(loadPart(t.d.doc, partId, 'test'))
    expect(t.found(partId)).toMatchObject([
      { operation: 'clones1', params: { count: 1, numbers: [2] } },
    ])

    // the plan's own copy: the generation, the list, the program
    expect(t.said(planId)).toHaveLength(1)
    await t.generate(planId)
    expect(t.said(planId)).toMatchObject([
      { code: 'plan.overcut', severity: 'error', params: { update: 0 } },
    ])
    const refused = expectErrCode(await t.program(planId), 'plan.overcut')
    expect(refused.issues).toMatchObject([{ rule: 'misplacedCopies', params: { update: 0 } }])
    expect(expectOk(await t.program(planId, { acceptOvercut: true })).overcut).toBe('found')
    // an agent's and the command line's export
    expectErrCode(
      await t.d.dispatch('plan.export', { planId, target: '/x.nc' }, agentSource()),
      'plan.overcut',
    )

    // Place again: the same rows, one step
    const before = t.d.doc.parts[partId]
    const { rows } = before!.features!.find((f) => f.id === 'clones1') as unknown as {
      rows: { kind: string; flip: string; about?: string; keep?: true; at?: { source: string } }[]
    }
    const again = rows.map(({ at, ...r }) => (at === undefined ? r : { ...r, at: at.source }))
    await t.run('design.clones.update', { partId, featureId: 'clones1', rows: again })
    expect(t.found(partId)).toEqual([])
    const placed = copiesOf(t)
    if (u === undefined) expect(placed).toEqual([])
    else if (name === 'mark-kept') expect(centreOf(placed[0]!)).toBe(60)
    else if (name === 'engraving-kept') expect(centreOf(placed[0]!)).toBe(60)
    else expect(centreOf(placed[0]!)).toBe(u)
    await t.run('history.undo', {})
    expect(t.d.doc.parts[partId]).toEqual(before)
    await t.run('history.redo', {})

    // the plan was taken before: it still stops until it is updated
    const old = expectErrCode(await t.program(planId), 'plan.overcut')
    expect(old.issues).toMatchObject([{ rule: 'misplacedCopies', params: { update: 1 } }])
    await t.run('project.apply', {})
    await t.run('plan.rebuild', { planId })
    await t.generate(planId)
    expect(expectOk(await t.program(planId)).overcut).toBe('none')
  })
})

/** The export refused for its copies: whether the design is right already (`update`). */
async function stopsWith(t: Opened, planId: string, update: 0 | 1, more: object = {}) {
  const e = expectErrCode(await t.program(planId, more), 'plan.overcut')
  expect(e.issues).toMatchObject([{ rule: 'misplacedCopies', params: { update } }])
}

describe('where the plan cannot judge its copy by itself', () => {
  it('any edit places the copies too, and the plan taken before still stops', async () => {
    const t = await open('about-mark')
    await t.run('design.part.update', { partId: t.partId, name: 'Plate' })
    expect(copiesOf(t).map(centreOf)).toEqual([50])
    expect(t.found(t.partId)).toEqual([])
    await t.generate(t.planId)
    await stopsWith(t, t.planId, 1)
  })

  it('pieces: only the one that holds the copy, also after the source is right', async () => {
    const t = await open('pieces')
    const planOf = (index: number) =>
      Object.values(t.d.doc.plans).find(
        (p) => t.d.doc.parts[p.design.partId]?.derivedFrom?.index === index,
      )!.id
    const [without, holds] = [planOf(1), planOf(2)]
    const source = Object.values(t.d.doc.parts).find((p) => p.split !== undefined)!.id
    expect(t.found(source)).toHaveLength(1)
    for (const id of [without, holds]) await t.generate(id)
    expect(expectOk(await t.program(without)).overcut).toBe('none')
    await stopsWith(t, holds, 0)

    await t.run('design.part.update', { partId: source, name: 'Plate' })
    expect(t.found(source)).toEqual([])
    for (const id of [without, holds]) await t.generate(id)
    await stopsWith(t, holds, 1)
    // at u 50 the copy is on the first piece now
    await t.run('project.apply', {})
    await t.run('plan.rebuild', { planId: holds })
    await t.generate(holds)
    expect(expectOk(await t.program(holds)).overcut).toBe('none')
  })

  it('a plan of two parts names the part', async () => {
    const t = await open('parts')
    await t.generate(t.planId)
    const e = expectErrCode(await t.program(t.planId), 'plan.overcut')
    expect(e.issues).toMatchObject([
      { rule: 'misplacedCopies', params: { part: 'Lid', update: 0 } },
    ])
  })

  it('a mirror line of an item that is switched off', async () => {
    const t = await open('mark-off')
    await t.generate(t.planId)
    await stopsWith(t, t.planId, 0)
    await t.run('design.part.update', { partId: t.partId, name: 'Plate' })
    await t.generate(t.planId)
    await stopsWith(t, t.planId, 1)
  })

  it('every tile of a tiled plan', async () => {
    const t = await open('about-engraving')
    const { kind: _, ...m } = machineValues()
    const { id } = (await t.run('library.machine.add', {
      values: libraryInput({
        ...m,
        name: 'Short',
        travel: { x: len('80'), y: len('300'), z: len('100') },
      }),
    })) as { id: string }
    // the tile marks' V-bit
    const vBit = {
      ...flat6(),
      name: 'V 60',
      type: 'chamferMill',
      angle: deg('60'),
      fluteLength: len('5'),
      fluteCount: num('2'),
      presets: [],
    }
    await t.run('library.tool.add', { values: libraryInput(vBit) })
    const { planId } = t
    await t.run('plan.machine.set', { planId, machineLibraryItemId: id })
    await t.run('plan.setup.update', {
      planId,
      setupId: t.d.doc.plans[planId]!.setups[0]!.id,
      tiling: { overlap: '35', islands: false },
    })
    const { setups } = t.d.doc.plans[planId]!
    expect(setups.length).toBeGreaterThan(1)
    await t.generate(planId)
    expect(t.said(planId)).toHaveLength(setups.length)
    for (const s of setups) await stopsWith(t, planId, 1, { setupId: s.id })
  })
})

describe('a project without a copy in the wrong place', () => {
  it.each(['right', 'mirrored-engraving'] as const)('%s: nothing is said', async (name) => {
    const t = await open(name)
    expect(t.found(t.partId)).toEqual([])
    await t.generate(t.planId)
    expect(t.said(t.planId)).toEqual([])
    expect(expectOk(await t.program(t.planId)).overcut).toBe('none')
  })

  it('a saved mirrored engraving is cut on its mirror image', async () => {
    const t = await open('mirrored-engraving')
    await t.generate(t.planId)
    const [from, to] = cutsX(expectOk(await t.program(t.planId)).lines)
    // the pattern is 16 wide at u 20, its image at u 80; the old program cut from u 12 only to
    // 28 and once more displaced by twice the line's coordinate
    expect(from).toBeGreaterThan(11.9)
    expect(from).toBeLessThan(12.6)
    expect(to).toBeGreaterThan(87.4)
    expect(to).toBeLessThan(88.1)
    expect(from + to).toBeCloseTo(100, 2)
  })
})
