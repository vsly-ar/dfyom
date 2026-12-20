// @module-tag heavy
// The Stickout field in Plan (hardening DF945 TS3, DF966) against the fake bridge bound to a real
// project runtime: empty with the recommended value as its placeholder and the reason under its
// (i); one entered, below the stop refused; Use recommended; a roughing pass's own tool has its own.
// Doc: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { planOpLabel } from '../../../../core/plan/labels'
import { addRoughPass, flat6, opsOf, planSetup } from '../../../../core/plan/plan.fixture'
import { len, libraryInput, machineValues } from '../../../../core/library/library.fixture'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { openPlanInspector, typeInDock } from '../../test/inspector'
import { expectNoAxeViolations, renderUi } from '../../test/render'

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
const region2d = () =>
  loadRegion2dSync(fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm')).expect(
    'the vendored 2D module loads',
  )

/** pocket1 cut by a Ø 6 (60 mm long, 22 mm flutes) and roughed by a Ø 8, in a 21.5 mm deep bore. */
async function renderPocket() {
  const s = await planSetup({ services: { region2d: region2d() } })
  const tool = async (over: object) =>
    (
      (await s.run('library.tool.add', {
        values: libraryInput({ ...flat6(), overallLength: len('60'), ...over }),
      })) as { id: string }
    ).id
  const six = await tool({ name: 'Six' })
  const eight = await tool({ name: 'Eight', diameter: len('8'), shankDiameter: len('8') })
  const { kind: _, ...m } = machineValues()
  const { id: machineLibraryItemId } = (await s.run('library.machine.add', {
    values: {
      ...libraryInput({ ...m, name: 'Router' }),
      holder: { preset: 'er11', colletDepth: '21.5' },
    },
  })) as { id: string }
  const planId = await s.create({ machineLibraryItemId })
  const op = () => opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('pocket1'))!
  const at = { planId, planOperationId: op().id }
  await s.run('plan.tool.assign', { ...at, toolLibraryItemId: six })
  const passId = await addRoughPass(s, planId, [op().id])
  await s.run('plan.operation.update', { ...at, passes: [{ id: passId, tool: eight }] })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = screen.getByRole('navigation', { name: 'Navigator' })
  const list = await within(nav).findByRole('list', { name: 'Plan operations in machining order' })
  const label = planOpLabel(s.plan(planId).design.part, op())
  const row = await waitFor(() => {
    const b = [...list.querySelectorAll<HTMLElement>(':scope > li > button')].find((e) =>
      (e.textContent ?? '').startsWith(label),
    )
    expect(b).toBeDefined()
    return b!
  })
  await r.user.click(row)
  const inspector = await openPlanInspector()
  const fields = () =>
    within(inspector).queryAllByLabelText<HTMLInputElement>('Stickout', { selector: 'input' })
  const stored = () => ({
    op: op().stickout?.source,
    pass: s
      .plan(planId)
      .setups.flatMap((x) => x.passes)
      .find((p) => p.id === passId)!.stickout?.source,
  })
  return { ...r, s, at, inspector, fields, stored }
}

describe('StickoutField (DF945)', () => {
  it('the recommended value as placeholder, why under the (i); entered, refused below the stop, reset', async () => {
    const t = await renderPocket()
    await t.user.click(within(t.inspector).getByRole('button', { name: /^Tool setup/ }))
    const group = within(t.inspector).getByRole('region', { name: 'Tool setup' })
    const field = () =>
      within(group).getByLabelText<HTMLInputElement>('Stickout', { selector: 'input' })
    const enter = async (value: string) => {
      await t.user.clear(field())
      await typeInDock(t.user, field(), `${value}{Enter}`)
    }
    // the shank ends 60 − 21.5 = 38.5 mm out, rounded up
    expect(field().value).toBe('')
    expect(field().placeholder).toMatch(/^39(\.0+)?( mm)?$/)
    expect(within(group).queryByRole('button', { name: 'Use recommended' })).toBeNull()
    expect(field()).toHaveAccessibleDescription(/collet/)
    await expectNoAxeViolations()

    await enter('42')
    await waitFor(() => expect(t.stored()).toEqual({ op: '42', pass: undefined }))
    await enter('38')
    await waitFor(() => expect(group).toHaveTextContent(/38\.50? mm/))
    expect(t.stored().op).toBe('42')
    await t.user.keyboard('{Escape}')

    await t.user.click(within(group).getByRole('button', { name: 'Use recommended' }))
    await waitFor(() => expect(t.stored().op).toBeUndefined())
    await waitFor(() => expect(field().value).toBe(''))
  })

  it('a roughing pass’s own tool has its own field (DF966)', async () => {
    const t = await renderPocket()
    const passes = await within(t.inspector).findByRole('list', { name: 'Passes of the operation' })
    await t.user.click(within(passes).getByRole('button', { name: /^Roughing\b/ }))
    const slot = () =>
      t.fields().find((f) => f.closest('[data-plan-field="passes.rough.stickout"]') !== null)!
    await waitFor(() => expect(slot()).toBeDefined())
    // its max, 60 − 3 × 8 = 36, gives way to the stop
    expect(slot().placeholder).toMatch(/^38\.50? mm$/)
    await typeInDock(t.user, slot(), '43{Enter}')
    await waitFor(() => expect(t.stored()).toEqual({ op: undefined, pass: '43' }))
  })
})
