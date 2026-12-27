// UI audit 2026-12-08 (`.continuous/research/2026-12-08-ui.md`) fixes in the built app, on the
// virtual machine. Windows stay hidden (fixture).
// DF380 (#3) and DF386 (#8): Settings' Back-off distance and Surface map limit inputs have room;
// every switch ends at one x, every value row's control starts at one x.
// DF382 (#4): a full Tab walk (Design without a project, Run connected) never scrolls the window:
// the toolbar stays at the top and Stop keeps its box.
// DF383 (#5): Run's small controls (the DRO's =0 and →0, the quick slots, Stop jog) answer a press
// anywhere in the 44 × 44 px square around their centre, and the Run sliders are 44 px tall.
// DF384 (#6): no Tab stop lands on a toolbar itself (an all-disabled group took one, invisible).
// DF385 (#7): the Run navigator's (i)s stay on their buttons' row.
// DF387 (#9): no axe `label-content-name-mismatch` in Run and Design.
// With DFYOM_SHOTS=<dir>: light and dark captures `<dir>/ui-*-{light,dark}.png`.
// Docs: docs/conventions/ui.md#keyboard-and-focus, docs/conventions/ui.md#spacing-radii-sizes,
// docs/conventions/ui.md#settings
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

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

async function capture(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/ui-${name}-${theme}.png` })
  }
  await page.evaluate(() =>
    (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: 'light' }),
  )
}

/** Two pockets in birch ply, a Flat 6 and a 3020: the audit's walk; the plan id. */
async function walkPlan(page: Page): Promise<string> {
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
  await call('project.create', { name: 'UI audit', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  for (const [x, l] of [
    ['40', '30'],
    ['90', '10'],
  ] as const)
    await call('design.pocket.add', {
      partId,
      shape: { kind: 'rectangle', center: [x, '40'], length: l, width: '12', cornerRadius: '4' },
      depth: '3',
    })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

/**
 * Presses Tab `n` times; fails if a stop lands on a toolbar element itself (DF384: an invisible
 * stop) and returns the window's scroll offset after the walk (DF382: must stay 0).
 */
async function tabWalk(page: Page, n: number): Promise<number> {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press('Tab')
    const role = await page.evaluate(
      () =>
        (
          globalThis as unknown as {
            document: { activeElement: { getAttribute(n: string): string | null } | null }
          }
        ).document.activeElement?.getAttribute('role') ?? null,
    )
    expect(role, `Tab stop ${i + 1} is a toolbar itself`).not.toBe('toolbar')
  }
  return page.locator('header[aria-label="Main toolbar"]').evaluate((h) => {
    const shell = h.parentElement!
    return shell.scrollTop + h.getBoundingClientRect().top
  })
}

/**
 * DF383: for each element matching `selectors`, the points of the 44 px square around its centre
 * that miss it (`wide`: the full 44 px across too, else at most its own width).
 */
async function hitProbes(
  page: Page,
  selectors: readonly string[],
  wide: boolean,
): Promise<string[]> {
  return page.evaluate(
    ([sels, WIDE]) => {
      const doc = (
        globalThis as unknown as {
          document: {
            querySelectorAll(s: string): Iterable<{
              getBoundingClientRect(): { x: number; y: number; width: number; height: number }
              scrollIntoView(o: object): void
              contains(o: unknown): boolean
              getAttribute(n: string): string | null
              textContent: string | null
            }>
            elementFromPoint(x: number, y: number): unknown
          }
        }
      ).document
      const els = (sels as string[]).flatMap((s) => [...doc.querySelectorAll(s)])
      const h = 21
      const pts = [
        [-h, -h],
        [h, -h],
        [-h, h],
        [h, h],
        [0, -h],
        [0, h],
        [-h, 0],
        [h, 0],
      ] as const
      return els.map((el) => {
        // the navigator scrolls: Stop jog sits below the fold at 1440 × 900
        el.scrollIntoView({ block: 'center' })
        const r = el.getBoundingClientRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        // WIDE: the full 44 px across too (the designed 16 px root, DF393, gives the quick slots
        // the room; at a 13 px root they sat closer than 44 px)
        const w = WIDE ? h : Math.min(h, r.width / 2 - 1)
        const misses = pts.filter(
          ([dx, dy]) => !el.contains(doc.elementFromPoint(cx + Math.sign(dx) * w, cy + dy)),
        )
        return `${el.getAttribute('aria-label') ?? el.textContent}: ${misses.length} misses`
      })
    },
    [selectors, wide] as const,
  )
}

/** axe-core's label-content-name-mismatch violations (the visible text, the name). */
async function nameMismatches(page: Page): Promise<string[]> {
  const src = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')
  await page.evaluate(src)
  return page.evaluate(async () => {
    const axe = (
      globalThis as unknown as {
        axe: {
          run(ctx: unknown, opts: unknown): Promise<{ violations: { nodes: { html: string }[] }[] }>
        }
      }
    ).axe
    const r = await axe.run((globalThis as unknown as { document: unknown }).document, {
      runOnly: ['label-content-name-mismatch'],
    })
    return r.violations.flatMap((v) => v.nodes.map((n) => n.html.slice(0, 160)))
  })
}

test('settings: one row layout, fields with room (DF380, DF386) @shell', async ({ dfyom }) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('tab', { name: 'Run' }).click()
  for (const name of ['Back-off distance', 'Surface map limit']) {
    const box = (await dialog.getByRole('combobox', { name }).boundingBox())!
    expect(box.width, `${name}'s input`).toBeGreaterThan(80)
  }
  // the label appears once per row (it was a caption and the field's own label)
  await expect(dialog.getByText('Back-off distance', { exact: true })).toHaveCount(1)
  // every switch ends at one x
  const ends = await dialog
    .getByRole('switch')
    .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().right)))
  expect(ends.length).toBeGreaterThan(3)
  expect(new Set(ends).size, `switch ends ${ends.join(', ')}`).toBe(1)
  // the value rows' controls and the fields' inputs start at one x
  const starts = await dialog
    .getByRole('combobox')
    .evaluateAll((els) =>
      els.map((e) => Math.round((e.closest('[class*="box"]') ?? e).getBoundingClientRect().left)),
    )
  expect(Math.max(...starts) - Math.min(...starts), `control starts ${starts.join(', ')}`).toBe(0)
  await capture(page, 'settings-1440')
  await dialog.getByRole('button', { name: 'Done' }).click()
})

test('design: the designed root font; a Tab walk has no invisible stop, never scrolls (DF382, DF384, DF393) @design', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByRole('button', { name: 'New project' }).first()).toBeVisible()
  // DF393: the designed scale: the font on the body only, the root stays at the 16 px default
  expect(
    await page.evaluate(() => {
      const d = globalThis as unknown as {
        document: { documentElement: object; body: object }
        getComputedStyle: (e: object) => { fontSize: string }
      }
      return [
        d.getComputedStyle(d.document.documentElement).fontSize,
        d.getComputedStyle(d.document.body).fontSize,
      ]
    }),
  ).toEqual(['16px', '13px'])
  expect(await tabWalk(page, 40)).toBe(0)
  await walkPlan(page)
  await expect(page.getByRole('button', { name: /^Pocket 1/ }).first()).toBeVisible()
  expect(await tabWalk(page, 40)).toBe(0)
  expect(await nameMismatches(page)).toEqual([])
})

test('run: Stop stays put through a Tab walk, 44 px targets, (i)s on their rows (DF382, DF383, DF385) @run', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  const planId = await walkPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 1,
    prepare: true,
  })
  const machine = page.getByRole('group', { name: 'Machine' })
  await expect(machine.getByText('Idle')).toBeVisible()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const stop = machine.getByRole('button', { name: 'Stop', exact: true })
  const before = (await stop.boundingBox())!
  await capture(page, 'run-idle-1440')

  // DF383: every small control answers in the 44 px square around its centre
  const probes = await hitProbes(
    page,
    ['button[class*="droZero"]', '[class*="quickSlots"] button', 'button[class*="jogStop"]'],
    true,
  )
  expect(probes.length).toBeGreaterThanOrEqual(6 + 8 + 1)
  for (const p of probes) expect(p).toMatch(/: 0 misses$/)
  // DF383 leftovers: the navigator's machine rows and the jog step cells, 44 px tall (narrower
  // controls across their own width; Go to work zero 44 px across). The navigator's slide-in
  // (DF30) barely ticks in a hidden window: end it, so the panel is where it stays
  await page
    .locator('[data-side="navigator"]')
    .evaluate((e) =>
      (e as unknown as { getAnimations(o: object): { finish(): void }[] })
        .getAnimations({ subtree: true })
        .forEach((a) => a.finish()),
    )
  const rows = await hitProbes(
    page,
    ['[data-run-target] button:not([data-info-trigger])', '[data-jog-steps] [role="radio"]'],
    false,
  )
  expect(rows.length).toBeGreaterThanOrEqual(3 + 7)
  for (const p of rows) expect(p).toMatch(/: 0 misses$/)
  expect(await hitProbes(page, ['button[data-go-zero]'], true)).toEqual([
    'Go to work zero: 0 misses',
  ])
  const slider = page.getByRole('slider', { name: /^Jog feed/ })
  const track = (await slider.evaluate((t) => {
    const r = t.closest('[data-size="run"]')!.getBoundingClientRect()
    return { height: r.height }
  }))!
  expect(track.height).toBeGreaterThanOrEqual(44)
  expect((await slider.boundingBox())!.height).toBeGreaterThanOrEqual(24)

  // DF385: the navigator's (i)s stay on their buttons' row
  const spread = await page.locator('[data-keep-info]').evaluateAll((rows) =>
    rows.map((row) => {
      const ys = [...row.children]
        .map((c) => c.getBoundingClientRect())
        .filter((r) => r.width > 0)
        .map((r) => r.y + r.height / 2)
      return Math.max(...ys) - Math.min(...ys)
    }),
  )
  expect(spread.length).toBeGreaterThanOrEqual(1)
  for (const s of spread) expect(s).toBeLessThan(12)

  // DF387: visible text is part of each accessible name, the operation rows' too ("Pocket 1 T1
  // Clearing 1 min, Pending, Tool 1: …")
  // (in view: axe reads the text of a row half under the navigator's edge as its visible part)
  await page
    .getByRole('list', { name: 'Passes' })
    .evaluate((e) => e.scrollIntoView({ block: 'center' }))
  expect(await nameMismatches(page)).toEqual([])

  // DF382: a long Tab walk scrolls nothing; Stop keeps its box
  await page.locator('body').click({ position: { x: 700, y: 400 } })
  expect(await tabWalk(page, 120)).toBe(0)
  const after = (await stop.boundingBox())!
  expect(after).toEqual(before)
})
