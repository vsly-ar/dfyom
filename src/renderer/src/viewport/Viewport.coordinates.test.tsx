// Hardening DF616–DF619: the 3D view's coordinate tool around its scene layer. WebGL does not run
// in jsdom: the canvas and the scene are stubbed as in Viewport.test.tsx, and `Coord3d` (which
// raycasts) is replaced by its pins drawn with the real `CoordPinView` and the Viewport's
// readings, its clicks driven through `coord.pin`. Doc: docs/conventions/ui.md#coordinates-df616df619
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Placement } from '../../../core/geometry/model'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { CoordPinView, type CoordReading } from './CoordinateTool'
import type { CoordPin } from './coordinate-pins'
import { sampleMesh, SAMPLE_STOCK } from './sample-mesh'
import { Viewport } from './Viewport'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']}>{children}</div>
  ),
}))
vi.mock('./Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))
vi.mock('./ViewCube', () => ({ ViewCube: () => null }))
vi.mock('./Measure3d', () => ({ Measure3d: () => <div data-testid="measure-3d" /> }))
type Vec3 = [number, number, number]
const coord = vi.hoisted(() => ({
  pin: null as null | ((p: Vec3 | null) => void),
  read: null as null | ((p: Vec3) => CoordReading),
}))
vi.mock('./Coord3d', () => ({
  Coord3d: (p: {
    pins: readonly CoordPin<Vec3>[]
    selected: number | null
    copied: number | null
    onPin(p: Vec3 | null): void
    onCopy(id: number): void
    read(p: Vec3): CoordReading
  }) => {
    coord.pin = p.onPin
    coord.read = p.read
    return (
      <div data-testid="coord-3d">
        {p.pins.map((x) => (
          <CoordPinView
            key={x.id}
            reading={p.read(x.at)}
            selected={x.id === p.selected}
            copied={x.id === p.copied}
            onCopy={() => p.onCopy(x.id)}
          />
        ))}
      </div>
    )
  },
}))

const mesh = sampleMesh()
const writeText = vi.fn<(text: string) => Promise<void>>()

/** The clipboard the copy writes to (after rendering: user-event's setup brings its own). */
function stubClipboard(): void {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
}

beforeEach(() => {
  writeText.mockReset()
  writeText.mockResolvedValue(undefined)
})
afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard')
})

const pins = () => screen.queryAllByTestId('coord-pin')

describe('Viewport coordinate tool (DF616)', () => {
  it('C turns it on in Design: part frame, pins, copy on a click, Delete, Clear pins, Esc ends', async () => {
    const onSelect = vi.fn()
    const { user } = renderUi(
      <Viewport mesh={mesh} stock={SAMPLE_STOCK} units="mm" onSelect={onSelect} />,
    )
    stubClipboard()
    const region = screen.getByRole('region', { name: '3D viewport' })
    fireEvent.keyDown(region, { key: 'c' })
    expect(region).toHaveAttribute('data-coordinates', 'part')
    expect(screen.getByRole('button', { name: 'Coordinates' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByTestId('coord-banner')).toHaveTextContent('Click to pin a point · Esc ends')

    // a click pins the point; a second pin; a click on nothing pins nothing
    act(() => coord.pin?.([12.5, -3, 0]))
    act(() => coord.pin?.([40, 25.25, -4]))
    act(() => coord.pin?.(null))
    expect(pins()).toHaveLength(2)
    expect(pins()[0]).toHaveTextContent('Part · mmX 12.500 Y −3.000 Z 0.000')
    expect(screen.getByTestId('coord-banner')).toHaveTextContent('2 pins')
    expect(screen.getByTestId('coord-note')).toHaveTextContent('Part X 40.000 Y 25.250 Z −4.000')
    expect(onSelect).not.toHaveBeenCalled()
    await expectNoAxeViolations()

    // a click on a label copies its reading (ASCII minus) and selects the pin
    await user.click(screen.getByRole('button', { name: /^Pin, Part X 12\.500/ }))
    expect(writeText).toHaveBeenCalledWith('X 12.500 Y -3.000 Z 0.000')
    await waitFor(() =>
      expect(screen.getByTestId('coord-note')).toHaveTextContent(
        'Copied X 12.500 Y -3.000 Z 0.000',
      ),
    )
    expect(pins()[0]).toHaveAttribute('data-selected')

    // Delete removes the selected pin
    fireEvent.keyDown(region, { key: 'Delete' })
    expect(pins()).toHaveLength(1)
    expect(pins()[0]).toHaveTextContent('X 40.000 Y 25.250 Z −4.000')

    // Clear pins removes the rest and keeps the tool
    act(() => coord.pin?.([1, 2, 3]))
    await user.click(screen.getByRole('button', { name: 'Clear pins' }))
    expect(pins()).toHaveLength(0)
    expect(screen.getByTestId('coord-3d')).toBeInTheDocument()

    // Escape ends the tool
    act(() => coord.pin?.([1, 2, 3]))
    fireEvent.keyDown(region, { key: 'Escape' })
    expect(screen.queryByTestId('coord-3d')).toBeNull()
    expect(region).not.toHaveAttribute('data-coordinates')
    // pins are not kept: on again, none
    fireEvent.keyDown(region, { key: 'c' })
    expect(pins()).toHaveLength(0)
  })

  it('Measure and Coordinates exclude each other', () => {
    renderUi(<Viewport mesh={mesh} units="mm" />)
    const region = screen.getByRole('region')
    fireEvent.keyDown(region, { key: 'd' })
    expect(region).toHaveAttribute('data-measuring')
    fireEvent.keyDown(region, { key: 'c' })
    expect(region).not.toHaveAttribute('data-measuring')
    expect(region).toHaveAttribute('data-coordinates')
    fireEvent.keyDown(region, { key: 'd' })
    expect(region).toHaveAttribute('data-measuring')
    expect(region).not.toHaveAttribute('data-coordinates')
  })

  it('a run scene reads work coordinates through its WCS and pose; inch in 4 decimals', () => {
    // a Bottom-up setup (DF560): the scene posed in the setup frame, the WCS 10 mm along X from it
    const pose: Placement = { origin: [0, 60, -20], u: [1, 0, 0], v: [0, -1, 0], n: [0, 0, -1] }
    const wcs: Placement = { ...pose, origin: [10, 60, -20] }
    renderUi(
      <Viewport
        mesh={mesh}
        units="inch"
        run={{ lines: null, done: 0, tool: null, frame: wcs, pose }}
        measurable
      />,
    )
    const region = screen.getByRole('region')
    fireEvent.keyDown(region, { key: 'c' })
    expect(region).toHaveAttribute('data-coordinates', 'work')
    // the bottom face's front-left corner as seen from below, 10 mm right of the WCS origin
    act(() => coord.pin?.([20, 60, -20]))
    expect(pins()[0]).toHaveTextContent('Work · inX 0.3937 Y 0.0000 Z 0.0000')
    expect(screen.queryByTestId('coord-machine')).toBeNull()
  })

  it('Run adds the machine line once the work offset is known (DF617)', () => {
    const wcs: Placement = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] }
    const run = { lines: null, done: 0, tool: null, frame: wcs }
    type Machine = { zeroLevel: number; offset: Vec3 | null } | null
    let connect: (m: Machine) => void = () => {}
    function Host(): React.JSX.Element {
      const [machine, setMachine] = useState<Machine>(null)
      connect = setMachine
      return <Viewport mesh={mesh} units="mm" run={run} machine={machine} />
    }
    renderUi(<Host />)
    fireEvent.keyDown(screen.getByRole('region'), { key: 'c' })
    act(() => coord.pin?.([10, 20, 0]))
    expect(screen.queryByTestId('coord-machine')).toBeNull()
    act(() => connect({ zeroLevel: 2, offset: [-400, -300, -50] }))
    expect(pins()[0]).toHaveTextContent('Work · mmX 10.000 Y 20.000 Z −2.000')
    expect(screen.getByTestId('coord-machine')).toHaveTextContent(
      'MachineX −390.000 Y −280.000 Z −52.000',
    )
  })

  it('a shell-owned tool: no button here, the prop drives it; measure in a Plan scene (DF619)', () => {
    const onCoordinatesChange = vi.fn()
    function Host(): React.JSX.Element {
      const [on, setOn] = useState(false)
      const [measuring, setMeasuring] = useState(false)
      return (
        <Viewport
          mesh={mesh}
          run={{ lines: null, done: 0, tool: null }}
          measurable
          measuring={measuring}
          onMeasuringChange={setMeasuring}
          coordinates={on}
          onCoordinatesChange={(next) => {
            onCoordinatesChange(next)
            setOn(next)
          }}
        />
      )
    }
    renderUi(<Host />)
    expect(screen.queryByRole('button', { name: 'Coordinates' })).toBeNull()
    const region = screen.getByRole('region')
    fireEvent.keyDown(region, { key: 'c' })
    expect(onCoordinatesChange).toHaveBeenCalledWith(true)
    // DF619: a run scene that allows it measures (Plan), turning the coordinates off
    fireEvent.keyDown(region, { key: 'd' })
    expect(region).toHaveAttribute('data-measuring')
    expect(onCoordinatesChange).toHaveBeenLastCalledWith(false)
    expect(screen.getByTestId('measure-3d')).toBeInTheDocument()
  })

  it('Run (not measurable): D does not measure, C reads coordinates', () => {
    renderUi(<Viewport mesh={mesh} run={{ lines: null, done: 0, tool: null }} measurable={false} />)
    const region = screen.getByRole('region')
    fireEvent.keyDown(region, { key: 'd' })
    expect(region).not.toHaveAttribute('data-measuring')
    expect(screen.queryByRole('button', { name: 'Measure' })).toBeNull()
    fireEvent.keyDown(region, { key: 'c' })
    expect(region).toHaveAttribute('data-coordinates', 'work')
  })
})
