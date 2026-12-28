// DF280 sloped floors in the built app, hidden like every window: a pocket's Floor set to Sloped in
// the Design inspector makes a plane (front edge, 15°) and slopes the floor; at 45° the Plan's
// slope finish (DF299: there by default) takes the matching 90° V-bit by itself (flank passes; slice 3: Roughing
// offered beside it), the drawing and the simulation show it; the ball instead (a raster) too.
// With DFYOM_SLOPE_SHOTS=<dir> it writes the captures: the Design inspector and view, the Plan
// drawing, the simulation close-ups of the V-bit flank, the ball raster and the overlap.
// Doc: docs/modes/sloped-floor.md#drawing-simulation-and-design
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SLOPE_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.mouse.move(1, 1)
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${SHOTS}/df280-${name}.png` })
}

/**
 * The view from the right, a little from the front, and closer: the pocket's left end wall shows
 * the floor's profile (shallow at the front, deep at the back); from the front the floor, falling
 * away, hides behind the near rim.
 */
async function fromSide(page: Page, zoom = 2, up = 2): Promise<void> {
  await page.getByRole('region', { name: '3D viewport' }).focus()
  await page.keyboard.press('3')
  await page.waitForTimeout(600)
  for (let k = 0; k < up; k++) await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowLeft')
  for (let k = 0; k < zoom; k++) await page.keyboard.press('+')
  await page.waitForTimeout(400)
}

/**
 * DF280 slice 3: the view from behind, high and a little from the right, closer: a floor falling
 * from the front edge to the back faces the view, its angle against the stock's top.
 */
async function fromBehind(page: Page): Promise<void> {
  await page.getByRole('region', { name: '3D viewport' }).focus()
  await page.keyboard.press('Shift+Digit2')
  await page.waitForTimeout(600)
  for (const k of ['ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowRight', 'ArrowRight', '+', '+', '+'])
    await page.keyboard.press(k)
  await page.waitForTimeout(400)
}

/** The library: a walnut block, flat, ball and 90° V-bit with a wood preset, a machine. */
async function library(
  call: <T>(name: string, args?: object) => Promise<T>,
  tools: readonly string[] = ['Flat 6', 'Ball 6', 'V 90'],
): Promise<{ machine: { id: string }; stock: { id: string } }> {
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '30',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  const wood = {
    name: 'Wood',
    materialClass: 'hardwood',
    spindleSpeed: '18000',
    feedRate: '1200',
    plungeRate: '300',
    stepdown: '2',
    stepover: '2.4',
  }
  for (const tool of [
    { name: 'Flat 6', type: 'flatEndMill', diameter: '6', fluteLength: '25' },
    { name: 'Ball 6', type: 'ballEndMill', diameter: '6', fluteLength: '25' },
    { name: 'V 90', type: 'chamferMill', diameter: '12', fluteLength: '25', angle: '90°' },
  ].filter((t) => tools.includes(t.name)))
    await call('library.tool.add', {
      values: {
        overallLength: '60',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [wood],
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
    },
  })
  return { machine, stock }
}

test('DF280: a sloped pocket floor, its plane, the slope finish with a V-bit flank and a ball @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(600_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { machine, stock } = await library(call)
  await call('project.create', { name: 'Slope', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Seat',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '50',
      width: '12',
      cornerRadius: '4',
    },
    depth: '1',
  })

  // ── Design: Floor › Sloped makes a plane (front edge, 15°) and slopes the floor ──────────────
  await page.keyboard.press('ControlOrMeta+1')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  await inspector.getByRole('radio', { name: 'Sloped', exact: true }).click()
  const part = async () =>
    (
      await call<{ part: { operations: { slope?: string }[]; planes?: { id: string }[] } }>(
        'design.part.get',
        { partId },
      )
    ).part
  await expect.poll(async () => (await part()).operations[0]?.slope).toBe('plane1')
  await expect(inspector.locator('[data-slope-plane]')).toContainText('15°')
  // 45°: a 90° V-bit's flank lies on it
  await call('design.plane.set', { partId, planeId: 'plane1', angle: '45°' })
  await expect(inspector.locator('[data-slope-plane]')).toContainText('45°')
  await call('project.apply', {})
  // slice 2: the view shows the inclined floor once the part is evaluated
  const { jobId } = await call<{ jobId: string }>('design.part.evaluate', { partId })
  const evaluated = await call<{ outcome?: { ok: boolean; value?: { evaluation: string } } }>(
    'job.wait',
    { jobId, timeoutSeconds: 120 },
  )
  expect(evaluated.outcome?.value?.evaluation, JSON.stringify(evaluated)).toBe('done')
  await inspector.locator('[data-slope-plane]').scrollIntoViewIfNeeded()
  if (SHOTS !== undefined) await fromSide(page)
  await shoot(page, 'design')
  // back to the default view for the Plan's captures
  if (SHOTS !== undefined) await page.keyboard.press('4')
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })

  // ── Plan: DF299 the new plan's slope finish took the V-bit by itself ─────────────────────────
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await dock.getByRole('button', { name: 'Add pass' }).click()
  // slice 3: a roughing pass of its own tool is offered too (DF304: under Machining); the slope
  // finish is there already, so it is not offered
  const menu = page.getByRole('menu', { name: 'Add pass' })
  await expect(
    menu
      .getByRole('group', { name: 'Machining' })
      .getByRole('menuitem', { name: 'Roughing', exact: true }),
  ).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Slope finish', exact: true })).toHaveCount(0)
  await shoot(page, 'add-pass')
  await page.keyboard.press('Escape')
  const row = passes.getByRole('button', { name: /^Slope finish/ })
  await expect(row).toContainText('V 90')
  await row.click()
  // slice 2: the pass direction is Across | Along (the angle), Across by default
  const direction = dock.getByRole('radiogroup', { name: 'Direction' })
  await expect(direction.getByRole('radio', { name: 'Across' })).toBeChecked()
  await direction.getByRole('radio', { name: 'Along' }).click()
  await expect(direction.getByRole('radio', { name: 'Along' })).toBeChecked()
  await shoot(page, 'pass-editor')
  await direction.getByRole('radio', { name: 'Across' }).click()
  await expect(direction.getByRole('radio', { name: 'Across' })).toBeChecked()
  // nothing blocks the generation
  const errors = async () =>
    (
      await call<{ warnings: { severity: string; message: string }[] }>('plan.warning.list', {
        planId,
      })
    ).warnings.filter((w) => w.severity === 'error')
  expect(await errors()).toEqual([])

  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  const bar = page.getByRole('group', { name: 'Simulation' })
  const generateAndSimulate = async (name: string) => {
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 180_000 })
    await canvas.getByRole('radio', { name: 'Drawing' }).click()
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText('No toolpath')).toHaveCount(0)
    await shoot(page, `${name}-drawing`)
    await canvas.getByRole('radio', { name: 'Simulation' }).click()
    await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 120_000 })
    const time = bar.getByTestId('plan-sim-time')
    const total = ((await time.textContent()) ?? '').split(' / ')[1]!
    await bar.getByRole('slider', { name: 'Time' }).focus()
    await page.keyboard.press('End')
    await expect(time).toHaveText(`${total} / ${total}`)
    if (SHOTS !== undefined) {
      // slice 3: from behind and above, the slope facing the view (a wheel zoom at a fixed spot
      // missed the pocket)
      await fromBehind(page)
      await shoot(page, `${name}-simulation`)
      await page.keyboard.press('4')
    }
  }
  await generateAndSimulate('vbit-flank')
  const ops = async () =>
    (
      await call<{ operations: { id: string; findings?: unknown }[] }>('plan.operation.list', {
        planId,
      })
    ).operations.map((o) => o.id)
  await expect.poll(async () => (await ops()).some((id) => id.endsWith('_slope'))).toBe(true)

  // ── the ball instead: a raster across the slope ──────────────────────────────────────────────
  await passes.getByRole('button', { name: /^Slope finish/ }).click()
  // the pass's own Tool (DF893 PR8: after the operation's in the inspector)
  await dock.getByRole('combobox', { name: 'Tool' }).last().click()
  await page.getByRole('option', { name: 'Ball 6', exact: true }).click()
  await expect(passes.getByRole('button', { name: /^Slope finish/ })).toContainText('Ball 6')
  await generateAndSimulate('ball-raster')
})

// slice 2: two overlapping slopes at different angles and a flat pocket over them, from the top
// setup; each is planned against the stock the earlier ones left (no recut, the flat one in air)
test('DF280 slice 2: overlapping slopes at 10° and 20°, a flat pocket over them @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(600_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { machine, stock } = await library(call)
  await call('project.create', { name: 'Slopes', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Seat',
    stockLibraryItemId: stock.id,
  })
  const pocket = (center: [string, string], depth: string, slope?: string) =>
    call('design.pocket.add', {
      partId,
      shape: { kind: 'rectangle', center, length: '40', width: '30', cornerRadius: '4' },
      depth,
      ...(slope === undefined ? {} : { slope }),
    })
  await call('design.plane.set', { partId, hinge: 'vMin', angle: '10°' })
  await pocket(['40', '30'], '1', 'plane1')
  await call('design.plane.set', { partId, hinge: 'vMin', angle: '20°' })
  await pocket(['60', '30'], '1', 'plane2')
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '20',
      width: '10',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const listed = async () =>
    (
      await call<{ operations: { id: string; designOperationIds: string[] }[] }>(
        'plan.operation.list',
        { planId },
      )
    ).operations
  // DF299: each took its slope finish (the Ball 6, machined as `<op>_slope`) with the plan
  const sloped = (await listed()).filter((o) =>
    ['pocket1', 'pocket2'].includes(o.designOperationIds[0] ?? ''),
  )
  // DF984: both roughed, then both finished, one run of the ball
  expect(sloped.map((o) => o.id.endsWith('_slope'))).toEqual([false, false, true, true])
  const errors = (
    await call<{ warnings: { severity: string }[] }>('plan.warning.list', { planId })
  ).warnings.filter((w) => w.severity === 'error')
  expect(errors).toEqual([])

  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 300_000 })
  // the toolpaths: each slope reaches its own depth; the flat pocket, in air over them, cuts nothing
  const deepest: Record<string, number> = {}
  for (const o of await listed()) {
    const got = await call<{ toolpath: { passes: { moves: { to: number[] }[] }[] } | null }>(
      'plan.toolpath.get',
      { planId, planOperationId: o.id },
    )
    const zs = (got.toolpath?.passes ?? []).flatMap((p) => p.moves.map((m) => m.to[2]!))
    deepest[`${o.designOperationIds[0]}${o.id.endsWith('_slope') ? '_slope' : ''}`] = Math.min(
      ...zs,
    )
  }
  expect(deepest['pocket3']).toBe(Infinity)
  expect(deepest['pocket1_slope']).toBeLessThan(-5)
  expect(deepest['pocket2_slope']).toBeLessThan(deepest['pocket1_slope']! - 4)
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Pocket 2/ })
    .click()
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  const bar = page.getByRole('group', { name: 'Simulation' })
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 180_000 })
  const time = bar.getByTestId('plan-sim-time')
  const total = ((await time.textContent()) ?? '').split(' / ')[1]!
  await bar.getByRole('slider', { name: 'Time' }).focus()
  await page.keyboard.press('End')
  await expect(time).toHaveText(`${total} / ${total}`)
  if (SHOTS !== undefined) {
    // slice 3: the two floors at their own angles, the step where the 10° floor meets the deeper
    // 20° one between them; the finished floors without their clearing lines
    await fromBehind(page)
    await shoot(page, 'overlap-simulation')
  }
})

// DF1196: a negative depth: the slope starts above the top and runs out in it. With
// DFYOM_SL_DIR=<dir> it writes the inspector and the view, light and dark.
test('DF1196: a sloped pocket of a negative depth runs out in the surface @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(600_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { machine, stock } = await library(call)
  await call('project.create', { name: 'Run out', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Seat',
    stockLibraryItemId: stock.id,
  })
  await call('design.plane.set', { partId, hinge: 'vMin', angle: '15°' })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '50',
      width: '30',
      cornerRadius: '4',
    },
    depth: '1',
    slope: 'plane1',
  })
  await page.keyboard.press('ControlOrMeta+1')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  const depth = inspector.getByRole('combobox', { name: 'Depth', exact: true })
  await depth.fill('-2')
  await depth.press('Enter')
  await expect(inspector.getByText('Runs out 7.46 mm')).toBeVisible()
  await call('project.apply', {})
  const { jobId } = await call<{ jobId: string }>('design.part.evaluate', { partId })
  const evaluated = await call<{ outcome?: { ok: boolean; value?: { evaluation: string } } }>(
    'job.wait',
    { jobId, timeoutSeconds: 120 },
  )
  expect(evaluated.outcome?.value?.evaluation, JSON.stringify(evaluated)).toBe('done')
  await depth.scrollIntoViewIfNeeded()
  const into = process.env['DFYOM_SL_DIR']
  const shots = async (name: string) => {
    if (into === undefined) return
    for (const theme of ['light', 'dark'] as const) {
      // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
      await page.evaluate((t) => {
        const doc = (
          globalThis as unknown as {
            document: { documentElement: { setAttribute(n: string, v: string): void } }
          }
        ).document
        doc.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(600)
      await page.screenshot({ path: `${into}/${name}-${theme}.png` })
    }
  }
  await shots('slope-runs-out')

  // Flat is refused at Depth, nothing changes
  await inspector.getByRole('radio', { name: 'Flat', exact: true }).click()
  await expect(inspector.getByText(/must be greater than 0/i).first()).toBeVisible()
  await expect(inspector.getByRole('radio', { name: 'Sloped', exact: true })).toBeChecked()
  await shots('slope-runs-out-flat-refused')

  // ── Plan: it generates, slope finish and all, without an error ───────────────────────────────
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 180_000 })
  const { warnings } = await call<{ warnings: { severity: string }[] }>('plan.warning.list', {
    planId,
  })
  expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
  const { operations } = await call<{ operations: { id: string }[] }>('plan.operation.list', {
    planId,
  })
  expect(operations.some((o) => o.id.endsWith('_slope'))).toBe(true)
})

test('DF1635: a slope finish without a tool is said in Plan and at the export @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await dfyom.app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = (() =>
      Promise.resolve({
        canceled: false,
        filePath: `${folder}/slope.nc`,
      })) as typeof dialog.showSaveDialog
  }, dfyom.dataDir)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { machine, stock } = await library(call, ['Flat 6'])
  await call('project.create', { name: 'Slope', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Seat',
    stockLibraryItemId: stock.id,
  })
  await call('design.plane.set', { partId, hinge: 'vMin', angle: '10°' })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '50',
      width: '30',
      cornerRadius: '4',
    },
    depth: '2',
    slope: 'plane1',
  })
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  type Op = { id: string }
  const { plan } = await call<{ plan: { setups: { operations: Op[] }[] } }>('plan.get', { planId })
  const planOperationId = plan.setups[0]!.operations[0]!.id
  await call('plan.operation.update', { planId, planOperationId, passes: [{ type: 'slope' }] })
  await page.keyboard.press('ControlOrMeta+2')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  const { jobId } = await call<{ jobId: string }>('plan.toolpath.generate', { planId })
  await call('job.wait', { jobId })
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await expect(navigator.getByText('1 pass without a tool')).toBeVisible()
  await expect(inspector.getByText('Slope left stepped').first()).toBeVisible()
  // no library tool fits: no fix that would make an empty pass
  await expect(inspector.getByRole('button', { name: 'Add slope finish' })).toHaveCount(0)
  await shoot(page, 'no-tool')
  await navigator.getByRole('button', { name: 'Export gCode…' }).click()
  const dialog = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(dialog.getByText(/open warnings? in the plan/)).toBeVisible({ timeout: 60_000 })
  await shoot(page, 'no-tool-export')
  await dialog.getByRole('button', { name: 'Close' }).click()
  // DF1641: with a ball in the library, the pass switched off is switched on by the finding
  await call('library.tool.add', {
    values: {
      name: 'Ball 6',
      type: 'ballEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
    },
  })
  await call('plan.operation.update', {
    planId,
    planOperationId,
    passes: [{ type: 'slope', enabled: false }],
  })
  const on = inspector.getByRole('button', { name: 'Turn on slope finish' })
  await expect(on).toBeVisible()
  await shoot(page, 'turn-on')
  await on.click()
  await expect(inspector.getByText('Slope left stepped')).toHaveCount(0)
  // DF1636: what the ball leaves beside the walls is a note
  const again = await call<{ jobId: string }>('plan.toolpath.generate', { planId })
  await call('job.wait', { jobId: again.jobId })
  await expect(inspector.getByText('Slope not cut to its walls')).toBeVisible({ timeout: 90_000 })
  await shoot(page, 'wall-foot')
})
