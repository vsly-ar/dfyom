// @module-tag heavy
// Hardening DF291: the setup-change picture of a tilted setup shows the stock posed on its fixture
// (the glyph Plan draws, taken into the WCS), its top the face facing most up and the work zero at
// the hinge edge's end; an axis setup keeps the upright box. axe.
// Doc: docs/modes/run.md#tool-and-setup-change-dialogs-df206
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { tiltedPlan } from '../../../../core/plan/tilted.fixture'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { runMessages } from '../../messages/run'
import { setupInstructions, setupPlacement } from './plan-info'
import { SetupPicture } from './SetupChangeDialog'
import { setupChangeWords } from './setup-change'

describe('SetupPicture (DF291)', () => {
  it('a tilted setup: the stock on its fixture; an axis setup: upright', async () => {
    const t = await tiltedPlan()
    const plan = t.d.doc.plans[t.planId]!
    const [top, tilted] = plan.setups
    const posed = setupInstructions(plan, tilted!.id, 'mm')!
    expect(posed.posed?.fixture?.edges.length).toBeGreaterThan(0)
    // the box in the WCS: the corner at the hinge's left end is the work zero, on the plane
    const corner = posed.posed!.box.find((p) => p.every((c) => Math.abs(c) < 1e-6))
    expect(corner).toBeDefined()
    // nothing of the stock in front of or left of the corner, and the stock above the plane
    expect(Math.min(...posed.posed!.box.map((p) => p[0]))).toBeGreaterThan(-1e-6)
    expect(Math.min(...posed.posed!.box.map((p) => p[1]))).toBeGreaterThan(-1e-6)
    expect(Math.max(...posed.posed!.box.map((p) => p[2]))).toBeCloseTo(posed.header.tilt!.top, 6)
    const placed = setupPlacement(plan, tilted!.id, 'mm')!
    const words = setupChangeWords(posed.header, tilted, 'mm')
    const { container } = renderUi(
      <>
        <SetupPicture
          orientation={placed.orientation}
          zero={[0, 0]}
          zeroText={runMessages.setupChange.pictureZero(words.zero)}
          posed={posed.posed}
          tilt={posed.header.tilt!.fixture}
        />
        <SetupPicture orientation={setupPlacement(plan, top!.id, 'mm')!.orientation} />
      </>,
    )
    const [tiltedSvg, axisSvg] = screen.getAllByRole('img')
    expect(tiltedSvg).toHaveAccessibleName(
      'The stock on the machine on the wedge: top face up, front face towards you, right face on the right. The work zero is the left end of the hinge edge.',
    )
    expect(tiltedSvg).toHaveAttribute('data-posed')
    expect(tiltedSvg!.querySelectorAll('[data-fixture] line').length).toBeGreaterThan(0)
    expect(axisSvg).not.toHaveAttribute('data-posed')
    expect(axisSvg!.querySelector('[data-fixture]')).toBeNull()
    expect(container.querySelectorAll('polygon').length).toBeGreaterThan(6)
    await expectNoAxeViolations()
  })
})
