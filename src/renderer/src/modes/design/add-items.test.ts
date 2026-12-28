// Add lists in parity with the core (hardening DF98): every design add command of the project
// registry is an Add item or named in NOT_ADDED with where it is offered instead; every item's
// command exists; each surface offers every item unless ADD_EXCEPTIONS says why not. The rendered
// surfaces are compared in Design.test.tsx ("every Add list offers the same items").
// Doc: docs/conventions/ui.md#add-lists-df98
import { describe, expect, it } from 'vitest'
import { None } from '../../../../shared/result'
import { PROJECT_COMMANDS } from '../../../../core/commands/registry'
import {
  ADD_EXCEPTIONS,
  ADD_ITEMS,
  addItemLabel,
  addItemsFor,
  NOT_ADDED,
  partRefusal,
  planeRefusal,
  type AddSurface,
} from './add-items'
import { addRefusalText } from './useAddOperation'

const SURFACES: readonly AddSurface[] = ['menu', 'empty', 'face']
const addCommands = PROJECT_COMMANDS.map((c) => c.name).filter((n) =>
  /^design\.[a-zA-Z]+\.add$/.test(n),
)
// DF185: a folded feature tool (add without featureId) can be an item
const setCommands = PROJECT_COMMANDS.map((c) => c.name).filter((n) =>
  /^design\.[a-zA-Z]+\.set$/.test(n),
)

describe('Add items (DF98)', () => {
  it('every design add command is an Add item or explicitly offered elsewhere', () => {
    const items = new Set(ADD_ITEMS.map((i) => i.command))
    const missing = addCommands.filter((n) => !items.has(n) && NOT_ADDED[n] === undefined)
    expect(missing).toEqual([])
  })

  it('every item and every exception names a registered command', () => {
    const known = new Set([...addCommands, ...setCommands])
    for (const i of ADD_ITEMS) expect(known.has(i.command), i.command).toBe(true)
    for (const n of Object.keys(NOT_ADDED)) expect(known.has(n), n).toBe(true)
  })

  it('every surface offers every item, in one order, unless an exception says why', () => {
    for (const s of SURFACES) {
      const left = ADD_ITEMS.filter((i) => !addItemsFor(s).includes(i)).map((i) => i.id)
      expect(left, s).toEqual(Object.keys(ADD_EXCEPTIONS[s]))
      for (const why of Object.values(ADD_EXCEPTIONS[s])) expect(why, s).toMatch(/\S/)
    }
    // Pattern was missing from the empty list and the face; a layer joint is in the menu only
    expect(SURFACES.map((s) => addItemsFor(s).length)).toEqual([15, 14, 14])
    // DF1596: the edges of the block itself can be broken
    const empty = addItemsFor('empty').map((i) => i.id)
    expect(empty).toEqual(expect.arrayContaining(['chamfer', 'fillet']))
  })

  it('labels each item once per surface', () => {
    for (const s of SURFACES) {
      const labels = ADD_ITEMS.map((i) => addItemLabel(i.id, s))
      expect(new Set(labels).size, s).toBe(labels.length)
    }
    expect(ADD_ITEMS.map((i) => addItemLabel(i.id, 'face'))).toContain('Add pattern here')
    expect(ADD_ITEMS.map((i) => addItemLabel(i.id, 'empty'))).toContain('Add pattern')
    // engraved-patterns.md E1: Line among the operations
    expect(ADD_ITEMS.map((i) => addItemLabel(i.id, 'menu'))).toContain('Line')
  })
})

describe('Add on a plane (SM-10e, DF406)', () => {
  const plane = {
    id: 'plane1',
    label: 'Plane 1',
    direction: '+z',
    faceZ: 0,
    stockFace: false,
    plane: 'plane1',
  } as const
  const floor = { ...plane, id: 'pocket1.floor', label: 'Pocket 1 floor', faceZ: -3 }

  it('a plane takes a facing on itself, a pocket, a drilling, a bolt hole and a profile', () => {
    const taken = ADD_ITEMS.filter((i) => planeRefusal(i.id, plane) === undefined).map((i) => i.id)
    expect(taken).toEqual(
      expect.arrayContaining(['facing', 'pocket', 'drilling', 'hole', 'profile']),
    )
    expect(planeRefusal('facing', floor)).toBe(
      'A plane takes facing, pocket, drilling, bolt hole and profile',
    )
    expect(planeRefusal('hole', floor)).toBeUndefined()
    expect(planeRefusal('pattern', plane)).toBeDefined()
  })
})

describe('refused Adds (UXD-13)', () => {
  it('a layer joint needs the cut-out profile', () => {
    const loaded = (operations: readonly object[]) =>
      ({ loaded: { part: { operations } } }) as never
    expect(partRefusal('joint', loaded([]))).toBe('Needs a through outside profile')
    const cutOut = { kind: 'profile', side: 'outside', depth: None, owner: None }
    expect(partRefusal('joint', loaded([cutOut]))).toBeUndefined()
    expect(partRefusal('pocket', loaded([]))).toBeUndefined()
    // a part that does not load says so elsewhere
    expect(partRefusal('joint', { loaded: undefined })).toBeUndefined()
  })

  it('the reason names the field, not the item that was not made', () => {
    const e = (path: (string | number)[]) =>
      addRefusalText({
        code: 'model.invariant',
        message: '1 invalid value(s)',
        issues: [{ path, rule: 'x', message: 'no cut-out profile' }],
      } as never)
    expect(e(['features', 'joint1', 'outline'])).toBe('outline: no cut-out profile')
    expect(e(['features', 'joint1'])).toBe('no cut-out profile')
    expect(e(['depth'])).toBe('depth: no cut-out profile')
    expect(addRefusalText({ code: 'model.invariant', message: 'x', issues: [] } as never)).toMatch(
      /\S/,
    )
  })
})
