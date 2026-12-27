// WebGL does not run in jsdom: the canvas and the scene are stubbed; the DOM around them
// (region, toolbar, pick banner, keys) is tested here, the scene's logic in the pure modules.
// Doc: docs/conventions/ui.md#testing
import { NO_CLASS_STATS } from '../../../core/toolpath/stats'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { useState, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { Vector3 } from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cssRule } from '../test/css'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { sampleMesh, SAMPLE_PICK_ELIGIBLE, SAMPLE_STOCK } from './sample-mesh'
import type { OperationDragView } from './OperationDragLayer'
import { Viewport } from './Viewport'
import { toolpathLines } from './toolpath-lines'
import type { ToolpathView } from './RunLayer'

const canvasProps = vi.hoisted(() => ({ missed: undefined as ((e: object) => void) | undefined }))
vi.mock('@react-three/fiber', () => ({
  Canvas: ({
    children,
    ...rest
  }: {
    children: ReactNode
    'data-testid'?: string
    onPointerMissed?: (e: object) => void
  }) => {
    canvasProps.missed = rest.onPointerMissed
    return <div data-testid={rest['data-testid']}>{children}</div>
  },
}))
// camera-controls stand-in: records where view commands send the camera
const controls = vi.hoisted(() => ({
  camera: { aspect: 1, up: null as unknown as { set: (...v: number[]) => void } },
  mouseButtons: { left: 0, middle: 0, right: 0, wheel: 0 },
  distance: 100,
  setLookAt: vi.fn(),
  updateCameraUp: vi.fn(),
  getTarget: (v: { set: (x: number, y: number, z: number) => unknown }) => v.set(0, 0, 0),
  getPosition: (v: { set: (x: number, y: number, z: number) => unknown }) => v.set(100, -100, 100),
}))
const sceneProps = vi.hoisted(() => ({ last: {} as Record<string, unknown> }))
vi.mock('./Scene', () => ({
  Scene: (p: { controlsRef: { current: unknown } }) => {
    p.controlsRef.current = controls
    sceneProps.last = p
    return null
  },
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))
// the cube reports the camera's axes every frame: driven through `cube.camera`
type OnCamera = (axes: { back: [number, number, number]; up: [number, number, number] }) => void
const cube = vi.hoisted(() => ({ camera: null as null | OnCamera }))
vi.mock('./ViewCube', () => ({
  ViewCube: ({ onCamera }: { onCamera: OnCamera }) => {
    cube.camera = onCamera
    return null
  },
}))
// the 3D measure layer raycasts the scene: stubbed, its picks driven through `measurePick`
type Pick = (p: [number, number, number] | null) => void
type OnAxis = (axis: 'x' | 'y' | 'z' | null) => void
const measure = vi.hoisted(() => ({
  pick: null as null | Pick,
  axis: null as null | OnAxis,
}))
vi.mock('./Measure3d', () => ({
  Measure3d: ({ onPick, onAxis }: { onPick: Pick; onAxis: OnAxis }) => {
    measure.pick = onPick
    measure.axis = onAxis
    return <div data-testid="measure-3d" />
  },
}))

const mesh = sampleMesh()

/** Camera position relative to the target of the last view command. */
function lastLook(): [number, number, number] {
  const a = controls.setLookAt.mock.lastCall as number[]
  return [a[0]! - a[3]!, a[1]! - a[4]!, a[2]! - a[5]!]
}

beforeEach(() => {
  controls.setLookAt.mockClear()
  controls.updateCameraUp.mockClear()
  controls.camera.up = new Vector3(0, 0, 1)
})

describe('Viewport', () => {
  it('is a focusable, labelled region with a text summary and the canvas', async () => {
    renderUi(<Viewport mesh={mesh} stock={SAMPLE_STOCK} />)
    const region = screen.getByRole('region', { name: '3D viewport' })
    expect(region).toHaveAttribute('tabindex', '0')
    expect(region).toHaveAccessibleDescription(/Part with 3 operations\./)
    expect(screen.getByTestId('viewport-canvas')).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('says when there is nothing yet and when the evaluation failed', () => {
    const { unmount } = renderUi(<Viewport mesh={null} />)
    expect(screen.getByRole('region')).toHaveAccessibleDescription(/Nothing to show yet/)
    unmount()
    renderUi(<Viewport mesh={mesh} status="failed" />)
    expect(screen.getByRole('region')).toHaveAccessibleDescription(/evaluation failed/)
  })

  it('has the view toolbar under the cube: Fit and the Views menu (ui-view-cube.md C1)', () => {
    renderUi(<Viewport mesh={mesh} />)
    const toolbar = screen.getByRole('toolbar', { name: 'View' })
    const names = [...toolbar.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))
    expect(names).toEqual(['Fit', 'Zoom in', 'Zoom out', 'Views', 'Measure', 'Coordinates'])
    // the summary ends with the current view
    expect(screen.getByRole('region')).toHaveAccessibleDescription(/View: custom\./)
  })

  it('the Views menu offers every view with its shortcut and looks from it', async () => {
    const { user } = renderUi(<Viewport mesh={mesh} stock={SAMPLE_STOCK} />)
    await user.click(screen.getByRole('button', { name: 'Views' }))
    const menu = await screen.findByRole('menu', { name: 'Views' })
    const items = within(menu).getAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual([
      'Top1',
      'Front2',
      'Right3',
      'Isometric4',
      'BottomShift+1',
      'BackShift+2',
      'LeftShift+3',
    ])
    await expectNoAxeViolations()
    await user.click(within(menu).getByRole('menuitem', { name: /^Back/ }))
    const [x, y, z] = lastLook()
    expect(y).toBeGreaterThan(0)
    expect(Math.abs(x) + Math.abs(z)).toBeLessThan(1e-9)
  })

  it('Shift+1/2/3 look from the bottom, back and left; 1 from the top', () => {
    renderUi(<Viewport mesh={mesh} stock={SAMPLE_STOCK} />)
    const region = screen.getByRole('region')
    fireEvent.keyDown(region, { key: '!', code: 'Digit1', shiftKey: true })
    let [, y, z] = lastLook()
    expect(z).toBeLessThan(0)
    expect(y).toBeLessThan(0) // tilted to the front: −Y up on screen (C3)
    fireEvent.keyDown(region, { key: '#', code: 'Digit3', shiftKey: true })
    expect(lastLook()[0]).toBeLessThan(0)
    fireEvent.keyDown(region, { key: '1', code: 'Digit1' })
    ;[, y, z] = lastLook()
    expect(z).toBeGreaterThan(0)
    expect(y).toBeLessThan(0)
    expect(controls.updateCameraUp).not.toHaveBeenCalled()
  })

  it('in Plan and Run the menu adds the setup view, down the spindle with the rotation', async () => {
    // a right-side setup turned 90°: WCS X along −Z, Y along +Y (horizontal screen up)
    const frame = {
      origin: [100, 0, 0] as const,
      u: [0, 0, -1] as const,
      v: [0, 1, 0] as const,
      n: [1, 0, 0] as const,
    }
    const { user } = renderUi(
      <Viewport
        mesh={mesh}
        stock={SAMPLE_STOCK}
        run={{ lines: null, done: 0, tool: null, frame }}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Views' }))
    const menu = await screen.findByRole('menu', { name: 'Views' })
    await user.click(within(menu).getByRole('menuitem', { name: 'Setup view' }))
    const [x, y, z] = lastLook()
    expect(x).toBeGreaterThan(0)
    expect(Math.abs(y) + Math.abs(z)).toBeLessThan(1e-9)
    expect(controls.updateCameraUp).toHaveBeenCalledTimes(1)
    expect(controls.camera.up).toMatchObject({ x: 0, y: 1, z: 0 })
  })

  it('DF198 BH2: with bed holes the Views menu toggles them (on by default), axe clean', async () => {
    const bed = { holes: [[10, 20] as const], radius: 3.25, z: -12, lines: [] }
    const { user, unmount } = renderUi(
      <Viewport mesh={mesh} stock={SAMPLE_STOCK} run={{ lines: null, done: 0, tool: null, bed }} />,
    )
    const scene = () => (sceneProps.last['run'] as { bed?: unknown } | undefined)?.bed
    expect(scene()).toBe(bed)
    await user.click(screen.getByRole('button', { name: 'Views' }))
    let menu = await screen.findByRole('menu', { name: 'Views' })
    const item = within(menu).getByRole('menuitemcheckbox', { name: 'Bed holes' })
    expect(item).toHaveAttribute('aria-checked', 'true')
    await expectNoAxeViolations()
    await user.click(item)
    expect(scene()).toBeUndefined()
    await user.click(screen.getByRole('button', { name: 'Views' }))
    menu = await screen.findByRole('menu', { name: 'Views' })
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'Bed holes' })).toHaveAttribute(
      'aria-checked',
      'false',
    )
    await user.keyboard('{Escape}')
    unmount()
    // without a pattern the toggle is not offered
    const plain = renderUi(
      <Viewport mesh={mesh} stock={SAMPLE_STOCK} run={{ lines: null, done: 0, tool: null }} />,
    )
    await plain.user.click(screen.getByRole('button', { name: 'Views' }))
    menu = await screen.findByRole('menu', { name: 'Views' })
    expect(within(menu).queryByRole('menuitemcheckbox')).toBeNull()
  })

  it('a double click goes to what its first click hit, also where the second misses (DF1193)', () => {
    const onSelect = vi.fn()
    renderUi(<Viewport mesh={mesh} onSelect={onSelect} />)
    const click = (surface: string | null, detail: number, type = 'click') => {
      const e = { clientX: 5, clientY: 5, altKey: false, detail, type }
      if (surface === null) canvasProps.missed!(e)
      else
        (sceneProps.last['onClick'] as (t: object, e: object) => void)(
          { surface },
          { nativeEvent: e },
        )
    }
    fireEvent.pointerDown(screen.getByRole('region'), { clientX: 5, clientY: 5 })
    act(() => click('pocket1.floor', 1))
    expect(onSelect).toHaveBeenLastCalledWith({ surface: 'pocket1.floor' }, { alt: false })
    const floor = [{ surface: 'pocket1.floor' }, { alt: false, double: true }]
    act(() => click('stock.top', 2))
    expect(onSelect).toHaveBeenLastCalledWith(...floor)
    act(() => click('pocket1.floor', 1))
    act(() => click(null, 2))
    expect(onSelect).toHaveBeenLastCalledWith(...floor)
    // the browser's dblclick, after the second click, is not a click on empty space
    act(() => click(null, 2, 'dblclick'))
    expect(onSelect).toHaveBeenLastCalledWith(...floor)
    act(() => click(null, 1))
    act(() => click(null, 2))
    expect(onSelect).toHaveBeenLastCalledWith(null)
  })

  it('Escape on the region clears the selection', () => {
    const onSelect = vi.fn()
    renderUi(<Viewport mesh={mesh} selectedOperation="pocket1" onSelect={onSelect} />)
    fireEvent.keyDown(screen.getByRole('region'), { key: 'Escape' })
    expect(onSelect).toHaveBeenCalledWith(null)
  })

  it('D (Dimension) measures point to point (task U3): banner, live distance; Escape clears, then ends (DF21)', () => {
    const onSelect = vi.fn()
    renderUi(<Viewport mesh={mesh} units="mm" onSelect={onSelect} />)
    const region = screen.getByRole('region')
    fireEvent.keyDown(region, { key: 'd' })
    expect(region).toHaveAttribute('data-measuring')
    expect(screen.getByRole('button', { name: /Measure/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('status')).toHaveTextContent('Click two points to measure')
    act(() => measure.pick?.([0, 0, 0]))
    expect(screen.getByRole('status')).toHaveTextContent('Click the second point')
    expect(screen.getByRole('status')).toHaveTextContent('Shift locks an axis')
    // Shift locks the line to an axis (DF20): the banner names it
    act(() => measure.axis?.('y'))
    expect(screen.getByRole('status')).toHaveTextContent('Along Y')
    act(() => measure.axis?.(null))
    act(() => measure.pick?.([3, 4, 12]))
    expect(region).toHaveTextContent('Distance 13.00 mm (ΔX 3.00 mm, ΔY 4.00 mm, ΔZ 12.00 mm).')
    // DF552 (UX audit 3 M8): in the viewport's description too, not only announced
    expect(region).toHaveAccessibleDescription(
      /Distance 13\.00 mm \(ΔX 3\.00 mm, ΔY 4\.00 mm, ΔZ 12\.00 mm\)\./,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Click or press Esc to clear')
    // with two points, Escape clears them and keeps the tool (DF21)
    fireEvent.keyDown(region, { key: 'Escape' })
    expect(region).not.toHaveTextContent('Distance 13.00 mm')
    expect(screen.getByTestId('measure-3d')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Click two points to measure')
    // with none, Escape ends the tool
    fireEvent.keyDown(region, { key: 'Escape' })
    expect(screen.queryByTestId('measure-3d')).toBeNull()
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('with two points set, the next click only clears them, also on empty space (DF21)', () => {
    renderUi(<Viewport mesh={mesh} units="mm" />)
    const region = screen.getByRole('region')
    fireEvent.keyDown(region, { key: 'd' })
    act(() => measure.pick?.([0, 0, 0]))
    act(() => measure.pick?.([3, 4, 0]))
    expect(region).toHaveTextContent('Distance 5.00 mm')
    act(() => measure.pick?.([9, 9, 9]))
    expect(region).not.toHaveTextContent('Distance')
    expect(screen.getByRole('status')).toHaveTextContent('Click two points to measure')
    // a click on nothing with one point keeps it; with two it clears
    act(() => measure.pick?.([0, 0, 0]))
    act(() => measure.pick?.(null))
    expect(screen.getByRole('status')).toHaveTextContent('Click the second point')
    act(() => measure.pick?.([0, 0, 2]))
    act(() => measure.pick?.(null))
    expect(screen.getByRole('status')).toHaveTextContent('Click two points to measure')
  })

  it('a shell-owned measure (DF19): no Measure button here, the prop drives the tool', () => {
    const onMeasuringChange = vi.fn()
    function Host(): React.JSX.Element {
      const [on, setOn] = useState(false)
      return (
        <Viewport
          mesh={mesh}
          measuring={on}
          onMeasuringChange={(next) => {
            onMeasuringChange(next)
            setOn(next)
          }}
        />
      )
    }
    renderUi(<Host />)
    expect(screen.queryByRole('button', { name: /Measure/ })).toBeNull()
    fireEvent.keyDown(screen.getByRole('region'), { key: 'd' })
    expect(onMeasuringChange).toHaveBeenCalledWith(true)
    expect(screen.getByRole('region')).toHaveAttribute('data-measuring')
    fireEvent.keyDown(screen.getByRole('region'), { key: 'Escape' })
    expect(onMeasuringChange).toHaveBeenLastCalledWith(false)
  })

  it('pick mode shows the banner and Escape cancels from anywhere', () => {
    const onPickCancel = vi.fn()
    const onSelect = vi.fn()
    renderUi(
      <Viewport
        mesh={mesh}
        pick={{ eligible: SAMPLE_PICK_ELIGIBLE, field: 'On' }}
        onPickCancel={onPickCancel}
        onSelect={onSelect}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Pick a surface for On · Esc to cancel')
    expect(screen.getByRole('region')).toHaveAttribute('data-picking')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onPickCancel).toHaveBeenCalledTimes(1)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('pick mode with no eligible surface facing the camera says so in the banner (R18)', () => {
    type P = { eligible: typeof SAMPLE_PICK_ELIGIBLE; field: string; noneFacing?: string }
    let setPick: (p: P) => void = () => {}
    function Host(): React.JSX.Element {
      const [p, set] = useState<P>({ eligible: SAMPLE_PICK_ELIGIBLE, field: 'On' })
      setPick = set
      return <Viewport mesh={mesh} pick={p} />
    }
    renderUi(<Host />)
    const banner = () => screen.getByRole('status')
    // from above: the eligible (upward) surfaces face the camera
    act(() => cube.camera?.({ back: [0, 0, 1], up: [0, 1, 0] }))
    expect(banner()).toHaveTextContent('Pick a surface for On · Esc to cancel')
    // from below: none face it
    act(() => cube.camera?.({ back: [0, 0, -1], up: [0, -1, 0] }))
    expect(banner()).toHaveTextContent(
      'Pick a surface for On · none face you: turn the view · Esc to cancel',
    )
    // the field's own way out
    act(() =>
      setPick({
        eligible: SAMPLE_PICK_ELIGIBLE,
        field: 'Depth',
        noneFacing: 'none face you: turn the view, or use Through',
      }),
    )
    expect(banner()).toHaveTextContent(
      'Pick a surface for Depth · none face you: turn the view, or use Through · Esc to cancel',
    )
    // turning the view back clears it
    act(() => cube.camera?.({ back: [0.5, -0.5, 0.7], up: [0, 0, 1] }))
    expect(banner()).toHaveTextContent('Pick a surface for Depth · Esc to cancel')
  })

  it('announces politely when pick mode ends without a pick (Escape, the toggle again; DF10)', () => {
    const pick = { eligible: SAMPLE_PICK_ELIGIBLE, field: 'Depth' }
    let setPick: (p: typeof pick | null) => void = () => {}
    function Host(): React.JSX.Element {
      const [p, set] = useState<typeof pick | null>(pick)
      setPick = set
      return <Viewport mesh={mesh} pick={p} />
    }
    renderUi(<Host />)
    expect(screen.queryByText('Pick cancelled.')).toBeNull()
    act(() => setPick(null))
    expect(screen.getByText('Pick cancelled.')).toHaveAttribute('aria-live', 'polite')
    // a new pick clears the note, so the next cancel is announced again
    act(() => setPick(pick))
    expect(screen.queryByText('Pick cancelled.')).toBeNull()
  })

  it('frames a requested box once per request: the same request handed in again does not move the camera', () => {
    const box = { min: [0, 0, -2] as const, max: [10, 10, 0] as const }
    const a = { box, seq: 1 }
    let setFocus: (f: typeof a | null) => void = () => {}
    function Host(): React.JSX.Element {
      const [f, set] = useState<typeof a | null>(a)
      setFocus = set
      return <Viewport mesh={mesh} focus={f} />
    }
    renderUi(<Host />)
    expect(controls.setLookAt).toHaveBeenCalledTimes(1)
    // another mode's scene without it, then back (the same store object)
    act(() => setFocus(null))
    act(() => setFocus(a))
    expect(controls.setLookAt).toHaveBeenCalledTimes(1)
    // a new request (the same row chosen again) frames again
    act(() => setFocus({ box, seq: 2 }))
    expect(controls.setLookAt).toHaveBeenCalledTimes(2)
  })

  it('hands the region marker, the slot dimension and the side arrow to the scene; a pick hides both', () => {
    const slot = {
      centreLine: [
        [0, 0, 0],
        [20, 0, 0],
      ] as const,
      dimension: [
        [5, 5, 0],
        [15, 5, 0],
      ] as const,
      extensions: [],
      travel: 10,
      label: '10 mm',
    }
    const marker = {
      box: { min: [0, 0, -1] as const, max: [1, 1, 0] as const },
      sign: 'overcut' as const,
    }
    const arrow = {
      from: [0, 0, 0] as const,
      to: [0, 4, 0] as const,
      head: [
        [-1, 3, 0],
        [1, 3, 0],
      ] as const,
    }
    const edgeSide = {
      kept: 'left' as const,
      arrows: { left: arrow, right: arrow },
      strips: { left: [], right: [] },
      labels: { left: 'Left stays', right: 'Right stays' },
      locked: false,
      onPick: () => {},
    }
    const pick = { eligible: SAMPLE_PICK_ELIGIBLE, field: 'Depth' }
    let setPick: (p: typeof pick | null) => void = () => {}
    function Host(): React.JSX.Element {
      const [p, set] = useState<typeof pick | null>(null)
      setPick = set
      return (
        <Viewport
          mesh={mesh}
          slotDimension={slot}
          edgeSide={edgeSide}
          regionMarker={marker}
          pick={p}
        />
      )
    }
    renderUi(<Host />)
    expect(sceneProps.last).toMatchObject({ slotDimension: slot, edgeSide, regionMarker: marker })
    act(() => setPick(pick))
    expect(sceneProps.last['slotDimension']).toBeNull()
    expect(sceneProps.last['edgeSide']).toBeNull()
  })

  it('an edge pick hands its edges to the scene, no glyphs, and asks for an edge (edge chamfers E3)', () => {
    const loops = [
      [
        [0, 0, 0],
        [10, 0, 0],
        [10, 10, 0],
      ] as const,
    ]
    const owner = [...SAMPLE_PICK_ELIGIBLE][0]!.split('.')[0]!
    const edges = [{ operation: owner, loops }]
    const pick = { eligible: SAMPLE_PICK_ELIGIBLE, field: 'Edge', edges }
    let setPick: (p: typeof pick | null) => void = () => {}
    function Host(): React.JSX.Element {
      const [p, set] = useState<typeof pick | null>(null)
      setPick = set
      return <Viewport mesh={mesh} findings={loops} pick={p} />
    }
    renderUi(<Host />)
    // the finding rings show outside pick mode only
    expect(sceneProps.last['findings']).toEqual(loops)
    act(() => setPick(pick))
    expect(sceneProps.last['findings']).toBeNull()
    expect(sceneProps.last['glyphs']).toBeNull()
    expect(sceneProps.last['pickEdges']).toEqual({ edges, hovered: null })
    expect(sceneProps.last['surfaceState']).toMatchObject({ pickByEdge: true })
    expect(screen.getByRole('status')).toHaveTextContent(/^Pick an edge · Esc to cancel$/)
  })

  it('DF225 U1: the toolpath legend hides a group; hovering a move names its role', async () => {
    const lines = toolpathLines([
      {
        planOperationId: 'op1',
        tool: 't1',
        spindleSpeed: 10000,
        passes: [
          {
            kind: 'rough',
            moves: [
              { kind: 'rapid', to: [0, 0, 5], role: 'traverse' },
              { kind: 'rapid', to: [0, 0, 1], role: 'approach' },
              { kind: 'line', to: [2, 0, -1], feed: 100, role: 'ramp' },
              { kind: 'line', to: [9, 0, -1], feed: 100, role: 'cut' },
            ],
          },
        ],
        stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
      },
    ])
    const { user } = renderUi(<Viewport mesh={mesh} run={{ lines, done: 0, tool: null }} />)
    const legend = screen.getByRole('group', { name: 'Toolpath moves' })
    // the four group toggles, then the legend's (i) (DF229 HL7)
    const buttons = within(legend)
      .getAllByRole('button')
      .filter((b) => b.hasAttribute('aria-pressed'))
    expect(
      within(legend).getByRole('button', { name: 'About the toolpath legend' }),
    ).toHaveAttribute('data-help-article', '3d-view#toolpath-legend')
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Cut',
      'Entry',
      'Lead and link',
      'Non-cutting',
    ])
    buttons.forEach((b) => expect(b).toHaveAttribute('aria-pressed', 'true'))
    const view = () => sceneProps.last['toolpathView'] as ToolpathView
    expect(view().hidden.size).toBe(0)
    await user.click(within(legend).getByRole('button', { name: 'Non-cutting' }))
    expect(within(legend).getByRole('button', { name: 'Non-cutting' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect([...view().hidden]).toEqual(['nonCutting'])
    // the scene reports the move under the pointer: segment 1 is the ramp
    act(() => view().onHover?.({ segment: 1, x: 40, y: 30 }))
    expect(screen.getByTestId('toolpath-hover')).toHaveTextContent('Ramp · entry')
    act(() => view().onHover?.(null))
    expect(screen.queryByTestId('toolpath-hover')).toBeNull()
    await expectNoAxeViolations(legend)
  })

  it('DF225 U1: no legend without toolpaths', () => {
    renderUi(<Viewport mesh={mesh} run={{ lines: null, done: 0, tool: null }} />)
    expect(screen.queryByRole('group', { name: 'Toolpath moves' })).toBeNull()
  })

  it('DF582: the legend and the pose chip share one bottom row that wraps the chip above', () => {
    const lines = toolpathLines([
      {
        planOperationId: 'op1',
        tool: 't1',
        spindleSpeed: 10000,
        passes: [
          {
            kind: 'rough',
            moves: [
              { kind: 'rapid', to: [0, 0, 5], role: 'traverse' },
              { kind: 'line', to: [9, 0, -1], feed: 100, role: 'cut' },
            ],
          },
        ],
        stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
      },
    ])
    const pose = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, -1, 0], n: [0, 0, -1] } as const
    renderUi(
      <Viewport
        mesh={mesh}
        insetRight={300}
        run={{ lines, done: 0, tool: null, pose, poseLabel: 'Setup 2 · Bottom up' }}
      />,
    )
    const row = screen.getByTestId('view-bottom')
    // the legend first (left), the chip last (right), in one row clear of the inspector overlay
    expect(
      [...row.children].map((c) => c.getAttribute('data-testid') ?? c.getAttribute('role')),
    ).toEqual(['group', 'pose-chip'])
    expect(row.style.right).toBe('calc(var(--space-3) + 300px)')
    const css = 'src/renderer/src/viewport/Viewport.module.css'
    expect(cssRule(css, `.${row.className}`)).toMatchObject({
      position: 'absolute',
      'flex-wrap': 'wrap-reverse',
    })
    expect(cssRule(css, '.poseChip')).toMatchObject({ 'margin-left': 'auto' })
    expect(cssRule(css, '.toolpathLegend')).not.toHaveProperty('position')
  })

  it('DF1190: names what Ctrl does with the selected pocket, or why it does nothing', () => {
    const at = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] } as const
    const drag = {
      frame: at,
      w: 0,
      span: [
        [0, 100],
        [0, 60],
      ],
      shape: {
        kind: 'rectangle',
        at: [30, 20],
        anchor: [0, 0],
        length: 40,
        width: 20,
        cornerRadius: 0,
        rotation: 0,
      },
      held: { x: false, y: false, length: false, width: false },
      lines: [],
      grid: 1,
      min: 1,
      onCommit: async () => true,
      labels: { grips: {} as never, chip: () => '' },
    } as const satisfies OperationDragView
    const { unmount } = renderUi(<Viewport mesh={mesh} operationDrag={drag} />)
    expect(screen.getByTestId('move-hint')).toHaveTextContent(/^Ctrl Move · Resize$/)
    expect(sceneProps.last).toMatchObject({ operationDrag: drag, moveKey: false })
    const region = screen.getByRole('region', { name: '3D viewport' })
    fireEvent.pointerMove(region, { ctrlKey: true })
    expect(sceneProps.last['moveKey']).toBe(true)
    // over the view cube (jsdom: the view's right edge is x 0) a press is the cube's
    const canvas = region.appendChild(document.createElement('canvas'))
    fireEvent.pointerMove(canvas, { ctrlKey: true, clientX: -90, clientY: 50 })
    expect(sceneProps.last['moveKey']).toBe(false)
    fireEvent.pointerMove(canvas, { ctrlKey: true, clientX: -300, clientY: 50 })
    expect(sceneProps.last['moveKey']).toBe(true)
    canvas.remove()
    // the reason only while the key is held
    unmount()
    const copy = renderUi(<Viewport mesh={mesh} operationDrag={{ refused: 'Copy of Pocket 1' }} />)
    expect(screen.queryByTestId('move-refused')).toBeNull()
    fireEvent.pointerMove(screen.getByRole('region', { name: '3D viewport' }), { ctrlKey: true })
    expect(sceneProps.last['operationDrag']).toBeNull()
    expect(screen.getByTestId('move-refused')).toHaveTextContent('Copy of Pocket 1')
    fireEvent.keyUp(window, { key: 'Control' })
    expect(screen.queryByTestId('move-refused')).toBeNull()
    // Measure has the pointer
    copy.unmount()
    renderUi(<Viewport mesh={mesh} operationDrag={drag} measuring />)
    expect(screen.queryByTestId('move-hint')).toBeNull()
    expect(sceneProps.last['operationDrag']).toBeNull()
  })
})

describe('one camera per mode (QL2)', () => {
  const at = { p: new Vector3(100, -100, 100), t: new Vector3(0, 0, 0) }
  const real = { p: controls.getPosition, t: controls.getTarget }
  beforeEach(() => {
    at.p.set(100, -100, 100)
    at.t.set(0, 0, 0)
    // the stand-in goes where it is sent
    controls.setLookAt.mockImplementation((...v: number[]) => {
      at.p.set(v[0]!, v[1]!, v[2]!)
      at.t.set(v[3]!, v[4]!, v[5]!)
    })
    controls.getPosition = (v) => v.set(at.p.x, at.p.y, at.p.z)
    controls.getTarget = (v) => v.set(at.t.x, at.t.y, at.t.z)
  })
  afterEach(() => {
    controls.setLookAt.mockReset()
    controls.getPosition = real.p
    controls.getTarget = real.t
  })
  const FAR = { min: [-500, -400, -90] as const, max: [-300, -200, -50] as const }
  const far = { ...SAMPLE_STOCK, min: [...FAR.min], max: [...FAR.max] } as typeof SAMPLE_STOCK

  /** Renders one Viewport whose props the returned function changes. */
  const renderViews = (first: ReactElement<ComponentProps<typeof Viewport>>) => {
    let set: (e: typeof first) => void = () => {}
    const Host = () => {
      const [shown, setShown] = useState(first)
      set = setShown
      return shown
    }
    renderUi(<Host />)
    return (next: typeof first) => act(() => set(next))
  }

  it('a mode gets its camera back, at once', () => {
    const rerender = renderViews(<Viewport view="design" mesh={mesh} stock={SAMPLE_STOCK} />)
    rerender(<Viewport view="plan" mesh={mesh} stock={SAMPLE_STOCK} />)
    // the first visit keeps the view
    expect(controls.setLookAt).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('region'), { key: '1', code: 'Digit1' })
    const top = at.p.toArray()
    expect(top).not.toEqual([100, -100, 100])
    rerender(<Viewport view="design" mesh={mesh} stock={SAMPLE_STOCK} />)
    expect(controls.setLookAt.mock.lastCall).toEqual([100, -100, 100, 0, 0, 0, false])
    rerender(<Viewport view="plan" mesh={mesh} stock={SAMPLE_STOCK} />)
    expect(at.p.toArray()).toEqual(top)
  })

  it('a scene elsewhere is framed on the first visit; going back shows the part', () => {
    const rerender = renderViews(<Viewport view="design" mesh={mesh} stock={SAMPLE_STOCK} />)
    rerender(<Viewport view="run" mesh={null} stock={far} />)
    expect(at.t.x).toBeLessThan(-250)
    rerender(<Viewport view="design" mesh={mesh} stock={SAMPLE_STOCK} />)
    expect(at.t.toArray()).toEqual([0, 0, 0])
    expect(at.p.toArray()).toEqual([100, -100, 100])
  })

  it('what moved in Run after the visit (connecting) does not take the part out of sight', () => {
    const run = (simFrame: string) => ({ lines: null, done: 0, tool: null, simFrame })
    const rerender = renderViews(<Viewport view="design" mesh={mesh} stock={SAMPLE_STOCK} />)
    rerender(<Viewport view="run" mesh={mesh} stock={SAMPLE_STOCK} />)
    rerender(<Viewport view="run" mesh={null} stock={far} run={run('a')} />)
    expect(at.t.x).toBeLessThan(-250)
    const there = at.p.toArray()
    rerender(<Viewport view="design" mesh={mesh} stock={SAMPLE_STOCK} />)
    expect(at.p.toArray()).toEqual([100, -100, 100])
    // back in Run: its camera, not framed anew
    rerender(<Viewport view="run" mesh={null} stock={far} run={run('a')} />)
    expect(at.p.toArray()).toEqual(there)
    // a new work zero meanwhile is framed
    rerender(<Viewport view="design" mesh={mesh} stock={SAMPLE_STOCK} />)
    const calls = controls.setLookAt.mock.calls.length
    rerender(<Viewport view="run" mesh={null} stock={far} run={run('b')} />)
    expect(controls.setLookAt.mock.calls.length).toBe(calls + 2)
  })
})
