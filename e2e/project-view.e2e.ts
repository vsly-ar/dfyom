// DF362 (QoL audit 2026-12-08 #5): a project file opens where it was left. Saved in Plan with its
// second plan shown, the app quit and launched again: Recent projects opens it in Plan on that
// plan. The view lives in app-state.json, not in the project file. Windows stay hidden (fixture).
// Doc: docs/conventions/ui.md#remembered-window-state-and-dialog-folders
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { closeApp, expect, launchApp, test } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** A saved project with a pocket and two plans ("Plan 1", "Plan 1 (copy)"); the file. */
async function lidProject(page: Page, dir: string): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Ply',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '12',
      material: { name: 'Birch ply', class: 'sheetGood' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Ply',
          materialClass: 'sheetGood',
          spindleSpeed: '12000',
          feedRate: '900',
          plungeRate: '300',
          stepdown: '2',
          stepover: '2.4',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '60' },
      maxFeedRate: { x: '2000', y: '2000', z: '600' },
      spindle: { control: 'gcode', maxSpeed: '12000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
    },
  })
  await call('project.create', { name: 'Lid', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['60', '40'], length: '30', width: '20' },
    depth: '3',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  await call('plan.duplicate', { planId })
  const file = join(dir, 'Lid.dfyom')
  await call('project.save', { target: file })
  return file
}

test('a project file opens in the mode and plan it was left in, after a relaunch (DF362) @shell @plan', async () => {
  test.setTimeout(120_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  try {
    const first = await launchApp(dataDir)
    let file: string
    try {
      const page = await first.app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      file = await lidProject(page, dataDir)
      await expect(page.getByRole('dialog', { name: 'Stock' })).toBeHidden()
      await page.keyboard.press('ControlOrMeta+2')
      await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
      const picker = page
        .getByRole('navigation', { name: 'Navigator' })
        .getByRole('combobox', { name: 'Plan', exact: true })
      await picker.click()
      await page.getByRole('option', { name: /\(copy\)$/ }).click()
      await expect(picker).toHaveText(/\(copy\)$/)
      expect(first.rendererErrors).toEqual([])
    } finally {
      await closeApp(first.app)
    }
    // remembered in app state, not in the project file
    const state = JSON.parse(await readFile(join(dataDir, 'app-state.json'), 'utf8')) as {
      projectViews: { path: string; mode: string }[]
    }
    expect(state.projectViews[0]).toMatchObject({ path: file, mode: 'plan' })
    expect(await readFile(file, 'utf8')).not.toContain('projectViews')

    const second = await launchApp(dataDir)
    try {
      const page = await second.app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page
        .getByRole('region', { name: 'Recent projects' })
        .getByRole('button', { name: /^Open Lid/ })
        .click()
      await expect(page).toHaveTitle('Lid')
      await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
      await expect(
        page
          .getByRole('navigation', { name: 'Navigator' })
          .getByRole('combobox', { name: 'Plan', exact: true }),
      ).toHaveText(/\(copy\)$/)
      expect(second.rendererErrors).toEqual([])
    } finally {
      await closeApp(second.app)
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})
