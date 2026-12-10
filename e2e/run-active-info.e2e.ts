// Hardening DF228 RL5 in the built app: the first active (i) of Run on the virtual machine. Each
// view opens: Homing's cycle and corner (the 3D view's highlight), Go to work zero's path, Probe
// Z's plate and cycle, the tool setter's height and spot, the Feed override's chart. Windows stay
// hidden (fixture). With DFYOM_SHOTS=<dir> each open view is captured at 1280×800 in light and
// dark as <dir>/rl5-<view>-<theme>.png.
// Doc: docs/modes/run-layout.md#implementation-rl5
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, launchApp, test, zeroXyz } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function capture(page: Page, view: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${SHOTS}/rl5-${view}-${theme}.png` })
  }
}

async function plan(page: Page): Promise<void> {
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
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      fluteLength: '20',
      diameter: '6',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '900',
          plungeRate: '300',
          stepdown: '1',
          stepover: '2.4',
        },
      ],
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
      probePlateThickness: '10',
      probePlateSize: '30',
      toolSetter: { x: '-700', y: '-20' },
    },
  })
  await call('project.create', { name: 'Active info', unitSystem: 'mm' })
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
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

test('run: the active (i) views open (DF228 RL5) @run', async () => {
  test.setTimeout(300_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  const { app, rendererErrors } = await launchApp(dataDir)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 800 })
    await plan(page)
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    const dock = page.getByRole('region', { name: 'Dock' })
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    const machine = page.getByRole('group', { name: 'Machine' })

    await navigator.getByRole('radio', { name: 'Simulation' }).click()
    await navigator.getByRole('combobox', { name: 'Time scale' }).click()
    await page.getByRole('option', { name: '10×' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(machine.getByText('Simulation · 10×')).toBeVisible()
    await navigator.getByRole('button', { name: 'Home' }).click()
    await expect(machine.getByText('Idle')).toBeVisible()

    // Homing: the cycle inline under the header
    const homing = navigator.getByRole('region', { name: 'Homing' })
    const homingInfo = homing.getByRole('button', { name: 'About Homing' })
    await homingInfo.click()
    const cycle = homing.getByRole('group', { name: 'Homing cycle' })
    await expect(cycle).toBeVisible()
    await expect(cycle.getByRole('img').first()).toHaveAttribute('aria-label', /back right/i)
    await capture(page, 'homing-cycle')
    await cycle.getByRole('button', { name: 'Close Homing cycle' }).click()
    await expect(cycle).toBeHidden()

    // … and the corner in the 3D view (the views menu: right-click)
    await homingInfo.click({ button: 'right' })
    await page.getByRole('menuitemradio', { name: 'Homing corner' }).click()
    await expect(homingInfo).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[data-info-highlight="homing"]')).toHaveText('Homing corner')
    await capture(page, 'homing-corner')
    await homingInfo.click()
    await expect(page.locator('[data-info-highlight]')).toHaveCount(0)

    // over the stock, zeroed, then away: Go to work zero's path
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
    await navigator.getByRole('radio', { name: '100 mm' }).click()
    await navigator.getByRole('button', { name: 'Jog X+' }).click()
    await expect(machine.getByText('Idle')).toBeVisible()
    const zeroInfo = homing.getByTestId('go-zero-info')
    await zeroInfo.click()
    await expect(zeroInfo).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('Path to work zero')).toBeVisible()
    await capture(page, 'work-zero-path')
    await zeroInfo.click()

    // Probe Z: the plate, then the cycle
    await dock.getByRole('tab', { name: 'Probing' }).click()
    const probing = dock.getByRole('tabpanel', { name: 'Probing' })
    await probing.getByTestId('probe-z-info').click()
    const plate = probing.getByRole('group', { name: 'Plate and Z0' })
    await expect(plate).toBeVisible()
    await capture(page, 'probe-plate')
    await plate.getByRole('button', { name: 'Other views' }).click()
    await page.getByRole('menuitemradio', { name: 'Probe cycle' }).click()
    const probeCycle = probing.getByRole('group', { name: 'Probe cycle' })
    await expect(probeCycle).toBeVisible()
    await capture(page, 'probe-cycle')
    await probeCycle.getByRole('button', { name: 'Close Probe cycle' }).click()

    // the tool setter: its height, then its spot in the 3D view
    const setterInfo = probing.getByTestId('setter-info')
    await setterInfo.scrollIntoViewIfNeeded()
    await setterInfo.click()
    const setter = probing.getByRole('group', { name: 'Setter height' })
    await expect(setter).toBeVisible()
    await capture(page, 'setter-height')
    await setter.getByRole('button', { name: 'Close Setter height' }).click()
    await setterInfo.click({ button: 'right' })
    await page.getByRole('menuitemradio', { name: 'Setter spot' }).click()
    await expect(page.locator('[data-info-highlight="setter"]')).toHaveText('Setter spot')
    await capture(page, 'setter-spot')
    await setterInfo.click()

    // the Feed override: programmed vs actual
    const feed = inspector.getByRole('group', { name: 'Feed' })
    const feedInfo = feed.getByRole('button', { name: 'About Feed' })
    await feedInfo.scrollIntoViewIfNeeded()
    await feedInfo.click()
    const chart = feed.getByRole('group', { name: 'Programmed vs actual' })
    await expect(chart).toBeVisible()
    await capture(page, 'override-chart')

    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
