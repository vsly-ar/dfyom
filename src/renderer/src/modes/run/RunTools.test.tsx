// @module-tag heavy
// Hardening DF972: Run's Tools group: closed with the number of tools, remembered once opened; each
// tool once in the program's order with number, diameter and stickout, the one in the spindle
// marked during a run of this setup; the laser's leg, the Z0 tool and inches.
// Doc: docs/modes/run-layout.md#tools-of-the-setup-df972
import { act, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { plateEtch, type PlateEtch } from '../../../../core/plan/laser-marks.fixture'
import { loadPlanDTO } from '../../../../core/plan/plan'
import { programToolRuns, setupTools } from '../../../../core/plan/program-tools'
import { closedStatus } from '../../../../core/run/service'
import { spindleToolKey } from '../../../../core/run/spindle-tool'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { connectAndHome, infoText, renderRun } from './run-mode.fixture'
import { NO_PLAN, runStoreOf } from './run-store'
import { RunTools } from './RunTools'

const group = () => screen.getByRole('region', { name: 'Tools' })
const toggle = () => within(group()).getByRole('button', { name: /^Tools/ })
const rows = () => within(group()).getAllByRole('listitem')

describe('the Tools group of a plan (DF972)', () => {
  it('closed with the count, then each tool once in the program’s order; remembered open', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const plan = t.plan()
    const setup = plan.setups[0]!
    const loaded = loadPlanDTO(plan, 'mm', 'test').unwrap()
    const tools = setupTools(loaded, setup)
    if (tools === 'leg') throw new Error('a milled setup')
    // the first tool comes back for the last operation
    expect(programToolRuns(plan, setup.id).length).toBeGreaterThan(tools.length)

    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(toggle()).toHaveTextContent(`Tools· ${tools.length}`)
    expect(within(group()).queryByRole('list')).toBeNull()

    await t.user.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(rows().map((r) => r.textContent)).toEqual(
      tools.map(
        (x, i) =>
          `T${i + 1}${x.tool.name}Ø${x.tool.diameter.canonical} mm · stickout ${x.stickout} mm`,
      ),
    )
    expect(infoText(within(group()).getByRole('button', { name: 'About Tools' }))).toMatch(
      /in the order the program first uses them/,
    )
    expect(t.bridge.calls.filter((c) => c.name.startsWith('plan.operation'))).toEqual([])
    await expectNoAxeViolations()

    // remembered: another mode and back
    act(() => t.shell.ui.getState().setMode('plan'))
    act(() => t.shell.ui.getState().setMode('run'))
    expect(await screen.findByRole('button', { name: /^Tools/, expanded: true })).toBeVisible()
  })

  it('marks the tool in the spindle during a run of this setup only', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await t.user.click(toggle())
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    const loaded = loadPlanDTO(plan, 'mm', 'test').unwrap()
    const second = (setupTools(loaded, setup) as Exclude<ReturnType<typeof setupTools>, 'leg'>)[1]!
    const copy = plan.snapshots.find((s) => s.id === second.toolId)!
    const toolInSpindle = {
      tool: { key: spindleToolKey(copy, [second.stickout!]), name: second.tool.name },
    }
    const marked = () => rows().filter((r) => r.getAttribute('aria-current') === 'true')
    // known, but nothing runs
    t.machine.push({ toolInSpindle })
    expect(marked()).toEqual([])
    const of = (planId: string) => ({
      plan: {
        planId,
        planName: plan.name,
        setupId: setup.id,
        setup: 1,
        setups: 1,
        setupName: setup.name,
      },
    })
    t.machine.push({ toolInSpindle, ...t.machine.job('streaming', of(plan.id)) })
    expect(marked()).toHaveLength(1)
    expect(marked()[0]).toHaveTextContent(`T2${second.tool.name}In spindle`)
    // a change waits: not known until confirmed
    t.machine.push({ toolInSpindle: {} })
    expect(marked()).toEqual([])
    t.machine.push({ toolInSpindle, ...t.machine.job('streaming', of('another')) })
    expect(marked()).toEqual([])
  })

  it('manual control or a program file instead of the plan: no group', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const { planId } = runStoreOf(t.bridge).getState()
    expect(group()).toBeInTheDocument()
    act(() => runStoreOf(t.bridge).setState({ planId: NO_PLAN }))
    expect(screen.queryByRole('region', { name: 'Tools' })).toBeNull()
    act(() => runStoreOf(t.bridge).setState({ planId }))
    expect(group()).toBeInTheDocument()
    act(() =>
      runStoreOf(t.bridge).setState({ file: { state: 'loading', path: '/a.nc', name: 'a.nc' } }),
    )
    expect(screen.queryByRole('region', { name: 'Tools' })).toBeNull()
  })

  it('a setup cut in full: no group', async () => {
    const t = await renderRun({ allCut: 'draft' })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Tools' })).toBeNull()
  })
})

describe('a setup that mills nothing, and inches (DF972)', () => {
  const show = (p: PlateEtch, units: 'mm' | 'inch') => {
    const plan = loadPlanDTO(p.plan(), units, 'test').unwrap()
    return renderUi(
      <ShellProvider shell={createShell(createFakeBridge())}>
        <RunTools
          plan={plan}
          setup={plan.setups.find((s) => s.id === p.etchId)!}
          status={closedStatus()}
          units={units}
        />
      </ShellProvider>,
    )
  }

  it('the laser’s leg: no tool, said in the closed group', async () => {
    show(await plateEtch(), 'mm')
    expect(toggle()).toHaveTextContent('Tools· None · laser leg')
    expect(within(group()).queryByRole('listitem', { hidden: true })).toBeNull()
  })

  it('the tool that takes Z0: exact', async () => {
    const r = show(await plateEtch({ stickout: '30' }), 'mm')
    expect(toggle()).toHaveTextContent('Tools· 1')
    if (toggle().getAttribute('aria-expanded') === 'false') await r.user.click(toggle())
    expect(rows().map((x) => x.textContent)).toEqual(['T1Flat 6Ø6 mm · stickout 30 mm · exact'])
  })

  it('an inch project: inches with the program’s decimals', async () => {
    const r = show(await plateEtch({ stickout: '25.4' }), 'inch')
    if (toggle().getAttribute('aria-expanded') === 'false') await r.user.click(toggle())
    expect(rows().map((x) => x.textContent)).toEqual(['T1Flat 6Ø0.2362" · stickout 1" · exact'])
  })
})
