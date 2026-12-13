// A point drag on a 160-segment imported path in the BUILT app's Shape Editor window (hardening
// DF530, after DF519's jsdom measurement): an SVG of one 160-line path imported with
// `design.shape.import`, opened in the Shape Editor, its vertex handle dragged with the mouse in
// 40 moves. Measured in the window per move: the time from the pointermove to the frame after it
// (a requestAnimationFrame and the task after it, so the render, style, layout and paint of the
// move are in), and the long tasks (> 50 ms) during the drag, which catch the commits' re-renders
// (one `design.shape.item.update` every 100 ms). Budget: median ≤ 30 ms a move.
// Only with DFYOM_PERF=1 (timings are flaky in CI); prints the numbers. Windows stay hidden.
// Doc: docs/conventions/ui.md#shape-editor (Drag performance)
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { can } from '../src/shared/testing/capabilities'
import { expect, openPartSetup, shapeEditorWindow, test } from './app.fixture'

const SEGMENTS = 160
const MOVES = 40

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** One closed `<path>` of `n` lines round a 40 mm circle, centred on a 100 × 100 mm page. */
function ringSvg(n: number): string {
  const pts = Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n
    // a slight zigzag so no run of points reads as an arc
    const r = 40 + (i % 2 === 0 ? 0 : 0.8)
    return `${(50 + r * Math.cos(a)).toFixed(3)} ${(50 + r * Math.sin(a)).toFixed(3)}`
  })
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">' +
    `<path id="ring" d="M ${pts[0]} ${pts
      .slice(1)
      .map((p) => `L ${p}`)
      .join(' ')} Z"/></svg>`
  )
}

const quantile = (xs: readonly number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!
}

test.skip(!can.perfRun.available, can.perfRun.reason)

test('a point drag on a 160-segment imported path in the built app (DF530) @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Ply',
      shape: 'block',
      length: '120',
      width: '120',
      thickness: '12',
      material: { name: 'Birch ply', class: 'sheetGood' },
    },
  })
  await bridgeCall(page, 'project.create', { name: 'Perf', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Ring',
    stockLibraryItemId: stock.id,
  })
  const dir = mkdtempSync(join(tmpdir(), 'dfyom-perf-'))
  const file = join(dir, 'ring.svg')
  writeFileSync(file, ringSvg(SEGMENTS))
  await bridgeCall(page, 'design.shape.import', { partId, path: file })

  const shapes = await openPartSetup(page, 'Shapes')
  await shapes.getByRole('button', { name: /^ring/ }).click()
  const { page: win, editor } = await shapeEditorWindow(dfyom.app)
  await expect(editor).toBeVisible()
  const handle = editor.locator('[data-handle="seg.40.to"]')
  // a long path shows only the selected segment's points: choose segment 41 in the table
  const inspector = win.getByRole('complementary', { name: 'Inspector' })
  await expect(inspector.getByText(`Path · ${SEGMENTS} segments`)).toBeVisible()
  await inspector.getByRole('button', { name: /^Segment 41:/ }).click()
  await expect(handle).toHaveCount(1)
  await win.waitForTimeout(1000)

  // the recorder: per pointermove, the time to the frame after it; long tasks during the drag
  await win.evaluate(() => {
    const g = globalThis as unknown as {
      __perf: { frame: number[]; long: number[] }
      addEventListener(t: string, f: () => void, o: object): void
      requestAnimationFrame(f: () => void): void
      PerformanceObserver: new (f: (l: { getEntries(): { duration: number }[] }) => void) => {
        observe(o: object): void
      }
    }
    g.__perf = { frame: [], long: [] }
    g.addEventListener(
      'pointermove',
      () => {
        const t0 = performance.now()
        g.requestAnimationFrame(() =>
          setTimeout(() => g.__perf.frame.push(performance.now() - t0), 0),
        )
      },
      { capture: true },
    )
    new g.PerformanceObserver((l) => {
      for (const e of l.getEntries()) g.__perf.long.push(e.duration)
    }).observe({ type: 'longtask', buffered: false })
  })

  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await win.mouse.move(x, y)
  await win.mouse.down()
  const started = Date.now()
  for (let i = 1; i <= MOVES; i++) {
    await win.mouse.move(x + i * 2, y + i)
    // one move a frame, as a pointer sends them
    await win.evaluate(
      () =>
        new Promise<void>((r) =>
          (
            globalThis as unknown as { requestAnimationFrame(f: () => void): void }
          ).requestAnimationFrame(() => setTimeout(r, 0)),
        ),
    )
  }
  const dragMs = Date.now() - started
  await win.mouse.up()
  // the drag went out as one gesture, named by its edit (DF517)
  await expect(
    win
      .getByRole('banner', { name: 'Shape Editor toolbar' })
      .getByRole('button', { name: /^Undo Move Segment 41 end/ }),
  ).toBeVisible()
  const perf = await win.evaluate(
    () => (globalThis as unknown as { __perf: { frame: number[]; long: number[] } }).__perf,
  )
  // the first moves start the gesture (the drag threshold): measure the rest
  const frames = perf.frame.slice(2)
  const report = {
    segments: SEGMENTS,
    moves: frames.length,
    medianMs: +quantile(frames, 0.5).toFixed(1),
    p90Ms: +quantile(frames, 0.9).toFixed(1),
    maxMs: +Math.max(...frames).toFixed(1),
    maxAt: frames.indexOf(Math.max(...frames)) + 3,
    longTasks: perf.long.length,
    longestTaskMs: perf.long.length > 0 ? +Math.max(...perf.long).toFixed(1) : 0,
    dragMs,
  }
  console.log(`DF530 drag perf: ${JSON.stringify(report)}`)
  expect(frames.length).toBeGreaterThan(MOVES / 2)
  expect(report.medianMs).toBeLessThanOrEqual(30)
})
