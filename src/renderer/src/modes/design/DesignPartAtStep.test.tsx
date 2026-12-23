// @module-tag heavy
// DF1126 (PS4): Design's 3D view at the selected step, in the real window over a real project;
// main's answers are the test's (one triangle per operation cut). Finished at first, each kind of
// selection, a pick on the state before its item, the old picture kept, an edit, a design that
// fails, the other modes, and axe. Doc: docs/plans/proposal-part-at-step.md#design
import fs from 'node:fs'
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { planSetup } from '../../../../core/plan/plan.fixture'
import type { EvaluationMesh, PartStepReply } from '../../../../shared/preload-api'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import type { SceneProps } from '../../viewport/Scene'
import { faceSelectionId } from './face-selection'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']}>{children}</div>
  ),
}))
vi.mock('../../viewport/ViewCube', () => ({ ViewCube: () => null }))
vi.mock('../../viewport/Measure3d', () => ({ Measure3d: () => null }))
const drawn = vi.hoisted(() => ({ scene: undefined as unknown }))
vi.mock('../../viewport/Scene', () => ({
  Scene: (p: unknown) => {
    drawn.scene = p
    return null
  },
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))
const scene = () => drawn.scene as SceneProps

const meshOf = (ids: readonly string[]): EvaluationMesh => {
  const surfaces = ['stock.top', ...ids.map((id) => `${id}.floor`)]
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array(surfaces.flatMap(() => [0, 1, 2])),
    triangleSurface: new Uint32Array(surfaces.map((_, i) => i)),
    surfaces,
  }
}
/** The operations cut in the picture drawn. */
const cut = () =>
  scene()
    .mesh!.surfaces.slice(1)
    .map((s) => s.split('.')[0]!)

const reply = (ids: readonly string[]): PartStepReply => ({ ok: true, mesh: meshOf(ids) })

async function renderDesign() {
  const region2d = loadRegion2dSync(
    fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
  ).unwrap()
  const s = await planSetup({ services: { region2d } })
  const { partId } = s
  await s.run('design.hole.add', {
    partId,
    center: ['10', '10'],
    type: 'counterbore',
    fastener: 'M3',
  })
  await s.run('design.clones.add', {
    partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'offset', count: 1, du: '40', dv: '0' }],
  })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  bridge.setPartAtStep((r) => Promise.resolve(reply(r.operationIds)))
  const shell = createShell(bridge, { region2d: Promise.resolve(Ok(region2d)) })
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const all = () => s.part().operations.map((o) => o.id)
  const evaluated = (status: 'done' | 'pending' | 'failed', inputHash: string) =>
    act(() =>
      bridge.emitEvaluation({
        key: 'p1',
        partId,
        status,
        inputHash,
        ...(status === 'done' ? { mesh: meshOf(all()) } : {}),
      }),
    )
  await waitFor(() => expect(scene()?.stock).toBeTruthy())
  const select = (id: string | null) => act(() => shell.ui.getState().select('design', id))
  const upTo = (id: string) => all().slice(0, all().indexOf(id) + 1)
  const view = (name: string) =>
    within(screen.getByRole('radiogroup', { name: 'Part in the 3D view' })).getByRole('radio', {
      name,
    })
  return { ...r, s, partId, bridge, shell, all, evaluated, select, upTo, view }
}

describe('Design’s 3D view at the selected step (DF1126)', () => {
  it('is the finished part at first; In process follows the selection', async () => {
    const t = await renderDesign()
    t.evaluated('done', 'h1')
    expect(t.view('Finished')).toBeChecked()
    t.select('pocket1')
    expect(cut()).toEqual(t.all())
    expect(t.bridge.stepRequests).toHaveLength(0)
    await expectNoAxeViolations()

    await t.user.click(t.view('In process'))
    await waitFor(() => expect(cut()).toEqual(t.upTo('pocket1')))
    expect(scene().partStep?.operations).toBe(2)
    expect(scene().surfaceState).toMatchObject({ selectedOperation: 'pocket1', rawStock: true })
    expect(t.bridge.stepRequests.at(-1)).toMatchObject({
      subject: { kind: 'part', id: t.partId },
      warmUp: [t.upTo('drill1'), ['facing1']],
    })
    await expectNoAxeViolations()

    // a hole with all it owns; a copy: its Clones
    t.select('hole1')
    await waitFor(() => expect(cut()).toEqual(t.upTo('hole1_drill')))
    t.select('clones1_2')
    await waitFor(() => expect(cut()).toEqual(t.all()))
    expect(scene().partStep).not.toBeNull()
    // a floor stays where it is seen; the stock and nothing are the finished part
    t.select(faceSelectionId('pocket1.floor'))
    await waitFor(() => expect(cut()).toEqual(t.upTo('pocket1')))
    t.select(faceSelectionId('stock.top'))
    expect(scene().partStep).toBeNull()
    expect(cut()).toEqual(t.all())
    t.select(null)
    expect(scene().partStep).toBeNull()
    expect(t.view('In process')).toBeChecked()

    // each mode has its own switch
    act(() => t.shell.ui.getState().setMode('plan'))
    act(() => t.shell.ui.getState().setMode('design'))
    expect(t.view('In process')).toBeChecked()
  })

  it('a pick is made on the part before its item, whatever the switch says', async () => {
    const t = await renderDesign()
    t.evaluated('done', 'h1')
    t.select('pocket1')
    expect(t.view('Finished')).toBeChecked()
    // a narrow window (jsdom's): the inspector is closed at first
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await t.user.click(
      await screen.findByRole('button', { name: 'Pick the surface in the viewport' }),
    )
    await waitFor(() => expect(cut()).toEqual(['facing1']))
    expect(scene().surfaceState.pickEligible).toContain('facing1.floor')
    // nothing to choose meanwhile
    expect(screen.queryByRole('radio', { name: 'Finished' })).toBeNull()
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(cut()).toEqual(t.all()))
    expect(t.view('Finished')).toBeChecked()
    expect(scene().partStep).toBeNull()
  })

  it('keeps the old picture until the new one is there, over an edit and another mode', async () => {
    const t = await renderDesign()
    t.evaluated('done', 'h1')
    await t.user.click(t.view('In process'))
    t.select('drill1')
    await waitFor(() => expect(cut()).toEqual(t.upTo('drill1')))
    const answers: { ids: readonly string[]; give: (r: PartStepReply) => void }[] = []
    t.bridge.setPartAtStep(
      ({ operationIds }) => new Promise((give) => answers.push({ ids: operationIds, give })),
    )
    t.select('hole1')
    t.select('pocket1')
    expect(answers).toHaveLength(2)
    expect(cut()).toEqual(t.upTo('drill1'))
    // another step of the same part: no outline of the edit in progress
    expect(scene().outline).toBeNull()
    await act(async () => answers[0]!.give(reply(answers[0]!.ids)))
    expect(cut()).toEqual(t.upTo('drill1'))
    await act(async () => answers[1]!.give(reply(answers[1]!.ids)))
    expect(cut()).toEqual(t.upTo('pocket1'))

    // an edit of the pocket: its outline leads until the step is made again
    t.evaluated('pending', 'h2')
    expect(cut()).toEqual(t.upTo('pocket1'))
    expect(scene().outline).not.toBeNull()
    expect(answers).toHaveLength(2)
    t.evaluated('done', 'h2')
    expect(answers).toHaveLength(3)
    expect(scene().outline).not.toBeNull()
    expect(cut()).toEqual(t.upTo('pocket1'))
    await act(async () => answers[2]!.give(reply(answers[2]!.ids)))
    expect(scene().outline).toBeNull()

    // Run draws the finished part; back in Design the step is there at once
    act(() => t.shell.ui.getState().setMode('run'))
    expect(cut()).toEqual(t.all())
    act(() => t.shell.ui.getState().setMode('design'))
    expect(cut()).toEqual(t.upTo('pocket1'))
    expect(scene().surfaceState.outdated).toBe(false)
  })

  it('a design that fails draws the steps before the failing operation', async () => {
    const t = await renderDesign()
    t.evaluated('done', 'h1')
    await t.user.click(t.view('In process'))
    t.bridge.setPartAtStep((r) =>
      Promise.resolve(
        r.operationIds.includes('hole1_drill')
          ? { ok: false, error: { code: 'geometry.failed', message: 'no', context: [] } as never }
          : reply(r.operationIds),
      ),
    )
    t.evaluated('failed', 'h2')
    t.select('pocket1')
    await waitFor(() => expect(cut()).toEqual(t.upTo('pocket1')))
    await waitFor(() => expect(scene().surfaceState.outdated).toBe(false))
    t.select('hole1')
    await waitFor(() => expect(scene().surfaceState.outdated).toBe(true))
    expect(cut()).toEqual(t.upTo('pocket1'))
  })
})
