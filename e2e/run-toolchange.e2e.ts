// Hardening DF169 in the built app: a plan with two tools (a pocket and its chamfer) on a machine
// whose tool-change Z is machine −5 mm, run on the virtual machine. At the tool change the spindle
// waits at machine Z −5 (the program's G53 lift, whatever the work zero) and the dialog says so;
// Machine settings › Tool change (DF228 RL8: a dock tab) shows the value. Windows stay hidden (fixture).
// Docs: docs/architecture/grbl.md#tool-change-position-hardening-df166
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, launchApp, test, zeroXyz } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const ALU = {
  name: 'Alu',
  materialClass: 'aluminum',
  spindleSpeed: '18000',
  feedRate: '900',
  plungeRate: '300',
  stepdown: '1',
  stepover: '2.4',
}

async function twoToolPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  for (const tool of [
    { name: 'Flat 6', type: 'flatEndMill', fluteLength: '20' },
    { name: 'Chamfer 6', type: 'chamferMill', angle: '90', fluteLength: '8' },
  ])
    await call('library.tool.add', {
      values: {
        diameter: '6',
        overallLength: '50',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [ALU],
        ...tool,
      },
    })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      toolChange: { z: '-5' },
    },
  })
  await call('project.create', { name: 'Tool change', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '40',
      width: '24',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call('design.chamfer.add', { partId, edgeOf: 'pocket1', width: '1' })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

test('run: a tool change waits at the machine tool-change Z and says so (DF169) @run', async () => {
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  const { app, rendererErrors } = await launchApp(dataDir)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await twoToolPlan(page)
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    const machine = page.getByRole('group', { name: 'Machine' })

    // Machine settings › Tool change shows the machine's value (DF228 RL8: the dock's tab)
    const dock = page.getByRole('region', { name: 'Dock' })
    await dock.getByRole('tab', { name: 'Machine settings' }).click()
    await expect(
      dock
        .getByRole('tabpanel', { name: 'Machine settings' })
        .getByRole('combobox', { name: 'Tool-change Z (machine)' }),
    ).toHaveValue('-5')

    await navigator.getByRole('radio', { name: 'Simulation' }).click()
    await navigator.getByRole('combobox', { name: 'Time scale' }).click()
    await page.getByRole('option', { name: '10×' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(machine.getByText('Simulation · 10×')).toBeVisible()
    await navigator.getByRole('button', { name: 'Home' }).click()
    await expect(machine.getByText('Idle')).toBeVisible()
    await navigator.getByRole('radio', { name: '100 mm' }).click()
    for (const name of ['Jog X−', 'Jog Y−'])
      for (let i = 0; i < 4; i++) {
        await navigator.getByRole('button', { name }).click()
        await expect(machine.getByText('Idle')).toBeVisible()
      }
    await navigator.getByRole('radio', { name: '10 mm' }).click()
    for (let i = 0; i < 5; i++) {
      await navigator.getByRole('button', { name: 'Jog Z−' }).click()
      await expect(machine.getByText('Idle')).toBeVisible()
    }
    await zeroXyz(page)
    await inspector.getByRole('button', { name: 'Start run' }).click()
    await page
      .getByRole('dialog', { name: 'Start run?' })
      .getByRole('button', { name: 'Start simulation' })
      .click()

    const change = page.getByRole('dialog', { name: /^Tool change \d+$/ })
    await expect(change).toBeVisible({ timeout: 120_000 })
    // DF206: the last card says where it waits and that Continue goes back down
    await expect(change.getByRole('list', { name: 'Steps' })).toContainText(
      'goes back down from the tool-change height (machine Z -5.000 mm; Machine settings › Tool change sets it).',
    )
    // the machine waits there (machine Z), not at the clearance height above the work zero
    const status = await bridgeCall<{ mpos: number[]; workZero: number[] }>(page, 'run.status.get')
    expect(status.mpos[2]).toBeCloseTo(-5, 3)
    expect(status.workZero[2]).toBeLessThan(-40)
    await change.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByText(/^Run complete: \d+ lines in/)).toBeVisible({ timeout: 120_000 })
    await navigator.getByRole('button', { name: 'Stop simulation' }).click()
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
