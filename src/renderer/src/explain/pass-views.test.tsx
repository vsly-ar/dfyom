// v0.7 PW16: the pass fields' sketches and the pass (i)'s views (ParamSketches.tsx, PassViews.tsx):
// the geometry through the core functions, each view's text alternative with its numbers, axe.
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { toolScallop } from '../../../core/toolpath/decorative'
import { helixTurnDrop } from '../../../core/toolpath/entry-geometry'
import type { ToolpathTool } from '../../../core/toolpath/model'
import { expectNoAxeViolations, renderUi } from '../test/render'
import {
  cutSurface,
  HelixSketch,
  LeadSketch,
  motionAt,
  motionClock,
  PassLevelsSketch,
  PassMotionAnim,
  PeckSketch,
  RampSketch,
  ScallopSketch,
} from '.'

const ball: ToolpathTool = {
  id: 't',
  type: 'ballEndMill',
  diameter: 6,
  cornerRadius: 3,
  fluteLength: 20,
}
const flat: ToolpathTool = { ...ball, type: 'flatEndMill', cornerRadius: 0 }
const alt = () => screen.getAllByRole('img')[0]!.getAttribute('aria-label') ?? ''

describe('stepover and scallop', () => {
  it('draws the envelope of the cuts: the cusp at s/2 is the core scallop', () => {
    expect(cutSurface(ball, 2, 1)).toBeCloseTo(toolScallop(ball, 2))
    expect(cutSurface(ball, 2, 0)).toBeCloseTo(0)
    expect(cutSurface(flat, 2, 1)).toBe(0)
    expect(cutSurface(ball, 2, -10)).toBeNull()
  })

  it('says the scallop of a ball, the flat floor of a flat end mill', async () => {
    renderUi(<ScallopSketch input={{ tool: ball, toolName: 'Ball 6', stepover: 2 }} units="mm" />)
    expect(alt()).toMatch(/Ball 6/)
    expect(alt()).toMatch(new RegExp(`scallop\\) ${+toolScallop(ball, 2).toFixed(2)} mm`))
    await expectNoAxeViolations()
  })

  it('a flat end mill: overlap, no scallop', () => {
    renderUi(<ScallopSketch input={{ tool: flat, toolName: 'Flat 6', stepover: 2.4 }} units="mm" />)
    expect(alt()).toMatch(/overlap 3.6 mm/)
    expect(alt()).toMatch(/flat/)
  })
})

describe('entry sketches', () => {
  it('a ramp: its run for one stepdown', async () => {
    renderUi(<RampSketch angle={3} drop={1.5} units="mm" />)
    expect(alt()).toMatch(/3°/)
    expect(alt()).toMatch(/28.62 mm sideways/)
    await expectNoAxeViolations()
  })

  it('a helix: drop per turn and whole turns', async () => {
    renderUi(<HelixSketch diameter={3} toolDiameter={6} angle={2} drop={1.5} units="mm" />)
    const per = helixTurnDrop(1.5, 2)
    expect(alt()).toMatch(new RegExp(`${+per.toFixed(2)} mm per turn`))
    expect(alt()).toMatch(/5 turns/)
    await expectNoAxeViolations()
  })

  it('a peck schedule: each peck down to the bottom', async () => {
    renderUi(
      <PeckSketch
        input={{ top: 0, bottom: -12, peck: 4, decrement: 1, minPeck: 1.5, toolDiameter: 5 }}
        units="mm"
      />,
    )
    expect(alt()).toMatch(/5 pecks of 4, 3, 2, 1.5, 1.5 mm to 12 mm/)
    await expectNoAxeViolations()
  })

  it('leads: arcs of the lead radius, straight leads, none', async () => {
    const { unmount } = renderUi(
      <LeadSketch
        input={{ lead: 'arc', leadRadius: 2, allowance: 0.3, toolDiameter: 6 }}
        units="mm"
      />,
    )
    expect(alt()).toMatch(/quarter arcs of R2 mm/)
    await expectNoAxeViolations()
    unmount()
    renderUi(<LeadSketch input={{ lead: 'none', allowance: 0.3, toolDiameter: 6 }} units="mm" />)
    expect(alt()).toMatch(/without leads/)
  })
})

describe('pass views', () => {
  const paths = [
    {
      kind: 'rapid' as const,
      points: [
        [0, 0],
        [10, 0],
      ] as const,
    },
    {
      kind: 'cut' as const,
      points: [
        [10, 0],
        [10, 10],
        [0, 10],
      ] as const,
    },
  ]

  it('clocks the moves, rapids quicker than cuts', () => {
    const c = motionClock(paths)
    expect(c.length).toBeCloseTo(20)
    // the 10 mm rapid takes 0.15 of a cut's time
    const rapidEnd = c.points[1]!.t
    expect(rapidEnd).toBeCloseTo(1.5 / 21.5)
    expect(motionAt(c.points, 1)).toEqual([0, 10])
    expect(motionAt(c.points, 0)).toEqual([0, 0])
  })

  it('animates the pass with its text alternative; a shared pass names the others', async () => {
    renderUi(
      <PassMotionAnim
        input={{
          paths,
          others: [
            [
              [20, 0],
              [30, 0],
            ],
          ],
          toolDiameter: 6,
          targets: 2,
          levels: 3,
        }}
        units="mm"
      />,
    )
    expect(alt()).toMatch(/20 mm of cut over 3 levels/)
    expect(alt()).toMatch(/1 other operation/)
    expect(screen.getByTestId('pass-motion-tool')).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('draws the levels with each step', async () => {
    renderUi(
      <PassLevelsSketch input={{ levels: [-1.5, -3, -4], width: 30, tool: flat }} units="mm" />,
    )
    expect(alt()).toMatch(/3 levels down to 4 mm, steps of 1.5, 1.5, 1 mm/)
    await expectNoAxeViolations()
  })
})
