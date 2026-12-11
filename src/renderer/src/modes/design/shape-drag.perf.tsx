// @vitest-environment jsdom
/**
 * A handle drag on a long path in the Shape Editor window (hardening DF519, UX research
 * 2026-12-10 #2 C5): each drag frame sets the preview, and the window re-renders for it. A
 * 160-segment path's frame took ≈ 270 ms in the app (every row's fields re-rendered); the budget
 * is 30 ms. Measured here in jsdom through the whole window (inspector rows, canvas, outline), the
 * preview set inside `act`, with the rows by coordinates and by size (each size row derives its
 * numbers from the whole path).
 * Outside `npm run check` (timings are flaky in CI): `npm run perf`.
 * Doc: docs/conventions/ui.md#shape-editor (Drag performance)
 */
import '../../test/setup'
import { act, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { PartDTO } from '../../../../core/design/part.dto'
import type { ShapeItem } from '../../../../core/design/shape.dto'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher } from '../../test/bridge'
import { renderUi } from '../../test/render'
import { itemNumbers } from './shape-model'

const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process.getBuiltinModule('node:fs')
const port = loadRegion2dSync(
  fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')

const SEGMENTS = 160
const MOVES = 30
const COMMITS = 15

function median(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

/** A closed path of `n` lines round a 40 mm circle (an imported outline's size). */
function ring(n: number): Record<string, unknown> {
  const pt = (i: number) => {
    const a = (2 * Math.PI * i) / n
    return [(40 * Math.cos(a)).toFixed(3), (40 * Math.sin(a)).toFixed(3)]
  }
  return {
    kind: 'path',
    op: 'add',
    start: pt(0),
    closed: true,
    segments: Array.from({ length: n - 1 }, (_, i) => ({ kind: 'line', to: pt(i + 1) })),
  }
}

describe.each(['coords', 'size'] as const)('rows by %s', (mode) => {
  it(`a drag frame and a drag commit on a ${SEGMENTS}-segment path each render in ≤ 30 ms (DF519)`, async () => {
    const d: Dispatcher = await designDispatcher('Lid', 'mm', { region2d: port })
    const src = { kind: 'ui', id: 'perf' } as const
    const run = async (name: string, args: unknown) =>
      (await d.dispatch(name, args, src)).unwrap().value
    const stock = (await run('library.stock.add', {
      values: {
        name: 'Block',
        shape: 'block',
        length: '100',
        width: '100',
        thickness: '20',
        material: { name: '6061-T6', class: 'aluminum' },
      },
    })) as { id: string }
    await run('design.part.add', { name: 'Lid', stockLibraryItemId: stock.id })
    const part = (): PartDTO => Object.values(d.doc.parts)[0]!
    await run('design.shape.add', { partId: part().id, items: [ring(SEGMENTS + 1)] })
    const shape = part().shapes![0]!
    const bridge = createFakeBridge(undefined, 'shapes')
    bridge.bind(d, 'p1', { file: '/p/lid.dfyom' })
    const shell = createShell(bridge, { region2d: Promise.resolve(Ok(port)) })
    // every row in the chosen mode (the window's per-row choice, SegmentList's `modeKey`)
    const rows = Object.fromEntries(
      Array.from({ length: SEGMENTS }, (_, k) => [`${shape.id}/0/${k}`, mode]),
    )
    shell.ui.getState().setSegmentEntry({ rows, last: mode, angle: 'absolute' })
    renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    )
    act(() => bridge.emitShapeEditorTarget({ partId: part().id, shapeId: shape.id }))
    const list = await screen.findByRole(
      'list',
      { name: /Segments of Path 1/ },
      { timeout: 30_000 },
    )
    expect(within(list).getAllByRole('listitem')).toHaveLength(SEGMENTS)

    // a vertex drag: segment 80's end moves a little every frame
    const base = itemNumbers(shape.items[0]!) as Extract<ShapeItem<number>, { kind: 'path' }>
    const frame = (i: number) => {
      const segments = base.segments.map((s, k) =>
        k === SEGMENTS / 2 ? { ...s, to: [s.to[0] + i * 0.37, s.to[1] + i * 0.21] as const } : s,
      )
      act(() =>
        shell.ui.getState().setShapePreview({
          shapeId: shape.id,
          index: 0,
          item: { ...base, segments } as ShapeItem<number>,
        }),
      )
    }
    for (let i = 0; i < 5; i++) frame(i)
    const times: number[] = []
    for (let i = 0; i < MOVES; i++) {
      const t = performance.now()
      frame(i + 5)
      times.push(performance.now() - t)
    }
    act(() => shell.ui.getState().setShapePreview(null))

    // a drag's commit (every 100 ms, SHAPE_COMMIT_MS): the stored path changes and the window
    // renders it; only the rows whose numbers changed render again (the command itself is core's,
    // in the main process in the app: timed apart)
    const renders: number[] = []
    const commands: number[] = []
    for (let i = 0; i < COMMITS; i++) {
      const segments = (ring(SEGMENTS + 1)['segments'] as { kind: string; to: string[] }[]).map(
        (s, k) => (k === SEGMENTS / 2 ? { ...s, to: [String(20 + i * 0.1), s.to[1]!] } : s),
      )
      const t = performance.now()
      await run('design.shape.item.update', {
        partId: part().id,
        shapeId: shape.id,
        index: 0,
        segments,
      })
      const t1 = performance.now()
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
      renders.push(performance.now() - t1)
      commands.push(t1 - t)
    }
    const frame50 = median(times)
    const render50 = median(renders)
    console.log(
      `DF519 ${SEGMENTS} rows by ${mode}: drag frame median ${frame50.toFixed(1)} ms (max ${Math.max(...times).toFixed(1)}), commit render median ${render50.toFixed(1)} ms (command ${median(commands).toFixed(1)} ms)`,
    )
    expect(frame50).toBeLessThanOrEqual(30)
    expect(render50).toBeLessThanOrEqual(30)
  }, 300_000)
})
