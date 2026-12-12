// @module-tag heavy
// Hardening DF670: the semi-manual touch-off pick against the fake bridge bound to a real project
// runtime. A plate drilled all over with Ø6 holes on a 9 mm grid, then a Line with the 6 mm end
// mill, on a machine whose probe is the bit itself (nothing bridges the holes): the Line's run has
// no surface to touch off. Its "Z from" error offers "Pick surface"; the dialog picks the top face
// and a spot, warns "Over a cut" for a spot on a hole, and confirms one
// `plan.operation.update { zRef: { surface, at, manual: true } }`; the error turns into a warning.
// Doc: docs/modes/z-reference.md#bridged-touch-off-df670, docs/conventions/ui.md#labels-not-sentences-df228
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { testStock } from '../../../../core/design/design.fixture'
import { libraryInput, machineValues } from '../../../../core/library/library.fixture'
import type { PlanWarning } from '../../../../core/plan/checks'
import { planSetup } from '../../../../core/plan/plan.fixture'
import type { CallReply } from '../../../../shared/preload-api'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { openInspectorGroup } from '../../test/inspector'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { onPatch } from './ZRefPickDialog'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

// the vendored 2D module read from the repo root (jsdom has no file: import.meta.url)
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process.getBuiltinModule('node:fs')
const nodeRegion2d = () =>
  loadRegion2dSync(fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm')).expect(
    'the vendored 2D module loads',
  )

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })

async function renderDrilled() {
  const s = await planSetup({
    part: false,
    services: { region2d: nodeRegion2d() },
    stock: { ...testStock(), length: '99', width: '54' },
  })
  const partId = s.partId
  await s.run('design.drilling.add', { partId, center: ['4.5', '4.5'], diameter: '6' })
  await s.run('design.clones.add', {
    partId,
    source: { operationIds: ['drill1'] },
    rows: [{ kind: 'grid', cols: 11, rows: 6, du: '9', dv: '9' }],
  })
  await s.run('design.line.add', {
    partId,
    paths: [{ segment: { start: ['10', '27'], end: ['80', '27'] } }],
    depth: '0.5',
  })
  await s.run('project.apply', {})
  const machine = (await s.run('library.machine.add', {
    values: { ...libraryInput(machineValues()), name: 'Bit probe', probe: { kind: 'tool' } },
  })) as { id: string }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const ops = () => s.plan(planId).setups[0]!.operations
  const of = (d: string) => ops().find((o) => o.designOperationIds.includes(d))!.id
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: of('drill1'),
    toolLibraryItemId: s.tools.drill6,
  })
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: of('line1'),
    toolLibraryItemId: s.tools.flat6,
  })
  await s.run('plan.operation.move', {
    planId,
    planOperationId: of('line1'),
    toIndex: ops().length - 1,
  })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  bridge.handle('plan.toolpath.get', () => ok({ toolpath: null, stale: false }))
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })
  const line = of('line1')
  act(() => shell.ui.getState().select('plan', line))
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  const zFindings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
      (w) => w.code === 'plan.zRef',
    )
  return { ...r, s, planId, line, inspector, callsOf, zFindings }
}

describe('onPatch', () => {
  it('a point inside the outer ring and outside its holes', () => {
    const patch = [
      {
        outer: [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ] as [number, number][],
        holes: [
          [
            [4, 4],
            [6, 4],
            [6, 6],
            [4, 6],
          ] as [number, number][],
        ],
      },
    ]
    expect(onPatch(patch, [2, 2])).toBe(true)
    expect(onPatch(patch, [5, 5])).toBe(false)
    expect(onPatch(patch, [12, 5])).toBe(false)
  })
})

describe('pick a touch-off surface when none qualifies (DF670)', () => {
  it('the none error offers Pick surface; the dialog warns over a cut and confirms', async () => {
    const t = await renderDrilled()
    expect(t.zFindings().map((w) => w.rule)).toEqual(['none'])
    await within(t.inspector()).findByRole('region', { name: 'Tool setup' })
    await openInspectorGroup(t.user, t.inspector(), 'Tool setup')
    const fix = await within(t.inspector()).findByRole('button', { name: 'Pick surface' })
    await t.user.click(fix)
    const dialog = await screen.findByRole('dialog', { name: 'Touch-off surface' })
    expect(within(dialog).getByRole('combobox', { name: 'Surface' })).toHaveTextContent(
      'Top face · 0 mm',
    )
    const x = within(dialog).getByLabelText('Touch-off X', { selector: 'input' })
    const y = within(dialog).getByLabelText('Touch-off Y', { selector: 'input' })
    // the suggested spot is on material: no warning
    expect(within(dialog).queryByText('Over a cut')).toBeNull()
    await expectNoAxeViolations(dialog)
    // a hole centre: over a cut, shown at once
    await t.user.clear(x)
    await t.user.type(x, '49.5{Enter}')
    await t.user.clear(y)
    await t.user.type(y, '31.5{Enter}')
    expect(await within(dialog).findByText('Over a cut')).toBeInTheDocument()
    await expectNoAxeViolations(dialog)
    await t.user.click(within(dialog).getByRole('button', { name: 'Touch off here' }))
    await waitFor(() =>
      expect(t.callsOf('plan.operation.update')).toEqual([
        {
          planId: t.planId,
          planOperationId: t.line,
          zRef: { surface: 'stock.top', at: ['49.5 mm', '31.5 mm'], manual: true },
        },
      ]),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // the error is a warning now, and the plan names the spot
    expect(t.zFindings().map((w) => [w.rule, w.severity])).toEqual([['manual', 'warning']])
    await within(t.inspector()).findByRole('button', {
      name: /^Z from for .*: Top face · 0 mm\. Choose the surface$/,
    })
    expect(within(t.inspector()).queryByRole('button', { name: 'Pick surface' })).toBeNull()
  })

  it('the Z from menu offers Pick surface… as well', async () => {
    const t = await renderDrilled()
    await within(t.inspector()).findByRole('region', { name: 'Tool setup' })
    await openInspectorGroup(t.user, t.inspector(), 'Tool setup')
    const button = await within(t.inspector()).findByRole('button', { name: /^Z from for / })
    await t.user.click(button)
    await t.user.click(await screen.findByRole('menuitem', { name: 'Pick surface…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Touch-off surface' })
    await t.user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(t.callsOf('plan.operation.update')).toEqual([])
  })
})
