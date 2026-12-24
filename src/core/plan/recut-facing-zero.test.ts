// @module-tag heavy
// DF1334: a whole face a run cut and that is cut deeper since: Z is set on the face as the run left
// it, and the program's depths are right from there.
// Spec: docs/modes/z-reference.md#the-floor-a-run-left-df1334
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { pocket, rect } from '../design/edge-break.fixture'
import { Stock } from '../post/standing-stock.testing'
import { run } from './chamfer-recut.fixture'
import { planOf, ui, type Features } from './left-out.fixture'
import { flat6 } from './plan.fixture'
import { len } from '../library/library.fixture'

type Planned = Awaited<ReturnType<typeof planOf>>
const FACES = [
  ['the top face', 'stock.top', [100, 60]],
  ['a side face', 'stock.side[0]', [100, 30]],
] as const
const facing = (on: string, depth: string, more: object = {}): Features[number] => [
  'facing',
  { on, depth, ...more },
]
const hole = (depth: number, on: string, x = 30): Features[number] =>
  pocket(depth, rect(x, 15, 30, 16, 3), { on })
const opts = {
  mill: false,
  thickness: '30',
  tools: [{ ...flat6(), name: 'Flat 4', diameter: len('4') }],
}
const inside = (x: number, y: number, at = 30) => Math.abs(x - at) < 12 && Math.abs(y - 15) < 5

/** What the run made, and the plan as marked by it. */
async function ranOnce(features: Features, cut: readonly string[], end = {}, later?: string) {
  const p = await planOf(features, opts)
  if (later !== undefined) await apart(p, later)
  for (const x of await p.generate()) expect(x).not.toMatchObject({ status: 'failed' })
  await p.program(true, end)
  await run(p, 'design.part.update', { partId: p.partId, alreadyCut: cut, cutByRun: p.planId })
  return p
}
const deeper = (p: Planned, depth = '3') =>
  run(p, 'design.facing.update', { partId: p.partId, operationId: 'facing1', depth })

/** The setup of `id` split off after the others. */
async function apart(p: Planned, id: string) {
  const setup = p.d.doc.plans[p.planId]!.setups[0]!
  const op = setup.operations.find((o) => o.designOperationIds.includes(id))!
  await p.run('plan.setup.split', { setupId: setup.id, planOperationIds: [op.id] })
}

async function lines(p: Planned): Promise<string[]> {
  await run(p, 'project.apply', {})
  for (const x of await p.generate()) expect(x).not.toMatchObject({ status: 'failed' })
  return [...(await p.program()).lines]
}

/**
 * The program as an operator runs it: at each pause the tool is set to Z0 on the metal that stands
 * under the spot, whatever the program says its height is. Returns those heights.
 */
function operate(program: readonly string[], stock: Stock): number[] {
  const zeros: number[] = []
  let at: [number, number] | undefined
  let z = 0
  let radius = 3
  let paused = false
  let part: string[] = []
  const flush = () => {
    const body = part.filter((l) => !l.startsWith('('))
    const zero = `(Z0 for tool 1: a surface, ${-z} below the stock top)`
    expect(stock.run([zero, ...body], radius)).toEqual([])
    part = []
  }
  for (const l of program) {
    const g = /^\(Touch off Z here, X(-?[\d.]+) Y(-?[\d.]+)/.exec(l)
    if (g !== null) at = [Number(g[1]), Number(g[2])]
    part.push(l)
    if (l.startsWith('(DFYOM TOOL CHANGE')) paused = true
    if (!paused || !l.startsWith('M0')) continue
    paused = false
    if (at === undefined) continue
    flush()
    const [i, j] = at.map((v) => Math.round(v * 4)) as [number, number]
    z = stock.top[j * stock.nx + i]!
    // flat under the whole tool
    for (const [a, b] of [
      [12, 0],
      [-12, 0],
      [0, 12],
      [0, -12],
    ] as const)
      expect(stock.top[(j + b) * stock.nx + i + a]).toBe(z)
    zeros.push(z)
    radius = l.includes('Flat 4') ? 2 : 3
  }
  flush()
  return zeros
}

describe.each(FACES)('a facing cut deeper after a run, on %s (DF1334)', (_, on, size) => {
  const level = (s: Stock, x: number, y: number) =>
    s.top[Math.round(y * 4) * s.nx + Math.round(x * 4)]
  const everywhere = (s: Stock, want: (x: number, y: number) => number | undefined) => {
    for (let x = 1; x < size[0]; x += 3)
      for (let y = 1; y < size[1]; y += 2) {
        const w = want(x, y)
        if (w !== undefined) expect([x, y, level(s, x, y)]).toEqual([x, y, expect.closeTo(w, 2)])
      }
  }

  it('is zeroed on the face as last cut', async () => {
    const p = await ranOnce([facing(on, '1')], ['facing1'])
    await deeper(p)
    const stock = new Stock(size, () => -1)
    const program = await lines(p)
    expect(operate(program, stock)).toEqual([-1])
    expect(program.join('\n')).toContain('Facing 1 floor as last cut, 1.00 below the stock top')
    everywhere(stock, () => -3)
  }, 120_000)

  it('a second tool is zeroed on the new floor', async () => {
    const p = await ranOnce([facing(on, '1')], ['facing1'])
    await deeper(p)
    const [kind, args] = hole(4, 'facing1.floor')
    await run(p, `design.${kind}.add`, { partId: p.partId, ...args })
    await run(p, 'project.apply', {})
    const op = p.d.doc.plans[p.planId]!.setups[0]!.operations.find((o) =>
      o.designOperationIds.includes('pocket1'),
    )!
    const { items } = expectOk(p.d.query('library.tool.list', {}, ui)).value as {
      items: { id: string; name: string }[]
    }
    await p.run('plan.tool.assign', {
      planOperationId: op.id,
      toolLibraryItemId: items.find((t) => t.name === 'Flat 4')!.id,
    })
    const stock = new Stock(size, () => -1)
    expect(operate(await lines(p), stock)).toEqual([-1, -3])
    everywhere(stock, (x, y) => (inside(x, y) ? -7 : Math.abs(x - 30) > 17 ? -3 : undefined))
  }, 120_000)

  it.each([
    ['', false],
    [', that the plan has in a later setup', true],
  ])(
    'never over a pocket the run cut into the face%s',
    async (_name, later) => {
      const features = [facing(on, '1'), hole(8, on, 50)]
      const p = await (later
        ? ranOnce(features, ['facing1'], {}, 'pocket1')
        : ranOnce(features, ['facing1', 'pocket1']))
      if (later)
        await run(p, 'design.part.update', {
          partId: p.partId,
          alreadyCut: ['facing1', 'pocket1'],
        })
      await deeper(p)
      const stock = new Stock(size, (x, y) =>
        Math.abs(x - 50) <= 15 && Math.abs(y - 15) <= 8 ? -8 : -1,
      )
      expect(operate(await lines(p), stock)).toEqual([-1])
      everywhere(stock, (x, y) => (inside(x, y, 50) ? -8 : Math.abs(x - 50) > 17 ? -3 : undefined))
    },
    120_000,
  )

  it('a face cut only in part is zeroed on what stands of it', async () => {
    const p = await ranOnce(
      [facing(on, '1', { region: { shape: rect(30, 15, 40, 20, 3) } })],
      ['facing1'],
    )
    await deeper(p)
    const stock = new Stock(size, (x, y) =>
      Math.abs(x - 30) <= 20 && Math.abs(y - 15) <= 10 ? -1 : 0,
    )
    // as a new plan's: the first tool is loaded and zeroed on the raw face, no pause
    expect(operate(await lines(p), stock)).toEqual([])
    everywhere(stock, (x, y) =>
      Math.abs(x - 30) < 16 && Math.abs(y - 15) < 6 ? -3 : Math.abs(x - 30) > 22 ? 0 : undefined,
    )
  }, 120_000)

  it.each([
    ['a run that stopped early', { outcome: 'stopped' }],
    ['the facing not finished', { finished: [] }],
    ['a run of the virtual machine', { real: undefined }],
  ])(
    '%s: refused, the height is not known',
    async (_name, end) => {
      const p = await ranOnce([facing(on, '1')], ['facing1'], end)
      await deeper(p)
      await run(p, 'project.apply', {})
      await p.generate()
      const { id } = p.d.doc.plans[p.planId]!.setups[0]!
      expect((await p.exportedSetup(id)).unwrapErr().message).toMatch(
        /the last run cut the \w+ face away \(Facing 1\), and how high it left it is not known/,
      )
    },
    120_000,
  )

  it('its name is a choice until the facing is cut again', async () => {
    const p = await ranOnce([facing(on, '1')], ['facing1'])
    await deeper(p)
    await run(p, 'project.apply', {})
    const op = p.d.doc.plans[p.planId]!.setups[0]!.operations[0]!
    const surface = 'facing1#asCut.floor'
    await p.run('plan.operation.update', { planOperationId: op.id, zRef: { surface } })
    expect(p.findings().filter((w) => w.code === 'plan.zRef')).toEqual([])
  }, 120_000)
})
