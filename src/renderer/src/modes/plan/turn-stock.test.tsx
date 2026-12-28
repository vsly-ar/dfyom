// Spec: docs/modes/alignment.md#how-to-turn-the-stock-df1604
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DIRECTIONS, type Direction } from '../../../../core/geometry/face'
import { setupMotion, setupTurn, turnFromPrevious } from '../../../../core/plan/setup-header'
import type { SetupDTO, SetupRotation } from '../../../../core/plan/plan.dto'
import { setupFrame, setupOrientation } from '../../../../core/toolpath/wcs'
import { runMessages } from '../../messages/run'
import { setupTurnMessages } from '../../messages/setup-turn'
import { TurnPicture, turnPath } from './TurnPicture'

const stock = { length: 200, width: 110, thickness: 18 }
const ROTATIONS: SetupRotation[] = [0, 90, 180, 270]
type V = [number, number, number]
const poses = DIRECTIONS.flatMap((d) => ROTATIONS.map((r) => ({ d, r })))
const setup = ({ d, r }: { d: Direction; r: SetupRotation }, id = 's') =>
  ({ id, name: id, direction: d, rotation: r, operations: [] }) as unknown as SetupDTO

/** What a person does with the stock, from the words alone (X right, Y away, Z up). */
const HANDS: Record<string, (p: V) => V> = {
  'front edge to the back': ([x, y, z]) => [x, -y, -z],
  'left edge to the right': ([x, y, z]) => [-x, y, -z],
  // the top goes to the back, the front side comes up
  'tip it back: front side up': ([x, y, z]) => [x, z, -y],
  'tip it forward: back side up': ([x, y, z]) => [x, -z, y],
  'tip it left: right side up': ([x, y, z]) => [-z, y, x],
  'tip it right: left side up': ([x, y, z]) => [z, y, -x],
  'a quarter turn counter-clockwise': ([x, y, z]) => [-y, x, z],
  'a quarter turn clockwise': ([x, y, z]) => [y, -x, z],
  'half a turn': ([x, y, z]) => [-x, -y, z],
  'stays as it lies': (p) => p,
}
const byHand = (words: string, p: V): V =>
  words
    .toLowerCase()
    .replace('turn it over: ', '')
    .replace('give it ', '')
    .split(', then ')
    .reduce((q, w) => {
      const move = HANDS[w]
      if (move === undefined) throw new Error(`no such move: ${w}`)
      return move(q)
    }, p)

describe('how to turn the stock (DF1604)', () => {
  it('every pair of orientations: the words, done by hand, bring the stock to the next setup', () => {
    for (const a of poses)
      for (const b of poses) {
        const words = setupTurnMessages.words(setupTurn(setup(a), setup(b), stock))
        const [A, B] = [setupFrame(a.d, a.r, stock), setupFrame(b.d, b.r, stock)]
        // each part axis: where it points on the machine before and after
        for (const i of [0, 1, 2] as const) {
          const before: V = [A.u[i], A.v[i], A.n[i]]
          const after: V = [B.u[i], B.v[i], B.n[i]]
          byHand(words, before).forEach((v, k) =>
            expect(v, `${a.d}${a.r} to ${b.d}${b.r}: ${words}`).toBeCloseTo(after[k]!, 9),
          )
        }
      }
  })

  it('says the same as the program header', () => {
    const said = new Map<string, string>()
    for (const a of poses)
      for (const b of poses)
        said.set(
          setupMotion(setup(a), setup(b), stock),
          setupTurnMessages.words(setupTurn(setup(a), setup(b), stock)),
        )
    expect(said.get('flip about X')).toBe('Turn it over: front edge to the back')
    expect(said.get('flip about Y')).toBe('Turn it over: left edge to the right')
    expect(said.get('same orientation')).toBe('Stays as it lies')
    expect(new Set(said.values()).size).toBe(said.size)
  })

  it('the pictures: each step from how the stock lies then; the last one ends in the next setup', () => {
    for (const a of poses)
      for (const b of poses) {
        const t = turnFromPrevious([setup(a, 'a'), setup(b, 'b')], 'b', stock)!
        const sizes = t.steps.map((s) => s.size)
        if (sizes.length > 0) expect(sizes[0]).toEqual(setupOrientation(a.d, a.r, stock).size)
        for (const s of t.steps) {
          const path = turnPath(s.size, s.turn)
          const [from, to] = [path[0]!, path.at(-1)!]
          const [X, Y] = s.size
          if (s.turn.over === 'back') expect(from[1]).toBeLessThan(to[1])
          if (s.turn.over === 'front') expect(from[1]).toBeGreaterThan(to[1])
          if (s.turn.over === 'right') expect(from[0]).toBeLessThan(to[0])
          if (s.turn.over === 'left') expect(from[0]).toBeGreaterThan(to[0])
          // from the front side: counter-clockwise goes right first, clockwise left
          if (s.turn.turn === 90) expect(to[0]).toBeGreaterThan(X / 2)
          if (s.turn.turn === 270) expect(to[0]).toBeLessThan(X / 2)
          if (s.turn.up === undefined) expect(from[1]).toBeLessThan(Y / 2)
        }
      }
  })

  it('from the setup before, not from setup 1; none for the first setup and a pushed tile', () => {
    const setups = [
      setup({ d: '-z', r: 0 }, 'a'),
      setup({ d: '+z', r: 0 }, 'b'),
      setup({ d: '+z', r: 90 }, 'c'),
      { ...setup({ d: '+z', r: 90 }, 'd'), tile: { index: 1 } } as unknown as SetupDTO,
    ]
    expect(turnFromPrevious(setups, 'a', stock)).toBeUndefined()
    expect(turnFromPrevious(setups, 'b', stock)).toMatchObject({
      from: 1,
      turn: { up: 'bottom', over: 'back' },
    })
    const c = turnFromPrevious(setups, 'c', stock)!
    expect(c.from).toBe(2)
    expect(c.turn.up).toBeUndefined()
    expect(turnFromPrevious(setups, 'd', stock)).toBeUndefined()
  })

  it('the setup change card and the picture name the turn', () => {
    const t = turnFromPrevious(
      [setup({ d: '-z', r: 0 }, 'a'), setup({ d: '+z', r: 0 }, 'b')],
      'b',
      stock,
    )!
    const card = runMessages.setupChange.cards(
      2,
      'top',
      { up: 'top', corner: 'front left' },
      undefined,
      undefined,
      t,
    )[0]!
    expect(`${card.bold}${card.rest}`).toBe(
      'Turn it over: front edge to the back (from setup 1). Top face up, clamped. Jog Z+ clear first.',
    )
    render(<TurnPicture steps={t.steps} turn={t.turn} />)
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe(
      'Picture: Turn it over: front edge to the back',
    )
  })
})
