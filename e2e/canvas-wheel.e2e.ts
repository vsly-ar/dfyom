// Hardening DF335 in the built app: wheel input and zoom controls on the canvases. Synthetic wheel
// events shaped like Chromium's on macOS (a mouse notch: an accelerated fractional deltaY with
// wheelDeltaY 120 a notch; a trackpad scroll: whole pixels with wheelDeltaY = −3 × deltaY; a pinch:
// ctrlKey) on the 3D view zoom (mouse, pinch) or pan (trackpad, Shift + mouse) its camera, and on
// the Shape Editor's flat view scale or move the outline. The zoom buttons and Cmd/Ctrl + plus /
// minus / 0 over a canvas zoom and fit it and leave the interface zoom alone. Windows stay hidden.
// Docs: docs/conventions/ui.md#wheel-mouse-and-trackpad-df335, #canvas-zoom-df335
import type { Locator, Page } from '@playwright/test'
import { expect, openPartSetup, shapeEditorWindow, test } from './app.fixture'

interface WheelInit {
  deltaX?: number
  deltaY?: number
  wheelDeltaX?: number
  wheelDeltaY?: number
  ctrlKey?: boolean
  shiftKey?: boolean
}

const MOUSE_DOWN: WheelInit = { deltaY: 4.000244140625, wheelDeltaY: -120 }
const MOUSE_UP: WheelInit = { deltaY: -4.000244140625, wheelDeltaY: 120 }
const trackpad = (dy: number, dx = 0): WheelInit => ({
  deltaX: dx,
  deltaY: dy,
  wheelDeltaX: -3 * dx,
  wheelDeltaY: -3 * dy,
})

/**
 * Dispatches wheel events at the centre of the element `selector` (a gap after each, so a stream
 * of one kind ends before the next starts: the classifier keeps a source for 200 ms).
 */
async function wheel(page: Page, selector: string, events: readonly WheelInit[]): Promise<void> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  await page.evaluate(
    ([sel, list]) => {
      type El = {
        getBoundingClientRect(): { left: number; top: number; width: number; height: number }
        dispatchEvent(e: unknown): boolean
      }
      const g = globalThis as unknown as {
        document: { querySelector(s: string): El | null }
        WheelEvent: new (type: string, init: Record<string, unknown>) => unknown
      }
      const el = g.document.querySelector(sel)!
      const r = el.getBoundingClientRect()
      for (const init of list)
        el.dispatchEvent(
          new g.WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height / 2,
            deltaMode: 0,
            ...init,
          }),
        )
    },
    [selector, events] as const,
  )
  await page.waitForTimeout(300)
}

const SETTLE = { timeout: 10_000, intervals: [100, 200, 300] }

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

/** A new project with a 100 × 60 × 20 part. */
async function newPart(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Wheel')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  const setup = page.getByRole('region', { name: 'Set up the part' })
  await setField(setup, 'Length (X)', '100')
  await setField(setup, 'Width (Y)', '60')
  await setField(setup, 'Thickness (Z)', '20')
  await page
    .getByRole('dialog', { name: 'Stock' })
    .getByRole('button', { name: 'Create part' })
    .click()
}

interface Camera {
  distance: number
  target: number[]
  /** Where the controls were heading when read (their end pose): distance, then target. */
  end: number[]
}

/**
 * The 3D camera at rest after the new part's first fit (`data-camera-framed`) and, given the read
 * before an action, after that action: its end pose differs from the earlier one, and the camera
 * stands at it (now = end). The Viewport writes these each frame (DF335). Not a time: two equal
 * reads 100 ms apart caught the new part's fit still closing in (DF437); then 600 ms unchanged
 * read the camera at its default pose before the part's bounds arrived, so the wheel was compared
 * with a fit that came after it (CI, DF850: 346.41 → 315.44), and with the frame loop at 1 Hz in
 * a hidden window a dolly's tail stood still for longer than 600 ms (220.494, then 219.056).
 */
async function camera(view: Locator, previous?: Camera): Promise<Camera> {
  let read: Camera | undefined
  const near = (a: readonly number[], b: readonly number[]) =>
    a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) < 0.005)
  await expect
    .poll(async () => {
      // one read of the four attributes, so they come from one frame
      const [framed, distance, target, end] = await view.evaluate((el) => {
        const d = (el as unknown as { dataset: Record<string, string | undefined> }).dataset
        return [d['cameraFramed'], d['cameraDistance'], d['cameraTarget'], d['cameraEnd']]
      })
      if (framed === undefined || distance === undefined || target === undefined || !end)
        return false
      read = {
        distance: Number(distance),
        target: target.split(',').map(Number),
        end: end.replace('|', ',').split(',').map(Number),
      }
      const now = [read.distance, ...read.target]
      return near(now, read.end) && (previous === undefined || !near(read.end, previous.end))
    }, SETTLE)
    .toBe(true)
  return read!
}

const moved = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]!))

test('3D view and Shape Editor: mouse wheel zooms, trackpad pans, zoom buttons and keys @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await newPart(page)
  const view = page.getByRole('region', { name: '3D viewport' })
  await expect(view).toBeVisible()
  const canvasSel = '[aria-label="3D viewport"] canvas'
  await page.keyboard.press('Escape')

  // ── 3D: a mouse notch down dollies out, up dollies in; the target barely moves ─────────────
  let before = await camera(view)
  await wheel(page, canvasSel, [MOUSE_DOWN])
  let after = await camera(view, before)
  expect(after.distance).toBeGreaterThan(before.distance * 1.1)
  before = after
  await wheel(page, canvasSel, [MOUSE_UP, MOUSE_UP])
  after = await camera(view, before)
  expect(after.distance).toBeLessThan(before.distance * 0.8)

  // ── 3D: a trackpad scroll (with momentum) pans: the target moves, the distance stays ───────
  before = after
  await wheel(page, canvasSel, [trackpad(2), trackpad(8), trackpad(40), trackpad(20), trackpad(6)])
  after = await camera(view, before)
  expect(moved(after.target, before.target)).toBeGreaterThan(0.5)
  expect(after.distance).toBeCloseTo(before.distance, 1)

  // ── 3D: Shift + mouse wheel pans sideways; a pinch dollies ─────────────────────────────────
  before = after
  await wheel(page, canvasSel, [{ deltaX: 4.000244140625, wheelDeltaX: -120, shiftKey: true }])
  after = await camera(view, before)
  expect(moved(after.target, before.target)).toBeGreaterThan(0.5)
  expect(after.distance).toBeCloseTo(before.distance, 1)
  before = after
  await wheel(
    page,
    canvasSel,
    [-6, -6, -6].map((dy) => ({ deltaY: dy, ctrlKey: true })),
  )
  after = await camera(view, before)
  expect(after.distance).toBeLessThan(before.distance * 0.95)

  // ── 3D: the zoom buttons by the view cube ──────────────────────────────────────────────────
  const tools = page.getByRole('toolbar', { name: 'View' })
  before = after
  await tools.getByRole('button', { name: 'Zoom out' }).click()
  after = await camera(view, before)
  expect(after.distance).toBeGreaterThan(before.distance * 1.1)
  before = after
  await tools.getByRole('button', { name: 'Zoom in' }).click()
  after = await camera(view, before)
  expect(after.distance).toBeLessThan(before.distance * 0.9)

  // ── 3D: Cmd/Ctrl + minus / plus over the view zoom it, not the interface ──────────────────
  const box = (await page.locator(canvasSel).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  before = after
  await page.keyboard.press('ControlOrMeta+Minus')
  after = await camera(view, before)
  expect(after.distance).toBeGreaterThan(before.distance * 1.1)
  before = after
  await page.keyboard.press('ControlOrMeta+Equal')
  after = await camera(view, before)
  expect(after.distance).toBeLessThan(before.distance * 0.9)
  const zoomLevel = () =>
    dfyom.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => w.webContents.getZoomLevel()),
    )
  expect((await zoomLevel()).every((z) => z === 0)).toBe(true)

  // ── Shape Editor: the same on the flat view ────────────────────────────────────────────────
  const shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: 'Add shape' }).click()
  await page.getByRole('menuitem', { name: 'Rectangle' }).click()
  const { page: se, editor } = await shapeEditorWindow(dfyom.app)
  await expect(editor).toBeVisible()
  const outline = editor.getByTestId('shape-outline')
  await expect(outline).toBeVisible()
  const flatSel = '[data-testid="shape-view"]'
  const bbox = async () => (await outline.boundingBox())!

  let b0 = await bbox()
  await wheel(se, flatSel, [MOUSE_UP])
  let b1 = await bbox()
  expect(b1.width).toBeGreaterThan(b0.width * 1.1) // zoomed in

  b0 = b1
  await wheel(se, flatSel, [trackpad(3), trackpad(12), trackpad(40), trackpad(9)])
  b1 = await bbox()
  expect(b1.width).toBeCloseTo(b0.width, 0) // panned, not zoomed
  expect(Math.abs(b1.y - b0.y)).toBeGreaterThan(20)

  b0 = b1
  await wheel(se, flatSel, [
    { deltaY: -4, ctrlKey: true },
    { deltaY: -4, ctrlKey: true },
  ])
  b1 = await bbox()
  expect(b1.width).toBeGreaterThan(b0.width * 1.01) // pinch in

  const seTools = editor.getByRole('toolbar').first()
  b0 = b1
  await seTools.getByRole('button', { name: 'Zoom out' }).click()
  b1 = await bbox()
  expect(b1.width).toBeLessThan(b0.width * 0.9)
  b0 = b1
  await seTools.getByRole('button', { name: 'Zoom in' }).click()
  b1 = await bbox()
  expect(b1.width).toBeGreaterThan(b0.width * 1.1)

  const flat = (await se.locator(flatSel).boundingBox())!
  await se.mouse.move(flat.x + flat.width / 2, flat.y + flat.height / 2)
  b0 = b1
  await se.keyboard.press('ControlOrMeta+Equal')
  b1 = await bbox()
  expect(b1.width).toBeGreaterThan(b0.width * 1.1)
  // Cmd/Ctrl + 0 fits again
  await se.keyboard.press('ControlOrMeta+Minus')
  await se.keyboard.press('ControlOrMeta+Minus')
  await se.keyboard.press('ControlOrMeta+0')
  const fitted = await bbox()
  await editor.getByRole('button', { name: 'Fit' }).click()
  expect((await bbox()).width).toBeCloseTo(fitted.width, 0)
  expect((await zoomLevel()).every((z) => z === 0)).toBe(true)
})
