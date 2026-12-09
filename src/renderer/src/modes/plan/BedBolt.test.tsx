// @module-tag heavy
// Bed bolts in the setup inspector's Workholding (hardening DF198 BH4), on the bed-hole-pattern
// doc's worked example (BQ1 open: a fixture, not the user's bed) and the test block (100 × 60 ×
// 20) placed at X 22.8, Y 17: Add › Bolt in a bed hole (asks for the placement first; the free hole
// nearest the stock's front-left corner), the bolt's Hole select and its position on the bed and
// the stock, the derived head Ø and top, the pick in the view (`pickTargets`, Escape ends it) and
// the bolt drawn as a screw; axe on each.
// Spec: docs/modes/bed-hole-pattern.md#4-bolts-on-the-holes-as-obstacles, #ui-sketch, #tests
import { act, screen, waitFor, within } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  exampleBedValues,
  len,
  libraryInput,
  machineValues,
} from '../../../../core/library/library.fixture'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import type { RunScene } from '../../viewport'
import { usePlanScene } from './usePlanScene'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const probe: { scene: RunScene | null } = { scene: null }
function SceneProbe(): null {
  const scene = usePlanScene('plan')
  useEffect(() => {
    probe.scene = scene
  }, [scene])
  return null
}

async function renderBed(opts: { placement?: object; bed?: boolean; items?: object[] } = {}) {
  const s = await planSetup()
  const { kind: _k, ...m } = libraryInput({
    ...machineValues(),
    travel: { x: len('300'), y: len('200'), z: len('80') },
    ...(opts.bed === false ? {} : { bed: exampleBedValues() }),
  }) as { kind?: string }
  const machine = (await s.run('library.machine.add', { values: m })) as { id: string }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const setupId = s.plan(planId).setups[0]!.id
  await s.run('plan.setup.update', {
    planId,
    setupId,
    placement: opts.placement ?? { x: '22.8', y: '17' },
  })
  if (opts.items !== undefined)
    await s.run('plan.workholding.set', { planId, setupId, items: opts.items })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
      <SceneProbe />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const nav = screen.getByRole('navigation', { name: 'Navigator' })
  const list = within(nav).getByRole('list', { name: 'Setups in machining order' })
  await waitFor(() => expect(list.querySelector(':scope > li > div > button')).not.toBeNull())
  await r.user.click(list.querySelector(':scope > li > div > button') as HTMLElement)
  const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })
  await within(inspector()).findByRole('heading', { name: 'Setup' })
  const section = () =>
    within(inspector()).getByRole('region', { name: /^Workholding/ }) as HTMLElement
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  const openAdd = async () => {
    await r.user.click(within(section()).getByRole('button', { name: 'Add' }))
    return screen.findByRole('menuitem', { name: 'Bolt in a bed hole' })
  }
  return { ...r, s, planId, setupId, section, callsOf, openAdd }
}

describe('bed bolts in Workholding', () => {
  it('Add › Bolt in a bed hole puts a screw in the free hole nearest the corner, its sizes from the bed', async () => {
    const t = await renderBed()
    await t.user.click(await t.openAdd())
    await waitFor(() =>
      expect(t.callsOf('plan.workholding.set')).toEqual([
        { planId: t.planId, setupId: t.setupId, items: [{ kind: 'screw', hole: 'B2' }] },
      ]),
    )
    const row = await within(t.section()).findByRole('button', { name: /^Screw 1/ })
    expect(row).toHaveTextContent('in B2 X14 Y13 head 10 top Z8')
    expect(row).toHaveAttribute('aria-expanded', 'true')
    const fields = within(t.section()).getByRole('group', { name: 'Item Screw 1' })
    expect(within(fields).getByRole('combobox', { name: 'Hole' })).toHaveTextContent('B2')
    // where it is: on the bed and on the stock, labels and values
    expect(fields.querySelector('[data-bed-bolt-at="bed"]')).toHaveTextContent(
      'On the bedX 36.8 mm · Y 30 mm',
    )
    expect(fields.querySelector('[data-bed-bolt-at="stock"]')).toHaveTextContent(
      'On the stockX 14 mm · Y 13 mm',
    )
    // no Centre fields; the head Ø and top derived, with their source
    expect(within(fields).queryByLabelText('Centre X', { selector: 'input' })).toBeNull()
    expect(within(fields).getByLabelText('Head diameter', { selector: 'input' })).toHaveValue(
      '10 mm',
    )
    expect(within(fields).getByLabelText('Top above Z0', { selector: 'input' })).toHaveValue('8 mm')
    expect(fields.querySelector('[data-derived="headDiameter"]')).toHaveTextContent('bed bolt')
    expect(fields.querySelector('[data-derived="top"]')).toHaveTextContent('on the stock')
    // drawn as a screw in the plan scene
    await waitFor(() =>
      expect(probe.scene?.workholding?.solids.map((x) => x.itemId)).toEqual(['wh1']),
    )
    await expectNoAxeViolations()
  })

  it('asks for the placement first; no entry without a hole pattern', async () => {
    const t = await renderBed({ placement: { x: '22.8' } })
    const entry = await t.openAdd()
    expect(entry).toHaveAttribute('aria-disabled', 'true')
    expect(entry).toHaveAccessibleDescription('Set the placement first')
    await expectNoAxeViolations()
    await t.user.keyboard('{Escape}')
  })

  it('without a pattern the Add menu has no bed bolt', async () => {
    const t = await renderBed({ bed: false })
    await t.user.click(within(t.section()).getByRole('button', { name: 'Add' }))
    await screen.findByRole('menuitem', { name: /^Screw/ })
    expect(screen.queryByRole('menuitem', { name: 'Bolt in a bed hole' })).toBeNull()
  })

  it('the Hole select moves the bolt; an unplaced axis reads as a value', async () => {
    const t = await renderBed({ items: [{ kind: 'screw', hole: 'B2' }] })
    await t.user.click(await within(t.section()).findByRole('button', { name: /^Screw 1/ }))
    const fields = within(t.section()).getByRole('group', { name: 'Item Screw 1' })
    await t.user.click(within(fields).getByRole('combobox', { name: 'Hole' }))
    await t.user.click(screen.getByRole('option', { name: /^O3 · / }))
    await waitFor(() =>
      expect(t.callsOf('plan.workholding.set').at(-1)).toEqual({
        planId: t.planId,
        setupId: t.setupId,
        items: [{ id: 'wh1', kind: 'screw', hole: 'O3' }],
      }),
    )
    // O3 (296.8, 50) is off the 100 mm stock: the bolt stands on the spoilboard, 8 − 20
    await waitFor(() =>
      expect(fields.querySelector('[data-derived="top"]')).toHaveTextContent('on the spoilboard'),
    )
    expect(within(fields).getByLabelText('Top above Z0', { selector: 'input' })).toHaveValue(
      '-12 mm',
    )
    await act(async () => {
      await t.s.run('plan.setup.update', {
        planId: t.planId,
        setupId: t.setupId,
        placement: { y: null },
      })
    })
    await waitFor(() =>
      expect(fields.querySelector('[data-bed-bolt-at="stock"]')).toHaveTextContent(
        'On the stockY not placed',
      ),
    )
    await expectNoAxeViolations()
  })

  it('picks the hole in the view: every hole a target, the current one pressed; Escape ends it', async () => {
    const t = await renderBed({ items: [{ kind: 'screw', hole: 'B2' }] })
    await t.user.click(await within(t.section()).findByRole('button', { name: /^Screw 1/ }))
    const fields = within(t.section()).getByRole('group', { name: 'Item Screw 1' })
    const pick = within(fields).getByRole('button', { name: 'Pick the hole in the view' })
    await t.user.click(pick)
    expect(within(fields).getByRole('button', { name: 'Click a bed hole' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await waitFor(() => expect(probe.scene?.pickTargets?.targets).toHaveLength(150))
    const targets = probe.scene!.pickTargets!
    expect(targets.kind).toBe('bedHole')
    const b2 = targets.targets.find((x) => x.key === 'B2')!
    // B2 at (14, 13) on the stock, on the spoilboard top (−20); the field's hole pressed
    expect(b2).toMatchObject({ current: true, label: 'B2 · X 14 mm · Y 13 mm' })
    expect(b2.at[2]).toBe(-20)
    await expectNoAxeViolations()
    // a click on C3 sets it and ends the pick
    await act(async () => targets.targets.find((x) => x.key === 'C3')!.onPick())
    await waitFor(() =>
      expect(t.callsOf('plan.workholding.set').at(-1)).toMatchObject({
        items: [{ id: 'wh1', kind: 'screw', hole: 'C3' }],
      }),
    )
    await waitFor(() => expect(probe.scene?.pickTargets).toBeUndefined())
    // Escape ends a pick without a change
    await t.user.click(within(fields).getByRole('button', { name: 'Pick the hole in the view' }))
    await waitFor(() => expect(probe.scene?.pickTargets).toBeDefined())
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(probe.scene?.pickTargets).toBeUndefined())
  })
})
