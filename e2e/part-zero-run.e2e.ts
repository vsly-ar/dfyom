// Stock and part PF4 in the built app, hidden like every window: a 60 × 40 part framed at (20, 10)
// on a 100 × 60 × 20 walnut block, pocketed on its top and its bottom. In Plan the Top's work zero
// goes on the part's front-left corner ("Zero on"); its program equals the stock-corner program
// with every X and Y word moved by (−20, −10). On the virtual machine `prepare` lays G54 on the
// part's corner (the stock corner plus the frame's position), the Top runs, and the setup change
// of the Bottom names the part corner with its offset from the stock corner and draws the frame
// on its picture. With DFYOM_PF4_SHOTS=<dir> it writes the review captures (pf4-*.png).
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf4
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, GO_ON, homeAndWait, openInspectorGroup, test } from './app.fixture'
import { chooseCut } from './run-start'

const SHOTS = process.env['DFYOM_PF4_SHOTS']
const shot = async (target: Locator, name: string): Promise<void> => {
  if (SHOTS !== undefined) await elementShot(target, { path: resolve(SHOTS, `${name}.png`) })
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

interface PlanView {
  plan: { setups: { id: string; name: string; zero?: unknown }[] }
}

/** A framed part with a top and a bottom pocket; the plan with the Top first. */
async function framedPlan(page: Page): Promise<{ planId: string; partId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Walnut',
          materialClass: 'hardwood',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '400',
          stepdown: '2',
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
    },
  })
  await call('project.create', { name: 'Framed lid', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
    frame: { size: ['60', '40'], at: ['20', '10'] },
  })
  const pocket = {
    kind: 'rectangle',
    center: ['30', '20'],
    length: '20',
    width: '14',
    cornerRadius: '4',
  }
  await call('design.pocket.add', { partId, shape: pocket, depth: '2' })
  await call('design.pocket.add', { partId, on: 'stock.bottom', shape: pocket, depth: '2' })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const { plan } = await call<PlanView>('plan.get', { planId })
  const top = plan.setups.find((s) => s.name === 'Top')!
  if (plan.setups[0]!.id !== top.id)
    await call('plan.setup.move', { planId, setupId: top.id, toIndex: 0 })
  return { planId, partId }
}

/** The program's code lines (comments, the header's words, left out). */
const code = (text: string) =>
  text
    .split('\n')
    .map((l) => l.replace(/\(.*\)|;.*$/g, '').trim())
    .filter((l) => l !== '')
const word = (line: string, w: string) => {
  const m = new RegExp(`${w}(-?\\d+(?:\\.\\d+)?)`).exec(line)
  return m === null ? undefined : Number(m[1])
}

test('part frame PF4: the Part corner zero; the program moves by the frame; Run draws the frame @run @plan', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 900 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { planId } = await framedPlan(page)
  const { plan } = await call<PlanView>('plan.get', { planId })
  const [topId, bottomId] = plan.setups.map((s) => s.id) as [string, string]
  const exportTop = async (name: string): Promise<string> => {
    const target = test.info().outputPath(name)
    await call('plan.export', { planId, setupId: topId, target, confirm: true })
    return readFileSync(target, 'utf8')
  }
  const status = () => call<RunStatus>('run.status.get')

  // the stock-corner program and G54 as `prepare` lays it on the stock corner
  const before = await exportTop('stock-corner.nc')
  await call('run.connection.open', { target: 'virtual', planId, timeScale: 'max', prepare: true })
  const corner = (await status()).workZero
  await call('run.connection.close', {})

  // ── Plan: the Top's work zero on the part's front-left corner ───────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^1\. Top/ }).click({ position: { x: 64, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const zeroGroup = await openInspectorGroup(inspector, 'Work zero')
  const zeroOn = zeroGroup.getByRole('combobox', { name: 'Zero on' })
  await expect(zeroOn).toHaveText(/Stock/)
  await zeroOn.click()
  await page.getByRole('option', { name: 'Part · front left' }).click()
  await expect(zeroOn).toHaveText(/Part · front left/)
  // the X/Y fields show where it is: the frame's corner from the stock's
  await expect(zeroGroup.getByLabel('Work zero X', { exact: true })).toHaveValue(/^20(\.0+)?\b/)
  await expect(zeroGroup.getByLabel('Work zero Y', { exact: true })).toHaveValue(/^10(\.0+)?\b/)
  await expect(zeroGroup.getByText('Follows the part', { exact: true })).toBeVisible()
  await expect(setups.getByRole('button', { name: /^1\. Top/ })).toContainText('part front left')
  await zeroGroup.scrollIntoViewIfNeeded()
  await shot(zeroGroup, 'pf4-plan-zero-on')
  expect((await call<PlanView>('plan.get', { planId })).plan.setups[0]!.zero).toEqual({
    part: expect.any(String) as unknown as string,
    corner: 'frontLeft',
  })
  // the Bottom's zero on its part corner too (front left as it lies on the machine)
  const { plan: now } = await call<PlanView>('plan.get', { planId })
  const part = (now.setups[0]!.zero as { part: string }).part
  await call('plan.setup.update', {
    planId,
    setupId: bottomId,
    zero: { part, corner: 'frontLeft' },
  })

  // ── the program: every X and Y moved by exactly (−20, −10), nothing else changed ───────────
  const after = await exportTop('part-corner.nc')
  const [a, b] = [code(before), code(after)]
  expect(b.length).toBe(a.length)
  let coords = 0
  a.forEach((line, i) => {
    const other = b[i]!
    for (const [w, d] of [
      ['X', -20],
      ['Y', -10],
    ] as const) {
      const x = word(line, w)
      const y = word(other, w)
      expect(y === undefined, `${i}: ${line} / ${other}`).toBe(x === undefined)
      if (x === undefined || y === undefined) continue
      const shift = /G53/.test(line) ? 0 : d
      expect(Math.abs(y - x - shift), `${i}: ${line} / ${other}`).toBeLessThan(0.0006)
      coords++
    }
    const rest = (l: string) => l.replace(/[XY]-?\d+(?:\.\d+)?/g, '')
    expect(rest(other), `${i}`).toBe(rest(line))
  })
  expect(coords).toBeGreaterThan(20)
  expect(after).toContain('(Work zero on the front-left corner of part Lid)')
  expect(after).toContain('(Work zero G54 X0 Y0: X 20 Y 10 mm from that corner)')

  // ── Run: G54 on the part's corner, the Top runs, the Bottom's setup change ─────────────────
  await page.getByRole('radio', { name: 'Run' }).click()
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const machine = page.getByRole('group', { name: 'Machine' })
  await call('run.connection.open', { target: 'virtual', planId, timeScale: 'max', prepare: true })
  await expect(machine.getByText('Simulation · Max')).toBeVisible()
  const zero = (await status()).workZero
  expect(zero[0] - corner[0]).toBeCloseTo(20, 6)
  expect(zero[1] - corner[1]).toBeCloseTo(10, 6)
  expect(zero[2]).toBeCloseTo(corner[2], 6)
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await page.mouse.move(1, 1)
  await page.waitForTimeout(800)
  await shot(viewport, 'pf4-run-3d')

  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const go = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(go).toBeEnabled({ timeout: 30_000 })
  await go.click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const change = page.getByRole('dialog', { name: /^Setup change: setup 2\b/ })
  await expect
    .poll(
      async () => {
        if (await waits().isVisible()) await waits().getByRole('button', { name: GO_ON }).click()
        return change.isVisible()
      },
      { timeout: 180_000 },
    )
    .toBe(true)
  // the zero to set: the part's corner and where it lies from the stock corner
  await expect(change.locator('[data-zero-to-set]')).toHaveText(
    'X0 Y0 on the front-left corner of Lid: X 20.000 mm, Y 10.000 mm from the corner front left on the machine (the back-left corner of the bottom face) · Z0 on the bottom face',
  )
  // DF915: the simulation's zero action names the corner it sets: the part's, never the stock's
  const note = change.getByRole('region', { name: 'Simulation' })
  await expect(note.getByRole('button', { name: 'Zero at part front-left corner' })).toBeVisible()
  await expect(note.getByRole('button', { name: 'Zero at stock corner' })).toHaveCount(0)
  const picture = change.getByRole('img', { name: /front-left corner of Lid/ })
  await expect(picture.locator('[data-part-frame]')).toHaveCount(1)
  await picture.scrollIntoViewIfNeeded()
  await shot(change, 'pf4-setup-change')
  expect(dfyom.rendererErrors).toEqual([])
})
