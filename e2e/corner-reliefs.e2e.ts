// Corner reliefs in the real app (docs/modes/corner-reliefs.md): a sharp pocket gets dogbones from
// its inspector; then T-bones, one moved to its other wall and one left out by clicks on their
// rings in the 3D view; Escape ends the picking; an L-shaped outside profile relieves its inner
// corner. The plan's program then cuts into the relieved corners and not into the one left out.
// With DFYOM_SHOTS=<dir>: <dir>/corner-reliefs-{dogbone,tbone,picking,picked,profile,tip}-{light,dark}.png.
// Windows stay hidden (fixture).
// Doc: docs/modes/corner-reliefs.md#testing, docs/conventions/testing.md#end-to-end
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { PartDTO, ReliefsDTO } from '../src/core/design/part.dto'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openInspectorGroup, test } from './app.fixture'
import { restingAnchors } from './pick-anchors'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const SHOTS = process.env['DFYOM_SHOTS']

async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/corner-reliefs-${name}-${theme}.png` })
  }
}

/** A 100 × 60 × 12 board with Pocket 1, a sharp 40 × 24 rectangle 5 deep about (30, 30). */
async function board(page: Page): Promise<{ partId: string; machineId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '100',
      width: '60',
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
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '300',
          stepdown: '3',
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
  await call('project.create', { name: 'Mortise', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Board',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['30', '30'],
      length: '40',
      width: '24',
      cornerRadius: '0',
    },
    depth: '5',
  })
  return { partId, machineId: machine.id }
}

interface Anchor {
  readonly label: string
  readonly state: string
  readonly x: number
  readonly y: number
}

/**
 * Where a ring is on screen once the view rests (the canvas's `data-pick-anchors`, EdgePick3d):
 * the camera at its end pose (DF926) and the same anchors on two reads.
 */
async function ring(canvas: Locator, label: string): Promise<Anchor> {
  let last = ''
  let found: Anchor | undefined
  await expect(async () => {
    const list = await restingAnchors(canvas)
    const raw = JSON.stringify(list)
    found = list?.find((a) => a.label === label)
    const still = raw === last
    last = raw
    expect(found, `${label} in ${raw}`).toBeDefined()
    expect(still).toBe(true)
  }).toPass({ timeout: 20_000 })
  return found!
}

test('corner reliefs: dogbones, a T-bone moved to its other wall, picked corners @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await board(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const canvas = page.getByRole('region', { name: '3D viewport' }).locator('canvas').first()
  const reliefs = async (id = 'pocket1'): Promise<ReliefsDTO | undefined> => {
    const { operations } = await bridgeCall<{ operations: PartDTO['operations'] }>(
      page,
      'design.operation.list',
      { partId },
    )
    const op = operations.find((o) => o.id === id)
    return op?.kind === 'pocket' || op?.kind === 'profile' ? op.reliefs : undefined
  }

  // ── Dogbones at every corner ────────────────────────────────────────────────────────────────
  await page.keyboard.press('ControlOrMeta+1')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: /^Pocket 1/ }).click()
  const corners = await openInspectorGroup(inspector, 'Corners')
  const relief = corners.getByRole('combobox', { name: 'Relief' })
  await relief.click()
  await page.getByRole('option', { name: 'Dogbone' }).click()
  await expect.poll(reliefs).toMatchObject({ kind: 'dogbone' })
  await expect(corners.getByRole('radio', { name: 'All' })).toBeChecked()
  // Apply chooses the tool, which gives the reliefs their size
  await expect(corners.getByText('Corner reliefs without a tool')).toBeVisible()
  await page.getByRole('button', { name: /^Apply/ }).click()
  await expect(corners.getByText('Corner reliefs without a tool')).toBeHidden()
  await corners.getByRole('combobox', { name: 'Clearance' }).scrollIntoViewIfNeeded()
  await shots(page, 'dogbone')

  // ── T-bones, the front left one along the left wall, the back right corner left out ─────────
  await relief.click()
  await page.getByRole('option', { name: 'T-bone' }).click()
  await expect.poll(reliefs).toMatchObject({ kind: 'tbone' })
  await expect(corners.getByRole('list', { name: 'Corners' }).getByRole('listitem')).toHaveCount(4)
  await corners.getByRole('combobox', { name: 'Clearance' }).scrollIntoViewIfNeeded()
  await shots(page, 'tbone')
  await corners.getByRole('radio', { name: 'Pick' }).click()
  await expect(page.getByText(/^Pick corners for Pocket 1/)).toBeVisible()
  await shots(page, 'picking')
  const other = await ring(canvas, 'Front left · along Y')
  await canvas.click({ position: { x: other.x, y: other.y } })
  await expect.poll(async () => (await reliefs())?.cornerWalls).toEqual([{ corner: 0, wall: 'a' }])
  const out = await ring(canvas, 'Back right')
  await canvas.click({ position: { x: out.x, y: out.y } })
  await expect.poll(async () => (await reliefs())?.corners).toEqual([0, 1, 3])
  await expect(corners.getByRole('checkbox', { name: 'Back right' })).not.toBeChecked()
  await shots(page, 'picked')
  await page.keyboard.press('Escape')
  await expect(page.getByText(/^Pick corners for Pocket 1/)).toBeHidden()
  await expect(corners.getByRole('button', { name: 'Pick corners', exact: true })).toBeVisible()

  // ── An L-shaped outside profile: its inner corner only ──────────────────────────────────────
  const { shapeId } = await bridgeCall<{ shapeId: string }>(page, 'design.shape.add', {
    partId,
    name: 'L',
    items: [
      {
        kind: 'path',
        start: ['0', '0'],
        segments: [
          { kind: 'line', to: ['20', '0'] },
          { kind: 'line', to: ['20', '16'] },
          { kind: 'line', to: ['10', '16'] },
          { kind: 'line', to: ['10', '36'] },
          { kind: 'line', to: ['0', '36'] },
        ],
        closed: true,
      },
    ],
  })
  await bridgeCall(page, 'design.profile.add', {
    partId,
    shape: { kind: 'named', shapeId, center: ['76', '30'] },
    side: 'outside',
    slotWidth: '6.5',
  })
  await navigator.getByRole('button', { name: /^Profile 1/ }).click()
  const outer = await openInspectorGroup(inspector, 'Corners')
  await outer.getByRole('combobox', { name: 'Relief' }).click()
  await page.getByRole('option', { name: 'Dogbone' }).click()
  await expect.poll(() => reliefs('profile1')).toMatchObject({ kind: 'dogbone' })
  await bridgeCall(page, 'project.apply')
  const listed = await bridgeCall<{ reliefs: { operation: string; kind?: string }[] }>(
    page,
    'design.operation.list',
    { partId },
  )
  expect(listed.reliefs.filter((r) => r.operation === 'profile1')).toEqual([
    expect.objectContaining({ index: 3, at: [76, 28], kind: 'dogbone' }),
  ])
  await expect(page.getByText('Evaluation failed')).toHaveCount(0)
  await shots(page, 'profile')

  // ── Relief's (i) draws both kinds ───────────────────────────────────────────────────────────
  await outer.getByTestId('field-info').first().hover()
  await expect(page.getByRole('tooltip').locator('[data-tip-drawing] svg')).toHaveCount(2)
  await shots(page, 'tip')

  // ── The program goes where the design shows reliefs ─────────────────────────────────────────
  const { planId } = await bridgeCall<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  // by the switch: mode keys are not taken while a list field has the focus
  await page.getByRole('radio', { name: 'Plan', exact: true }).click()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  const target = join(dfyom.dataDir, 'board.nc')
  await bridgeCall(page, 'plan.export', { planId, target })
  const at = { x: NaN, y: NaN }
  const cut: [number, number][] = []
  for (const line of readFileSync(target, 'utf8').split('\n')) {
    for (const [, axis, v] of line.matchAll(/([XY])(-?[\d.]+)/g)) at[axis === 'X' ? 'x' : 'y'] = +v!
    if (/^G[123] /.test(line)) cut.push([at.x, at.y])
  }
  /** How near the cutter's centre comes to a point (mm). */
  const near = (x: number, y: number) => Math.min(...cut.map((p) => Math.hypot(p[0] - x, p[1] - y)))
  const r = 3.05
  expect(near(10, 18 + r), 'front left, along the left wall').toBeLessThan(0.2)
  expect(near(50 - r, 18), 'front right, along the front wall').toBeLessThan(0.2)
  expect(near(10 + r, 42), 'back left, along the back wall').toBeLessThan(0.2)
  expect(near(50, 42), 'back right keeps its radius').toBeGreaterThan(3 * Math.SQRT2 - 0.01)
  expect(dfyom.rendererErrors).toEqual([])
})
