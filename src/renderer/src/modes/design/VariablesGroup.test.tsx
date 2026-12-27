// The navigator's Variables group and its dialog (DF1534, docs/modes/variables.md#ui): rows are
// labels, one dialog adds and edits, name and value go in one undo step.
import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { VariableTable } from '../../../../core/design/variables'
import type { ProjectDoc } from '../../../../core/project/document'
import { createShell, ShellProvider, useReplica } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher } from '../../test/bridge'
import { untipped } from '../../test/help-coverage'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { VariablesGroup } from './VariablesGroup'

const UI = { kind: 'ui', id: 'test' } as const

function Group(): React.JSX.Element | null {
  const r = useReplica()
  if (r.status !== 'open') return null
  const doc = r.doc as ProjectDoc
  return <VariablesGroup doc={doc} table={VariableTable.fromDTO(doc.variables).unwrap()} />
}

async function setup() {
  const d = await designDispatcher('Box', 'mm')
  const set = async (args: object) => (await d.dispatch('project.variable.set', args, UI)).unwrap()
  await set({ name: 'wall', value: '3 mm' })
  await set({ name: 'gap', value: 'wall / 10' })
  const bridge = createFakeBridge()
  bridge.bind(d, 'p1')
  const r = renderUi(
    <ShellProvider shell={createShell(bridge)}>
      <Group />
    </ShellProvider>,
  )
  await screen.findByRole('button', { name: /^wall\s*=/ })
  return { ...r, bridge, d }
}
const dialog = () => screen.findByRole('dialog', { name: /variable$/ })
const field = (root: HTMLElement, name: string) => within(root).getByRole('textbox', { name })

describe('VariablesGroup (DF1534)', () => {
  it('shows name and value as labels; a click edits both in one step', async () => {
    const { user, bridge, d } = await setup()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('button', { name: /^gap\s*=/ })).toHaveTextContent('gap=wall / 10')
    await expectNoAxeViolations()
    await user.click(screen.getByRole('button', { name: /^wall\s*=/ }))
    const ed = await dialog()
    expect(ed).toHaveAccessibleName('Edit variable')
    expect(untipped(ed).missing).toEqual([])
    expect(within(ed).getByText('Used by variables.gap')).toBeInTheDocument()
    const save = within(ed).getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()
    await user.clear(field(ed, 'Name'))
    await user.type(field(ed, 'Name'), 'side')
    await user.clear(field(ed, 'Value'))
    await user.type(field(ed, 'Value'), '4 mm')
    await expectNoAxeViolations()
    await user.click(save)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(
      bridge.calls.filter((c) => c.name === 'project.variable.set').map((c) => c.args),
    ).toEqual([{ name: 'wall', rename: 'side', value: '4 mm' }])
    expect(await screen.findByRole('button', { name: /^gap\s*=/ })).toHaveTextContent(
      'gap=side / 10',
    )
    expect(d.doc.variables?.map((v) => v.name)).toEqual(['side', 'gap'])
  })

  it('[+] adds with the dialog: a free name, a formula’s result, nothing until Add', async () => {
    const { user, bridge } = await setup()
    await user.click(screen.getByRole('button', { name: 'Add variable' }))
    const ed = await dialog()
    expect(field(ed, 'Name')).toHaveValue('var3')
    const add = within(ed).getByRole('button', { name: 'Add' })
    expect(add).toBeDisabled()
    await user.type(field(ed, 'Value'), 'wall * 2')
    expect(within(ed).getByTestId('variable-result')).toHaveTextContent('6 mm')
    // another variable's name would change that one
    await user.clear(field(ed, 'Name'))
    await user.type(field(ed, 'Name'), 'Wall')
    expect(within(ed).getByText('wall exists')).toBeInTheDocument()
    expect(add).toBeDisabled()
    await user.type(field(ed, 'Name'), '2')
    await user.click(add)
    expect(await screen.findByRole('button', { name: /^Wall2\s*=/ })).toBeInTheDocument()
    expect(bridge.calls.filter((c) => c.name === 'project.variable.set')).toHaveLength(1)
  })

  it('keeps the dialog open with the refusal at Value; Cancel changes nothing', async () => {
    const { user, d } = await setup()
    await user.click(screen.getByRole('button', { name: 'gap actions' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit…' }))
    const ed = await dialog()
    await user.clear(field(ed, 'Value'))
    await user.type(field(ed, 'Value'), 'nothing + 1')
    await user.click(within(ed).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(field(ed, 'Value')).toHaveAttribute('aria-invalid', 'true'))
    await user.click(within(ed).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(d.doc.variables?.find((v) => v.name === 'gap')?.value.source).toBe('wall / 10')
  })
})
