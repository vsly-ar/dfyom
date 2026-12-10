// ShapePreview (hardening DF450) with the node 2D port: a region draws its tint and its loops (a
// hole as a second loop), an open path is a bare stroke, an offset item resolves through its
// source, and a shape that does not resolve, an empty path, an unknown id or a missing port show
// the placeholder, as does a record that does not load. Resolutions are cached per shapes array
// and id. The dialog's rows and keys are covered by Shape.test.tsx and e2e/shapes-dialog.e2e.ts.
// Doc: docs/conventions/ui.md#shape-previews-df450
import { render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { fieldContext } from '../../../../core/design/operation'
import type { ShapeDTO, ShapeItemDTO } from '../../../../core/design/shape.dto'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { Quantity } from '../../../../core/quantity/quantity'
import { Ok } from '../../../../shared/result'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations } from '../../test/render'
import { INLINE_LOOPS, LoopsPreview, previewLoops, ShapePreview } from './ShapePreview'

const fs = (
  globalThis as unknown as {
    process: {
      getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array }
    }
  }
).process
const port = loadRegion2dSync(
  fs.getBuiltinModule('node:fs').readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')

const len = (s: string) => Quantity.parse(s, fieldContext('length', 'mm')).unwrap().toDTO()
const xy = (x: string, y: string) =>
  [len(x), len(y)] as [ReturnType<typeof len>, ReturnType<typeof len>]

const item = (i: Record<string, unknown>): ShapeItemDTO => i as unknown as ShapeItemDTO
const plate: ShapeDTO = {
  id: 'shape1',
  name: 'Plate',
  items: [
    item({
      kind: 'rectangle',
      op: 'add',
      center: xy('0', '0'),
      length: len('60'),
      width: len('40'),
      cornerRadius: len('0'),
    }),
    item({ kind: 'circle', op: 'subtract', center: xy('0', '0'), diameter: len('10') }),
  ],
}
const groove: ShapeDTO = {
  id: 'shape2',
  name: 'Groove',
  items: [
    item({
      kind: 'path',
      op: 'add',
      start: xy('0', '0'),
      closed: false,
      segments: [
        { kind: 'line', to: xy('40', '0') },
        { kind: 'line', to: xy('40', '20') },
      ],
    }),
  ],
}
const margin: ShapeDTO = {
  id: 'shape3',
  name: 'Margin',
  items: [
    item({
      kind: 'offset',
      op: 'add',
      shapeId: 'shape1',
      distance: len('4'),
      direction: 'outward',
    }),
  ],
}
// an offset of a shape that is not there: does not resolve
const orphan: ShapeDTO = {
  id: 'shape4',
  name: 'Orphan',
  items: [
    item({
      kind: 'offset',
      op: 'add',
      shapeId: 'shape9',
      distance: len('4'),
      direction: 'outward',
    }),
  ],
}
// a new path: its start point only, draws nothing yet
const sketch: ShapeDTO = {
  id: 'shape5',
  name: 'Sketch',
  items: [item({ kind: 'path', op: 'add', start: xy('0', '0'), closed: true, segments: [] })],
}
// a record that does not load (a rectangle without its corner radius): never throws
const broken: ShapeDTO = {
  id: 'shape6',
  name: 'Broken',
  items: [item({ kind: 'rectangle', op: 'add', center: xy('0', '0'), length: len('6') })],
}
const SHAPES: readonly ShapeDTO[] = [plate, groove, margin, orphan, sketch, broken]

function withPort(children: ReactNode, region = true): React.JSX.Element {
  const shell = createShell(
    createFakeBridge(),
    region ? { region2d: Promise.resolve(Ok(port)) } : {},
  )
  return <ShellProvider shell={shell}>{children}</ShellProvider>
}

const preview = (id: string) => screen.getByTestId(id).querySelector('svg[data-shape-preview]')!

describe('ShapePreview (DF450)', () => {
  it('draws regions, holes, open paths and offsets; a placeholder for the rest', async () => {
    render(
      withPort(
        <ul aria-label="Shapes">
          {[...SHAPES.map((s) => s.id), 'shape9'].map((id) => (
            <li key={id} data-testid={id}>
              <ShapePreview shapeId={id} shapes={SHAPES} size="row" />
            </li>
          ))}
        </ul>,
      ),
    )
    await waitFor(() => expect(preview('shape1')).toHaveAttribute('data-preview', 'region'))
    const p1 = preview('shape1')
    // the tint (even-odd, the hole clear) and one line per loop: outer and hole
    expect(p1.querySelector('path[fill-rule="evenodd"]')).not.toBeNull()
    expect(p1.querySelectorAll('path')).toHaveLength(3)
    expect(p1).toHaveAttribute('width', '40')
    expect(p1).toHaveAttribute('aria-hidden', 'true')
    // an open path: one stroke, no tint
    expect(preview('shape2')).toHaveAttribute('data-preview', 'path')
    expect(preview('shape2').querySelectorAll('path')).toHaveLength(1)
    // an offset resolves through its source
    expect(preview('shape3')).toHaveAttribute('data-preview', 'region')
    // does not resolve, draws nothing yet, does not load, unknown: the placeholder frame
    for (const id of ['shape4', 'shape5', 'shape6', 'shape9']) {
      expect(preview(id)).toHaveAttribute('data-preview', 'none')
      expect(preview(id).querySelector('rect')).not.toBeNull()
      expect(preview(id).querySelector('path')).toBeNull()
    }
    await expectNoAxeViolations()
  })

  it('shows the placeholder until the 2D port is there', () => {
    render(withPort(<ShapePreview shapeId="shape1" shapes={SHAPES} />, false))
    const svg = document.querySelector('svg[data-shape-preview]')!
    expect(svg).toHaveAttribute('data-preview', 'none')
    expect(svg).toHaveAttribute('width', '28')
  })

  it('resolves each shape once per shapes array', () => {
    const a = previewLoops(port, SHAPES, 'shape1')
    expect(a.length).toBe(2)
    expect(previewLoops(port, SHAPES, 'shape1')).toBe(a)
    // a new revision (a new array) resolves again
    expect(previewLoops(port, [...SHAPES], 'shape1')).not.toBe(a)
    expect(previewLoops(undefined, SHAPES, 'shape1')).toEqual([])
  })

  it('draws the inline kinds from loops', () => {
    render(<LoopsPreview loops={INLINE_LOOPS.circle} />)
    const svg = document.querySelector('svg[data-shape-preview]')!
    expect(svg).toHaveAttribute('data-preview', 'region')
    expect(svg.querySelector('path')?.getAttribute('d')).toMatch(/A/)
  })
})
