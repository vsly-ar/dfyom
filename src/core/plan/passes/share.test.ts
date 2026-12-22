// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw8: shared passes – a join keeps the
// operation's own values as overrides (pass-wide differences refuse), the order rules hold, "Share
// where safe" joins what it may, a target whose tool changed leaves its shared pass.
import { describe, expect, it } from 'vitest'
import type { PassDTO, PlanDTO, PlanOperationDTO, SetupDTO } from '../plan.dto'
import { syncPasses } from './persisted'
import {
  joinTarget,
  movePass,
  orderIssue,
  separatePasses,
  separateUnlike,
  share,
  sharedApart,
  shareWhereSafe,
} from './share'

const pass = (
  id: string,
  type: PassDTO['type'],
  targets: string[],
  params: PassDTO['params'] = {},
): PassDTO => ({ id, type, targets: targets.map((op) => ({ op })), enabled: true, params })
const alike = () => true
const ids = (ps: readonly PassDTO[]) => ps.map((p) => [p.id, p.targets.map((t) => t.op)])
const mm = (v: number) => ({ source: String(v), unit: 'mm', value: v }) as never

describe('joinTarget', () => {
  it('keeps the operation’s own overridable values as its overrides', () => {
    const own = pass('b.clear', 'clear', ['b'], { direction: 'conventional' })
    const into = pass('a.clear', 'clear', ['a'])
    expect(joinTarget(own, into, 'b')).toEqual({
      op: 'b',
      overrides: { direction: 'conventional' },
    })
    expect(joinTarget(pass('b.clear', 'clear', ['b']), into, 'b')).toEqual({ op: 'b' })
  })

  it('refuses a pass-wide difference, a value the shared pass sets, other feeds', () => {
    const into = pass('a.clear', 'clear', ['a'])
    // corner radius is pass-wide on a clearing pass
    expect(joinTarget(pass('b.clear', 'clear', ['b'], { cornerRadius: mm(1) }), into, 'b')).toBe(
      undefined,
    )
    const set = pass('a.clear', 'clear', ['a'], { direction: 'conventional' })
    expect(joinTarget(pass('b.clear', 'clear', ['b']), set, 'b')).toBe(undefined)
    const fed = { ...pass('b.clear', 'clear', ['b']), feeds: { auto: true as const } }
    expect(joinTarget(fed, into, 'b')).toBe(undefined)
  })
})

describe('share', () => {
  it('joins at the shared pass’s place; the operation is cut after its targets', () => {
    const passes = [
      pass('a.drill', 'drill', ['a']),
      pass('c.engrave', 'engrave', ['c']),
      pass('b.drill', 'drill', ['b']),
    ]
    const r = share(passes, passes[2]!, passes[0]!, 'b', { sameCut: alike })
    expect('ok' in r && ids(r.ok)).toEqual([
      ['a.drill', ['a', 'b']],
      ['c.engrave', ['c']],
    ])
  })

  it('refuses another type, another cut, and a join that breaks the order rules', () => {
    const passes = [
      pass('a.clear', 'clear', ['a']),
      pass('a.walls', 'walls', ['a']),
      pass('b.clear', 'clear', ['b']),
      pass('b.walls', 'walls', ['b']),
    ]
    expect(share(passes, passes[2]!, passes[1]!, 'b', { sameCut: alike })).toEqual({
      refused: 'otherType',
    })
    expect(share(passes, passes[2]!, passes[0]!, 'b', { sameCut: () => false })).toEqual({
      refused: 'otherCut',
    })
    // b starts from a's floor: its clearing can't come before a's walls
    const deps = new Map([['b', ['a']]])
    expect(share(passes, passes[2]!, passes[0]!, 'b', { sameCut: alike, deps })).toEqual({
      refused: 'dependency',
    })
    // a's clearing joining b's, after a's walls
    expect(share(passes, passes[0]!, passes[2]!, 'a', { sameCut: alike })).toEqual({
      refused: 'wallsBeforeCut',
    })
  })

  it('orderIssue: each operation’s passes in order, no pass before what it starts from', () => {
    expect(
      orderIssue([pass('a.walls', 'walls', ['a']), pass('a.clear', 'clear', ['a'])], undefined),
    ).toBe('wallsBeforeCut')
    expect(
      orderIssue(
        [pass('b.drill', 'drill', ['b']), pass('a.drill', 'drill', ['a'])],
        new Map([['b', ['a']]]),
      ),
    ).toBe('dependency')
  })
})

describe('shareWhereSafe', () => {
  it('joins each pass into the first earlier pass it may share; others stay', () => {
    const passes = [
      pass('a.clear', 'clear', ['a']),
      pass('a.walls', 'walls', ['a']),
      pass('b.clear', 'clear', ['b']),
      pass('b.walls', 'walls', ['b']),
      pass('c.drill', 'drill', ['c']),
      pass('d.drill', 'drill', ['d']),
    ]
    expect(ids(shareWhereSafe(passes, { sameCut: alike }))).toEqual([
      ['a.clear', ['a', 'b']],
      ['a.walls', ['a', 'b']],
      ['c.drill', ['c', 'd']],
    ])
  })
})

describe('the default sharing and a tool change (syncPasses)', () => {
  const op = (id: string, tool: string, kind = 'drilling'): [PlanOperationDTO, string] => [
    { id, designOperationIds: [`d${id}`], tool } as unknown as PlanOperationDTO,
    kind,
  ]
  const planOf = (ops: [PlanOperationDTO, string][], passes: PassDTO[] = []): PlanDTO =>
    ({
      design: {
        part: { operations: ops.map(([o, kind]) => ({ id: o.designOperationIds[0], kind })) },
      },
      setups: [{ id: 's1', operations: ops.map(([o]) => o), passes } as unknown as SetupDTO],
      snapshots: [],
    }) as unknown as PlanDTO

  it('a new single-pass operation shares the pass of the operation before it, same tool', () => {
    const plan = planOf([op('a', 't1'), op('b', 't1'), op('c', 't2'), op('e', 't2', 'chamfer')])
    syncPasses(plan)
    expect(ids(plan.setups[0]!.passes)).toEqual([
      ['a.drill', ['a', 'b']],
      ['c.drill', ['c']],
      ['e.chamfer', ['e']],
    ])
  })

  it('pockets keep their own passes by default', () => {
    const plan = planOf([op('a', 't1', 'pocket'), op('b', 't1', 'pocket')])
    syncPasses(plan)
    expect(plan.setups[0]!.passes.map((p) => p.targets.length)).toEqual([1, 1, 1, 1])
  })

  it('a target whose tool changed leaves the shared pass with its own values', () => {
    const shared = pass('a.drill', 'drill', ['a', 'b'])
    shared.targets[1]!.overrides = { peckDepth: mm(2) }
    const setup = {
      operations: [],
      passes: [shared, pass('c.drill', 'drill', ['c'])],
    } as unknown as SetupDTO
    separateUnlike(setup, (x, y) => !(x === 'a' && y === 'b'))
    expect(ids(setup.passes)).toEqual([
      ['a.drill', ['a']],
      ['b.drill', ['b']],
      ['c.drill', ['c']],
    ])
    expect(setup.passes[1]!.params).toEqual({ peckDepth: mm(2) })
  })
})

describe('a slope beside a flat pocket (DF1207)', () => {
  const beside = new Map([['s', ['f']]])
  const both = (first: string, then: string) => [
    pass(`${first}.clear`, 'clear', [first]),
    pass(`${first}.walls`, 'walls', [first]),
    pass(`${then}.clear`, 'clear', [then]),
    pass(`${then}.walls`, 'walls', [then]),
  ]

  it('is not shared between the passes of the pocket it falls into', () => {
    const passes = both('f', 's')
    expect(share(passes, passes[2]!, passes[0]!, 's', { sameCut: alike, beside })).toEqual({
      refused: 'dependency',
    })
    expect(shareWhereSafe(passes, { sameCut: alike, beside })).toEqual(passes)
  })

  it('shares with a pocket cut after it, and with others', () => {
    const passes = both('s', 'f')
    expect(ids(shareWhereSafe(passes, { sameCut: alike, beside }))).toEqual([
      ['s.clear', ['s', 'f']],
      ['s.walls', ['s', 'f']],
    ])
    expect(shareWhereSafe(both('g', 's'), { sameCut: alike, beside })).toHaveLength(2)
  })
})

describe('separating shared passes (DF1207)', () => {
  const shared = [
    pass('a.clear', 'clear', ['a', 'b']),
    pass('a.walls', 'walls', ['a', 'b']),
    pass('c.drill', 'drill', ['c', 'd']),
    pass('a.slope', 'slope', ['a']),
  ]

  it('all of an operation: its passes come together; its own values stay its own', () => {
    const own = structuredClone(shared)
    own[0]!.targets[1]!.overrides = { direction: 'conventional' }
    const got = separatePasses(own, ['a.clear', 'a.walls'])
    expect(ids(got)).toEqual([
      ['a.clear', ['a']],
      ['a.walls', ['a']],
      ['a.slope', ['a']],
      ['b.clear', ['b']],
      ['b.walls', ['b']],
      ['c.drill', ['c', 'd']],
    ])
    expect(got[0]!.params).toEqual({})
    expect(got[3]!.params).toEqual({ direction: 'conventional' })
    expect(got[3]!.targets).toEqual([{ op: 'b' }])
  })

  it('a pass with its own tool keeps its place', () => {
    const tooled = [...shared.slice(0, 3), { ...shared[3]!, tool: 'v' }]
    expect(ids(separatePasses(tooled, ['a.clear', 'a.walls'])).at(-1)).toEqual(['a.slope', ['a']])
  })

  it('one of them: split where it is while another is still shared; unknown and skin stay', () => {
    expect(ids(separatePasses(shared, ['a.clear']))).toEqual([
      ['a.clear', ['a']],
      ['b.clear', ['b']],
      ['a.walls', ['a', 'b']],
      ['c.drill', ['c', 'd']],
      ['a.slope', ['a']],
    ])
    const skin = [pass('a.skin', 'skin', ['a', 'b'])]
    expect(separatePasses(skin, ['a.skin'])).toEqual(skin)
  })

  it('sharedApart: the shared passes that keep an operation’s passes apart', () => {
    expect(sharedApart(shared)).toEqual(['a.clear', 'a.walls'])
  })
})

describe('moving a pass takes along what it may not pass (DF1209)', () => {
  const list = [
    pass('a.clear', 'clear', ['a']),
    pass('a.walls', 'walls', ['a']),
    pass('b.clear', 'clear', ['b']),
    pass('b.walls', 'walls', ['b']),
    pass('c.drill', 'drill', ['c']),
  ]
  const moved = (from: number, to: number, l = list) => movePass(l, from, to).map((p) => p.id)

  it('a clearing down takes its walls, walls up take their clearing', () => {
    expect(moved(0, 4)).toEqual(['b.clear', 'b.walls', 'c.drill', 'a.clear', 'a.walls'])
    expect(moved(0, 2)).toEqual(['b.clear', 'a.clear', 'a.walls', 'b.walls', 'c.drill'])
    expect(moved(3, 0)).toEqual(['b.clear', 'b.walls', 'a.clear', 'a.walls', 'c.drill'])
    // only its own on the way: nothing changes
    expect(moved(0, 1)).toEqual(list.map((p) => p.id))
  })

  it('a pass free to go moves alone', () => {
    expect(moved(1, 3)).toEqual(['a.clear', 'b.clear', 'b.walls', 'a.walls', 'c.drill'])
    expect(moved(4, 0)).toEqual(['c.drill', 'a.clear', 'a.walls', 'b.clear', 'b.walls'])
  })

  it('through a shared pass: what must follow it comes too; a skin pass never', () => {
    const shared = [
      pass('a.clear', 'clear', ['a']),
      pass('a.walls', 'walls', ['a', 'b']),
      pass('b.slope', 'slope', ['b']),
      pass('c.drill', 'drill', ['c']),
      pass('a.skin', 'skin', ['a']),
    ]
    expect(moved(0, 3, shared)).toEqual(['c.drill', 'a.clear', 'a.walls', 'b.slope', 'a.skin'])
    expect(moved(0, 4, shared).slice(0, 2)).toEqual(['c.drill', 'a.skin'])
  })
})
