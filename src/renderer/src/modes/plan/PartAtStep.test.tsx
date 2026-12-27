// @module-tag heavy
// DF1125 (PS3): Plan's 3D view at the selected step, in the real window over a real project with
// two setups; main's answers are the test's (one triangle per operation cut). Each row of the
// table, Finished, the old picture kept while a new one is made, an edit, a failure, two quick
// selections, a clicked surface, and axe.
// Doc: docs/plans/proposal-part-at-step.md#what-each-selection-shows
import fs from 'node:fs'
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { len, libraryInput } from '../../../../core/library/library.fixture'
import { flat4, planSetup } from '../../../../core/plan/plan.fixture'
import type { EvaluationMesh, PartStepReply } from '../../../../shared/preload-api'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import type { SceneProps } from '../../viewport/Scene'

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

async function renderPlan() {
  const region2d = loadRegion2dSync(
    fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
  ).unwrap()
  const s = await planSetup({ services: { region2d } })
  const { partId } = s
  await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: '0.5' })
  await s.run('design.hole.add', { partId, center: ['8', '30'], diameter: '4' })
  await s.run('design.clones.add', {
    partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'offset', count: 2, du: '42', dv: '0' }],
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  bridge.handle('plan.toolpath.get', () => ({
    ok: true,
    value: { toolpath: null, stale: false },
    revision: 0,
  }))
  const reply = (ids: readonly string[]): PartStepReply => ({ ok: true, mesh: meshOf(ids) })
  bridge.setPartAtStep((r) => Promise.resolve(reply(r.operationIds)))
  const shell = createShell(bridge, { region2d: Promise.resolve(Ok(region2d)) })
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const plan = () => s.plan(planId)
  const all = () => plan().setups.flatMap((x) => x.operations)
  const op = (design: string) => all().find((o) => o.designOperationIds.includes(design))!
  const whole = () => all().flatMap((o) => o.designOperationIds)
  const evaluated = (status: 'done' | 'pending', inputHash: string) =>
    act(() =>
      bridge.emitEvaluation({
        key: 'p1',
        partId,
        planId,
        status,
        inputHash,
        ...(status === 'done' ? { mesh: meshOf(whole()) } : {}),
      }),
    )
  await waitFor(() => expect(scene()?.stock).toBeTruthy())
  const select = (id: string | null) => act(() => shell.ui.getState().select('plan', id))
  /** The design operations up to `design`, in machining order. */
  const upTo = (design: string) => {
    const at = all().findIndex((o) => o.designOperationIds.includes(design))
    return all()
      .slice(0, at + 1)
      .flatMap((o) => o.designOperationIds)
  }
  const view = (name: string) =>
    within(screen.getByRole('radiogroup', { name: 'Part in the 3D view' })).getByRole('radio', {
      name,
    })
  return { ...r, s, bridge, plan, op, whole, evaluated, select, upTo, view, reply }
}

describe('Plan’s 3D view at the selected step (DF1125)', () => {
  it('draws each selection of the table; Finished: always the finished part', async () => {
    const t = await renderPlan()
    t.evaluated('done', 'h1')
    expect(t.plan().setups).toHaveLength(2)
    // nothing selected: the finished part, the switch there, In process at first
    expect(t.view('In process')).toBeChecked()
    expect(cut()).toEqual(t.whole())
    expect(scene().partStep).toBeNull()
    expect(t.bridge.stepRequests).toHaveLength(0)
    await expectNoAxeViolations()

    // an operation: its own surfaces are there to be marked
    t.select(t.op('pocket1').id)
    await waitFor(() => expect(cut()).toEqual(t.upTo('pocket1')))
    expect(cut()).toContain('pocket1')
    expect(cut().length).toBeLessThan(t.whole().length)
    expect(scene().partStep?.operations).toBe(cut().length)
    expect(scene().surfaceState).toMatchObject({ selectedOperation: 'pocket1', rawStock: true })
    expect(t.bridge.stepRequests.at(-1)!.warmUp.length).toBeGreaterThan(0)
    // main cuts it as far as its tiles and tools go (DF1401)
    expect(t.bridge.stepRequests.at(-1)!.at).toBe(t.op('pocket1').id)

    // a group, all its copies
    const group = t.op('hole1_drill')
    t.select(group.id)
    await waitFor(() => expect(cut()).toEqual(t.upTo('hole1_drill')))
    expect(cut()).toEqual(expect.arrayContaining([...group.designOperationIds]))

    // a setup: up to its last operation, nothing marked
    const first = t.plan().setups[0]!
    t.select(first.id)
    await waitFor(() =>
      expect(cut()).toEqual(first.operations.flatMap((o) => o.designOperationIds)),
    )
    expect(scene().surfaceState.selectedOperation).toBeNull()
    await expectNoAxeViolations()

    // Finished, for the operation too, its surfaces marked; remembered for the window
    t.select(t.op('pocket1').id)
    await t.user.click(screen.getByRole('radio', { name: '3D' }))
    await waitFor(() => expect(cut()).toEqual(t.upTo('pocket1')))
    await t.user.click(t.view('Finished'))
    expect(cut()).toEqual(t.whole())
    expect(scene().partStep).toBeNull()
    expect(scene().surfaceState).toMatchObject({ selectedOperation: 'pocket1', rawStock: false })
    await expectNoAxeViolations()
    t.select(null)
    expect(t.view('Finished')).toBeChecked()
  })

  it('keeps the old picture until the new one is there; only the newest counts', async () => {
    const t = await renderPlan()
    t.evaluated('done', 'h1')
    t.select(t.op('hole1_drill').id)
    await waitFor(() => expect(cut()).toEqual(t.upTo('hole1_drill')))
    const answers: { ids: readonly string[]; give: (r: PartStepReply) => void }[] = []
    t.bridge.setPartAtStep(
      ({ operationIds }) =>
        new Promise((give) => answers.push({ ids: operationIds, give: (r) => give(r) })),
    )
    const bottom = t.plan().setups[0]!
    t.select(bottom.id)
    t.select(t.op('pocket1').id)
    expect(answers).toHaveLength(2)
    // the picture of the hole stays; the pocket it has not got is not marked
    expect(cut()).toEqual(t.upTo('hole1_drill'))
    expect(scene().mesh!.surfaces).not.toContain('pocket1.floor')
    const [old, newest] = [answers[0]!, answers[1]!]
    // main answers the older request aborted, or late: neither changes the picture
    await act(async () => old.give(t.reply(old.ids)))
    expect(cut()).toEqual(t.upTo('hole1_drill'))
    await act(async () => newest.give(t.reply(newest.ids)))
    expect(cut()).toEqual(t.upTo('pocket1'))
    expect(answers).toHaveLength(2)
  })

  it('an edit aborts the request; the next finished evaluation asks again, once', async () => {
    const t = await renderPlan()
    t.evaluated('done', 'h1')
    const aborted: PartStepReply = {
      ok: false,
      error: { code: 'op.aborted', message: 'edited', context: [] } as never,
    }
    t.bridge.setPartAtStep(() => Promise.resolve(aborted))
    t.select(t.op('pocket1').id)
    await act(async () => {})
    expect(cut()).toEqual(t.whole()) // no picture yet: the finished part
    expect(t.bridge.stepRequests).toHaveLength(1)
    t.evaluated('pending', 'h2')
    await act(async () => {})
    expect(t.bridge.stepRequests).toHaveLength(1)
    t.bridge.setPartAtStep((r) => Promise.resolve(t.reply(r.operationIds)))
    t.evaluated('done', 'h2')
    await waitFor(() => expect(cut()).toEqual(t.upTo('pocket1')))
    expect(t.bridge.stepRequests).toHaveLength(2)
    // a step that cannot be made keeps the last picture
    t.bridge.setPartAtStep(() =>
      Promise.resolve({ ok: false, error: { ...aborted.error, code: 'internal.unexpected' } }),
    )
    t.select(t.op('hole1_drill').id)
    await act(async () => {})
    expect(cut()).toEqual(t.upTo('pocket1'))
    expect(scene().surfaceState.outdated).toBe(true)
  })

  // no finding changes and the part is the same: only the plan's own data tells (DF1401)
  it('asks again when another tool cuts the step', async () => {
    const t = await renderPlan()
    // another tool leaves another part: each answer its own (an equal one keeps the mesh drawn, DF1501)
    let answers = 0
    t.bridge.setPartAtStep((r) => {
      const { ok, mesh } = t.reply(r.operationIds) as Extract<PartStepReply, { ok: true }>
      return Promise.resolve({
        ok,
        mesh: { ...mesh, positions: mesh.positions.map((x) => x + answers++) },
      })
    })
    t.evaluated('done', 'h1')
    t.select(t.op('pocket1').id)
    await waitFor(() => expect(cut()).toEqual(t.upTo('pocket1')))
    const asked = () => t.bridge.stepRequests.length
    const again = async (what: string, edit: () => Promise<unknown>) => {
      const before = asked()
      const { mesh, partStep } = scene()
      await act(async () => {
        await edit()
      })
      await waitFor(() => expect(asked(), what).toBeGreaterThan(before))
      await waitFor(() => expect(scene().mesh, what).not.toBe(mesh))
      // an edit of the same step: no cross-fade
      expect(scene().partStep?.key, what).toBe(partStep?.key)
    }
    await again('tool', () =>
      t.s.run('plan.tool.assign', {
        planId: t.plan().id,
        planOperationId: t.op('pocket1').id,
        toolLibraryItemId: t.s.tools.flat4,
      }),
    )
    // the same copy with other values
    await t.s.run('library.tool.update', {
      id: t.s.tools.flat4,
      revision: 1,
      values: libraryInput({ ...flat4(), diameter: len('3') }),
    })
    const copy = t.op('pocket1').tool!
    await again('its library values', () =>
      t.s.run('plan.libraryItem.update', { planId: t.plan().id, snapshotId: copy }),
    )
    expect(t.op('pocket1').tool).toBe(copy)
  })

  it('a click on a surface selects the operation that cut it; the raw stock none', async () => {
    const t = await renderPlan()
    t.evaluated('done', 'h1')
    const click = (operation: string) =>
      act(() =>
        scene().onClick({ surface: `${operation}.floor`, operation }, {
          nativeEvent: { clientX: 0, clientY: 0, altKey: false },
        } as never),
      )
    const region = screen.getByRole('region', { name: '3D viewport' })
    const down = () =>
      act(() => {
        region.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      })
    down()
    click('pocket1')
    const row = await screen.findByRole('button', { name: /^Pocket 1/, pressed: true })
    expect(row).toBeInTheDocument()
    down()
    click('stock')
    expect(row).toHaveAttribute('aria-pressed', 'true')
    down()
    click('hole1_drill')
    await waitFor(() => expect(row).toHaveAttribute('aria-pressed', 'false'))
  })
})
