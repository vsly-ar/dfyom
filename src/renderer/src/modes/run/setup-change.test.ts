// @module-tag heavy
// Hardening DF291: the setup-change prompt says what the exported program's header says. A plan on
// the 100 × 60 × 30 block with a top setup, a side setup (a pocket on the front face) and a 15°
// tilted setup (the SM-10c plane over the front edge of the top face, on a sine vise): each setup
// exported, its header read, and the prompt's cards and "Zero to set" built from the same plan
// (`setupInstructions` → `setupChangeWords` → `runMessages.setupChange`): the corner, the face Z0
// is on, the stock on the machine, a tilted setup's angle, fixture, hinge edge, its side on the
// machine, the corner on the hinge's end and Z0 below the highest point.
// Doc: docs/modes/run.md#tool-and-setup-change-dialogs-df206
import { describe, expect, it } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { tiltedPlan } from '../../../../core/plan/tilted.fixture'
import { expectOk } from '../../../../shared/testing/result'
import { runMessages } from '../../messages/run'
import { setupInstructions } from './plan-info'
import { setupChangeWords } from './setup-change'

const m = runMessages.setupChange

const text = (c: { bold: string; rest: string }) => c.bold + c.rest

/** One header comment's text after its prefix, e.g. `Work zero G54 X0 Y0: `. */
function line(program: string, prefix: string): string {
  const hit = program.split('\n').find((l) => l.startsWith(`(${prefix}`))
  expect(hit, `a "${prefix}" line in\n${program.slice(0, 1500)}`).toBeDefined()
  return hit!.slice(prefix.length + 1, -1)
}

describe('the setup-change prompt matches the export header (DF291)', () => {
  it('top, side and tilted setups: zero corner, Z reference, fixture, angle and hinge', async () => {
    const t = await tiltedPlan({ side: true })
    const setups = () => t.d.doc.plans[t.planId]!.setups
    const tilted = setups().find((s) => s.plane !== undefined)!
    await t.run('plan.setup.update', { planId: t.planId, setupId: tilted.id, fixture: 'sineVise' })
    expect(setups().map((s) => s.direction ?? '+z')).toEqual(['-y', '+z', '+z'])
    for (const [i, setup] of setups().entries()) {
      expectOk(
        await t.d.dispatch(
          'plan.export',
          { planId: t.planId, setupId: setup.id, target: `/out/s${i}.nc` },
          t.ui,
        ),
      )
      const program = t.written.at(-1)!
      const plan = t.d.doc.plans[t.planId]!
      const { header } = setupInstructions(plan, setup.id, 'mm')!
      const words = setupChangeWords(header, setup, 'mm')
      const cards = m.cards(i + 1, header.up, words.zero, undefined, words.tilt).map(text)
      const fact = m.zeroFact(words.zero)
      // the faces and the stock on the machine, as the header writes them
      expect(line(program, 'Faces: ')).toBe(
        `${header.up} up, ${header.front} towards you, ${header.right} on the right`,
      )
      const [x, y, z] = header.stock.map((v) => v.toFixed(3).replace(/\.?0+$/, ''))
      expect(line(program, 'Stock ')).toBe(`X ${x} Y ${y} Z ${z} mm on the machine`)
      if (setup.plane === undefined) {
        // an axis setup: the corner of the up face and Z0 on it
        const corner = line(program, 'Work zero G54 X0 Y0: ')
        expect(corner).toMatch(new RegExp(`^[a-z]+-[a-z]+ corner of the ${header.up} face$`))
        expect(cards[1]).toContain(`on the ${header.up} face`)
        expect(cards[1]).toContain(`at its ${corner.replace(` of the ${header.up} face`, '')}`)
        expect(fact).toContain(`at the ${corner}`)
        expect(line(program, 'Z0 on the ')).toMatch(new RegExp(`^${header.up} face`))
        expect(fact).toContain(`Z0 on the ${header.up} face`)
        expect(line(program, 'That corner sits ')).toBe('front left on the machine')
        expect(fact).toContain('(front left on the machine)')
        // the side setup is the front face up, its corner the part's bottom left (M7)
        if (setup.direction === '-y') expect(corner).toBe('bottom-left corner of the front face')
        continue
      }
      // the tilted setup: the angle, the hinge edge and the fixture of the Tilt and Fixture lines
      const tilt = line(program, 'Tilt: ')
      expect(tilt).toBe(`Bevel, 15 deg about the ${words.tilt!.edge}`)
      expect(words.tilt!.edge).toBe('front edge of the top face')
      expect(line(program, 'Fixture: ')).toBe(
        'sine vise under the stock, the plane level on the machine',
      )
      expect(cards[0]).toBe(
        'Set the sine vise to 15°: top face up, the front edge of the top face on the low side, towards you. Jog Z+ clear first.',
      )
      expect(line(program, 'Hinge edge ')).toBe('towards you, on the low side of the fixture')
      // the zero: the corner seen from above, the hinge's left end, Z0 on the plane
      expect(line(program, 'Work zero G54 X0 Y0: ')).toBe(
        'front-left corner of the stock seen from above',
      )
      expect(line(program, 'That corner is the ')).toBe('left end of the hinge edge')
      const below = line(program, 'Z0 on the plane: ').replace(
        " below the stock's highest point",
        '',
      )
      expect(below).toMatch(/^\d+\.\d+ mm$/)
      expect(cards[1]).toBe(
        `Set the work zero: X0 Y0 at the left end of the hinge edge (the front-left corner seen from above), Z0 on the plane: on the hinge edge, ${below} below the stock’s highest point.`,
      )
      expect(fact).toBe(
        `X0 Y0 at the left end of the hinge edge · Z0 on the plane, ${below} below the highest point`,
      )
      // not the axis setup's words
      expect(cards.join(' ')).not.toMatch(/on the top: X and Y|Z0 on its surface/)
    }
    expect(t.written).toHaveLength(3)

    // a tilted setup's zero moved off the corner: the header and the prompt give the offset
    await t.run('plan.setup.update', {
      planId: t.planId,
      setupId: tilted.id,
      zero: { at: ['10', '5'] },
    })
    expectOk(
      await t.d.dispatch(
        'plan.export',
        { planId: t.planId, setupId: tilted.id, target: '/out/moved.nc' },
        t.ui,
      ),
    )
    const program = t.written.at(-1)!
    expect(line(program, 'Corner: ')).toBe('front-left corner of the stock seen from above')
    expect(line(program, 'Work zero G54 X0 Y0: ')).toBe('X 10 Y 5 mm from that corner')
    const { header } = setupInstructions(t.d.doc.plans[t.planId]!, tilted.id, 'mm')!
    const words = setupChangeWords(header, tilted, 'mm')
    expect(text(m.cards(3, header.up, words.zero, undefined, words.tilt)[1]!)).toMatch(
      /^Set the work zero: X0 Y0 at X 10\.000 mm, Y 5\.000 mm from the front-left corner of the stock seen from above, Z0 on the plane/,
    )
    expect(m.zeroFact(words.zero)).toMatch(
      /^X0 Y0 at X 10\.000 mm, Y 5\.000 mm from the front-left/,
    )
  }, 240_000)
})

describe('the setup change shows the stock height left (DF586)', () => {
  it('the top setup after a 2 mm bottom facing: Z is the raw height less 2; a side setup has none', async () => {
    const s = await planSetup()
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '2' })
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = s.d.doc.plans[planId]!
    const [first, second] = plan.setups
    const a = setupInstructions(plan, first!.id, 'mm')!
    const b = setupInstructions(plan, second!.id, 'mm')!
    expect(a.heightLeft).toBe(a.header.stock[2])
    expect(b.heightLeft).toBeCloseTo(b.header.stock[2] - 2, 9)
    const t = await tiltedPlan({ side: true })
    const side = t.d.doc.plans[t.planId]!.setups.find((x) => x.direction === '-y')!
    expect(setupInstructions(t.d.doc.plans[t.planId]!, side.id, 'mm')!.heightLeft).toBeUndefined()
  })
})
