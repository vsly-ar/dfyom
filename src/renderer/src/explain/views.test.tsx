// The first CNC views of the active (i) (hardening DF228 RL5, docs/conventions/info-tips.md#adoption):
// the pure geometry and each view's text alternative, with axe.
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { rctf } from '../../../core/feeds-speeds/formulas'
import { loadAngle } from '../../../core/toolpath/region-adaptive'
import {
  ChipThinningChart,
  HomingAnim,
  homingCornerOf,
  homingPose,
  OptimalLoadSketch,
  optimalLoadAngle,
  OverrideChart,
  overrideMarks,
  PlateSketch,
  PROBE_CYCLE,
  ProbeCycleAnim,
  probeTip,
  SetterSketch,
  sketchTiles,
  thinning,
  TileSketch,
} from '.'

describe('homing', () => {
  it('names the corner $23 homes to', () => {
    expect(homingCornerOf(0)).toBe('backRight')
    expect(homingCornerOf(1)).toBe('backLeft')
    expect(homingCornerOf(2)).toBe('frontRight')
    expect(homingCornerOf(3)).toBe('frontLeft')
  })

  it('raises Z first, reaches the corner, then pulls off', () => {
    const pull = { x: 0.05, y: 0.05, z: 0.05 }
    const start = homingPose(0, 'backRight', pull)
    expect(start.z).toBeGreaterThan(0.5)
    const zTop = homingPose(0.3, 'backRight', pull)
    expect(zTop.z).toBeCloseTo(0)
    expect(zTop.zSwitch).toBe(true)
    expect(zTop.x).toBeCloseTo(start.x)
    const touch = homingPose(0.7, 'backRight', pull)
    expect([touch.x, touch.y]).toEqual([1, 1])
    expect(touch.xySwitch).toBe(true)
    const end = homingPose(1, 'frontLeft', pull)
    expect(end.x).toBeCloseTo(0.05)
    expect(end.y).toBeCloseTo(0.05)
    expect(end.xySwitch).toBe(false)
  })

  it('draws the cycle with the controller rates', async () => {
    renderUi(
      <HomingAnim
        input={{ travel: [300, 200, 80], homingMask: 0, pullOff: 2, seek: 1500, feed: 100 }}
        units="mm"
      />,
    )
    const img = screen.getAllByRole('img')[0]!
    expect(img.getAttribute('aria-label')).toMatch(/2 mm/)
    expect(img.getAttribute('aria-label')).toMatch(/1500/)
    await expectNoAxeViolations()
  })
})

describe('probe Z', () => {
  it('seeks down to the plate, backs off, touches slowly and retracts', () => {
    const c = PROBE_CYCLE
    expect(probeTip(0, 10, c)).toEqual({ tip: 20, phase: 'seek' })
    expect(probeTip(0.4, 10, c).tip).toBeCloseTo(10)
    expect(probeTip(0.5, 10, c)).toEqual({ tip: 10 + c.backOff, phase: 'slow' })
    expect(probeTip(0.8, 10, c).tip).toBeCloseTo(10)
    expect(probeTip(1, 10, c)).toEqual({ tip: 10 + c.retract, phase: 'retract' })
  })

  it('draws the plate and the cycle', async () => {
    renderUi(
      <>
        <PlateSketch thickness={10} units="mm" />
        <ProbeCycleAnim thickness={10} units="mm" />
      </>,
    )
    const names = screen.getAllByRole('img').map((e) => e.getAttribute('aria-label') ?? '')
    expect(names.some((n) => /10 mm/.test(n))).toBe(true)
    expect(names.some((n) => /150/.test(n))).toBe(true)
    await expectNoAxeViolations()
  })
})

describe('tool setter', () => {
  it('draws a measured setter below the stock top and an unmeasured one', async () => {
    const { unmount } = renderUi(<SetterSketch height={-8} stockThickness={12} units="mm" />)
    expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/8 mm/)
    await expectNoAxeViolations()
    unmount()
    renderUi(<SetterSketch height={undefined} stockThickness={undefined} units="inch" />)
    expect(screen.getByRole('img')).toBeInTheDocument()
    await expectNoAxeViolations()
  })
})

describe('overrides', () => {
  const feed = {
    which: 'feed' as const,
    range: { min: 10, max: 200 },
    programmed: 1000,
    machineMax: 1500,
    value: 100,
  }

  it('caps the allowed band at the machine max and marks it', () => {
    const { marks, y } = overrideMarks(feed, 'mm')
    expect(marks[0]).toMatchObject({ kind: 'band', from: 10, to: 150 })
    expect(marks.some((m) => m.kind === 'marker' && m.at === 150)).toBe(true)
    expect(marks.some((m) => m.kind === 'band' && m.axis === 'y' && m.from === 1500)).toBe(true)
    expect(y?.max).toBeGreaterThanOrEqual(2000)
  })

  it('is the range strip without a running program', () => {
    const { marks, y } = overrideMarks({ ...feed, programmed: undefined }, 'mm')
    expect(y).toBeUndefined()
    expect(marks.find((m) => m.kind === 'line')).toBeUndefined()
  })

  it('shows inch feeds in in/min', () => {
    const { y } = overrideMarks(feed, 'inch')
    expect(y?.unit).toMatch(/in/)
  })

  it('draws the chart', async () => {
    renderUi(<OverrideChart input={feed} units="mm" />)
    expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/1000/)
    await expectNoAxeViolations()
  })
})

// Hardening DF228 RL10 (Plan): the Tiling (i)'s sketch from the core's layout
describe('tiles', () => {
  it('lays out the tiles as the plan does: window = travel − 2 × margin, step = window − overlap', () => {
    // 560 mm on 320 mm travel, 5 mm margins, 50 mm overlap: window 310, step 260, 2 tiles
    expect(sketchTiles({ length: 560, axis: 'X', travel: 320, overlap: 50, margin: 5 })).toEqual({
      window: 310,
      step: 260,
      count: 2,
    })
    // a stored tiling wins; a refused layout is one window
    const tiles = { window: 300, step: 250, count: 3 }
    expect(sketchTiles({ length: 800, axis: 'Y', tiles })).toBe(tiles)
    expect(sketchTiles({ length: 100, axis: 'X', travel: 320, overlap: 50, margin: 5 }).count).toBe(
      1,
    )
  })

  it('draws the stock and its tiles with the push and overlap in the text alternative', async () => {
    renderUi(
      <TileSketch
        input={{ length: 560, axis: 'X', travel: 320, overlap: 50, margin: 5 }}
        units="mm"
      />,
    )
    const img = screen.getByRole('img')
    expect(img.getAttribute('aria-label')).toBe(
      'The stock is 560 mm along X, cut in 2 tiles of 310 mm: the stock is pushed 260 mm between tiles, and neighbouring tiles share 50 mm.',
    )
    expect(img).toHaveTextContent('Tile 2')
    await expectNoAxeViolations()
  })
})

describe('adaptive (AC6)', () => {
  const input = { diameter: 6, ae: 0.72, chipLoad: 0.05 }

  it('takes φ and the thinning factor from the core functions the generator and feeds use', () => {
    expect(optimalLoadAngle(input)).toBeCloseTo(loadAngle(0.72, 3), 6)
    expect(thinning(input)).toBeCloseTo(rctf(0.72, 6), 9)
    // a half-diameter cut: 90°, no thinning
    expect(optimalLoadAngle({ diameter: 6, ae: 3 })).toBeCloseTo(90, 6)
    expect(thinning({ diameter: 6, ae: 3 })).toBe(1)
  })

  it('draws the optimal load with a_e, its share of Ø and φ in the text alternative', async () => {
    renderUi(<OptimalLoadSketch input={input} units="mm" />)
    const img = screen.getByRole('img')
    const phi = Math.round(optimalLoadAngle(input))
    expect(img.getAttribute('aria-label')).toMatch(/0\.72 mm \(12 % of the diameter\)/)
    expect(img.getAttribute('aria-label')).toContain(`over ${phi}°`)
    expect(screen.getByTestId('optimal-load-arc')).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('charts the chip along the engaged angle: raised by the factor, thickest at the slot’s', async () => {
    renderUi(<ChipThinningChart input={input} units="mm" />)
    const k = thinning(input)
    const label = screen.getByRole('img').getAttribute('aria-label') ?? ''
    expect(label).toContain(`${Number(k.toFixed(2))} ×`)
    // the slot's chip load is the programmed one ÷ the factor
    expect(label).toContain(`Chip load ${Number((0.05 / k).toFixed(3))} mm`)
    await expectNoAxeViolations()
  })

  it('draws no chart without a chip load', () => {
    const { container } = renderUi(
      <ChipThinningChart input={{ diameter: 6, ae: 0.72 }} units="mm" />,
    )
    expect(container.querySelector('svg')).toBeNull()
  })
})
