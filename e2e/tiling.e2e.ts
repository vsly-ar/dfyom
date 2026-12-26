// Tiling exit in the real app (hardening DF184, docs/modes/tiling.md#testing): a 500 × 120 mm
// stock on a 320 mm X travel, a pocket across the tiles' boundary and a through outline with tabs
// (library, project and plan through the bridge); through the UI the setup inspector's Tiling
// section tiles it in two; both tiles exported (each program within the travel, the push in tile
// 2's header); Run on the virtual machine at Max: tile 1, the setup change with the push step,
// tile 2 zeroed and aligned on its tile marks, run to Idle.
// Windows stay hidden (fixture). Selectors are roles and accessible names.
// Docs: docs/modes/tiling.md#testing, docs/conventions/testing.md#end-to-end
import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, openInspectorGroup, samePiece, test, zeroXyz } from './app.fixture'
import { chooseCut } from './run-start'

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
  plan: {
    setups: {
      id: string
      name: string
      tile?: { index: number; count: number }
      zero?: { at?: [number, number]; point?: string }
      operations: { id: string; aid?: { kind: string } }[]
    }[]
  }
}

/** Library, a 500 mm long part and its plan on a machine with 320 mm of X travel. */
async function longPlan(page: Page): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '500',
      width: '120',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '300',
          stepdown: '5',
          stepover: '3',
        },
      ],
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'V-bit 90',
      type: 'chamferMill',
      diameter: '6',
      angle: '90',
      fluteLength: '8',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Small router',
      controller: 'grbl',
      travel: { x: '320', y: '320', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Long board', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Long board',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['250', '60'], length: '300', width: '40' },
    depth: '3',
  })
  await call('design.profile.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['250', '60'],
      length: '440',
      width: '80',
      cornerRadius: '5',
    },
    slotWidth: '6',
    tabs: { count: '6', width: '8', thickness: '3' },
  })
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

test('tiling: a stock longer than the travel cut in two tiles, exported and run @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 900 })
  const planId = await longPlan(page)

  // ── Plan: the setup inspector tiles the setup ─────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 64, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const tiling = await openInspectorGroup(inspector, 'Tiling')
  // RL10: the lengths on screen, the sentence behind the (i)
  await expect(tiling.getByText(/, travel 320 mm$/)).toBeVisible()
  await expect(tiling.getByText(/longer than the 320 mm travel/)).toBeAttached()
  await tiling.getByRole('radio', { name: 'X' }).click()
  const overlap = tiling.getByLabel('Overlap', { exact: true })
  await overlap.fill('50')
  await overlap.press('Enter')
  await expect(tiling.getByLabel('Margin', { exact: true })).toHaveValue(/^5/)
  await expect(tiling.getByLabel('Seam', { exact: true })).toHaveValue(/^0\.5/)
  await expect(
    tiling.getByRole('checkbox', { name: 'Marks on the part', exact: true }),
  ).toBeChecked()
  await tiling.getByRole('button', { name: 'Tile this setup' }).click()
  await expect(setups.getByRole('button', { name: /^2\. Top, tile 2/ })).toBeVisible()
  await expect(tiling.getByText(/Tile 1 of 2 · window 310 mm · push 260 mm/)).toBeVisible()
  // the setup list's badges
  await expect(setups.getByText('Tile 1 of 2', { exact: true })).toBeVisible()
  await expect(setups.getByText('Tile 2 of 2', { exact: true })).toBeVisible()

  // the V-bit (the tile marks' tool) has no presets: cutting values through the bridge
  const { plan } = await bridgeCall<PlanView>(page, 'plan.get', { planId })
  expect(plan.setups.map((s) => s.tile?.index)).toEqual([0, 1])
  // TG #559: the corner lies before tile 1's reach, so tiling put its zero on the window start
  const zx = plan.setups[0]!.zero?.at?.[0] ?? 0
  expect(zx).toBeGreaterThan(0)
  expect(plan.setups[0]!.zero?.at?.[1]).toBe(0)
  for (const op of plan.setups[0]!.operations.filter((o) => o.aid !== undefined))
    await bridgeCall(page, 'plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [
        { feeds: { overrides: { spindleSpeed: '9000', feedRate: '300', plungeRate: '150' } } },
      ],
    })

  // ── both tiles exported, each within the travel ─────────────────────────────────────────────
  const programs: string[] = []
  for (const [i, s] of plan.setups.entries()) {
    const target = test.info().outputPath(`tile-${i + 1}.nc`)
    await bridgeCall(page, 'plan.export', { planId, setupId: s.id, target, confirm: true })
    programs.push(await readFile(target, 'utf8'))
  }
  expect(programs[0]).toContain('(Tile 1 of 2)')
  expect(programs[1]).toContain(
    '(Tile 2 of 2: push the stock 260 mm to the left, -X, after tile 1)',
  )
  expect(programs[1]).toContain('(Work zero on Tile mark 1)')
  for (const text of programs) {
    const xs = [...text.matchAll(/^G[0-3][^(\n]*X(-?[\d.]+)/gm)].map((m) => Number(m[1]))
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(320)
  }

  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 60_000 })

  // ── Run tile 1, the push, tile 2 on the virtual machine at Max ────────────────────────────────
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: 'Max' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · Max')).toBeVisible()
  /** Home, then jog to the zero (X by 100 and 10 mm steps, Y −200, Z −50) and zero there. */
  const toZero = async (x100: number, x10: number) => {
    await navigator.getByRole('button', { name: 'Home' }).click()
    await expect(machine.getByText(/^(Idle|Setup change)$/)).toBeVisible()
    await navigator.getByRole('radio', { name: '100 mm' }).click()
    for (const [name, n] of [
      ['Jog X−', x100],
      ['Jog Y−', 2],
    ] as const)
      for (let i = 0; i < n; i++) {
        await navigator.getByRole('button', { name }).click()
        await expect(machine.getByText(/^(Idle|Setup change)$/)).toBeVisible()
      }
    await navigator.getByRole('radio', { name: '10 mm' }).click()
    for (let i = 0; i < x10; i++) {
      await navigator.getByRole('button', { name: 'Jog X−' }).click()
      await expect(machine.getByText(/^(Idle|Setup change)$/)).toBeVisible()
    }
    for (let i = 0; i < 5; i++) {
      await navigator.getByRole('button', { name: 'Jog Z−' }).click()
      await expect(machine.getByText(/^(Idle|Setup change)$/)).toBeVisible()
    }
    await zeroXyz(page)
  }
  // tile 1 cuts stock X 27 … 325 (its tile marks): the stock corner lies 15 mm past the X
  // travel, at machine X −335 (the position, X −311, is stock X 24); tile 1's zero is on the
  // window start, stock X `zx` (TG #559)
  await toZero(3, 1)
  await bridgeCall(page, 'run.workZero.set', { axes: ['x'], values: [24 - zx, 0, 0] })
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await preflight.getByRole('button', { name: 'Start simulation' }).click()
  const waitsUntil = async (end: ReturnType<Page['getByRole']>) => {
    for (;;) {
      const wait = page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
      await expect(wait.or(end)).toBeVisible({ timeout: 120_000 })
      if (await end.isVisible()) return
      const title = (await wait.getByRole('heading').first().textContent()) ?? ''
      await wait.getByRole('button', { name: GO_ON }).click()
      await expect(page.getByRole('dialog', { name: title })).toBeHidden()
    }
  }
  const change = page.getByRole('dialog', { name: 'Setup change: setup 2, Top, tile 2' })
  await waitsUntil(change)
  await expect(
    change.getByText(/Tile 2 of 2: push the stock 260 mm to the left \(−X\)/),
  ).toBeVisible()
  await expect(change.getByRole('button', { name: /^Start (cutting )?setup 2\b/ })).toBeDisabled()
  // the operator pushed the stock and jogs over Tile mark 1: zero there (2 × 100 mm in)
  await change.getByRole('button', { name: 'Align in the Run panel' }).click()
  await expect(change).toBeHidden()
  await toZero(2, 0)
  const panel = inspector.getByRole('region', { name: 'Alignment of Top, tile 2' })
  await panel.getByRole('button', { name: 'Start alignment' }).click()
  await page
    .getByRole('alertdialog', { name: 'Move the spindle over the alignment points?' })
    .getByRole('button', { name: 'Start alignment' })
    .click()
  const entries = panel.getByRole('list', { name: 'Alignment points' })
  const count = await entries.getByRole('listitem').count()
  const current = entries.locator('[aria-current="step"]')
  for (let i = 0; i < count; i++) {
    if (i > 0) await panel.getByRole('button', { name: 'Next', exact: true }).click()
    const box = current.getByRole('checkbox')
    await expect(box).toBeEnabled({ timeout: 30_000 })
    await box.check()
    await expect(box).toBeChecked()
  }
  await panel.getByRole('button', { name: 'Confirm alignment' }).click()
  await expect(panel.getByText('Alignment confirmed', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Back to the setup change (start setup 2)' }).click()
  await samePiece(change)
  await change.getByRole('button', { name: /^Start (cutting )?setup 2\b/ }).click()
  await expect(change).toBeHidden()
  await waitsUntil(page.getByText(/^Run complete: [\d,]+ lines in/))
  await expect(machine.getByText('Idle')).toBeVisible()
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})
