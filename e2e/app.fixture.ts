// Launches the built app (out/main/index.js, or a packaged app: DFYOM_E2E_APP) isolated from the
// developer's app data.
// Doc: docs/conventions/testing.md#end-to-end
import { cp, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  _electron as electron,
  expect,
  test as base,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test'

export interface AppFixture {
  readonly app: ElectronApplication
  /** The temp `--data-dir`: app data, Chromium profile and logs (docs/architecture/persistence.md#files-and-folders). */
  readonly dataDir: string
  /** Console errors and uncaught exceptions of every window, collected from creation on. */
  readonly rendererErrors: readonly string[]
}

/** Record a Playwright trace of every launch (CI, or DFYOM_E2E_TRACE=1); kept only for a failed test. */
const TRACE = !!process.env['CI'] || process.env['DFYOM_E2E_TRACE'] === '1'

/** The environment of an app launch: the built renderer, windows hidden. */
export function launchEnv(): Record<string, string> {
  // Without ELECTRON_RENDERER_URL the app loads the built renderer, not a dev server.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (e): e is [string, string] =>
        e[1] !== undefined && e[0] !== 'ELECTRON_RENDERER_URL' && e[0] !== 'ELECTRON_RUN_AS_NODE',
    ),
  )
  // Windows stay hidden (no pop-ups, no focus stealing); DFYOM_E2E_SHOW=1 shows them for debugging.
  if (process.env['DFYOM_E2E_SHOW'] !== '1') env['DFYOM_HIDE_WINDOWS'] = '1'
  // CI has no GPU: SwiftShader as the app's GPU keeps the off-screen windows' compositing off the
  // software path that crashes Electron's GPU process on a resize (hardening DF925). Set it to 1
  // for a CI-like run locally.
  if (process.env['CI']) env['DFYOM_SWIFTSHADER'] = '1'
  return env
}

/**
 * Arguments a test needs when it spawns the app itself (`spawn`, not `electron.launch`): on Linux
 * `--no-sandbox`, which `electron.launch` adds there on its own. Without it Chromium aborts at
 * start (exit by signal, code `null`): Ubuntu 24.04 does not let unprivileged processes create the
 * user namespaces of its sandbox, and `node_modules/electron/dist/chrome-sandbox` is not setuid
 * root (hardening DF437, docs/conventions/testing.md#ci-e2e-job).
 */
export const SPAWN_ARGS: readonly string[] = process.platform === 'linux' ? ['--no-sandbox'] : []

/**
 * Launches the built app on `dataDir` and collects its windows' console errors. The fixture uses
 * it; a test may launch again on the same data dir to close and reopen the app. `args` follow
 * `--data-dir` (e.g. a project file to open, hardening U5).
 */
export async function launchApp(
  dataDir: string,
  args: readonly string[] = [],
): Promise<{ app: ElectronApplication; rendererErrors: string[] }> {
  const env = launchEnv()
  // DFYOM_E2E_APP runs the tests on a packaged app's executable instead (npm run smoke:packaged,
  // docs/conventions/packaging.md#smoke-test).
  const packaged = process.env['DFYOM_E2E_APP']
  const app = await electron.launch(
    packaged
      ? { executablePath: packaged, args: [`--data-dir=${dataDir}`, ...args], env }
      : { args: ['out/main/index.js', `--data-dir=${dataDir}`, ...args], env },
  )
  const rendererErrors: string[] = []
  const watched = new WeakSet<Page>()
  const watch = (page: Page) => {
    if (watched.has(page)) return
    watched.add(page)
    appOf.set(page, app)
    pointAtRest(page)
    page.on('console', (m) => {
      if (m.type() === 'error') rendererErrors.push(`${page.url()}: ${m.text()}`)
    })
    page.on('pageerror', (e) => rendererErrors.push(`${page.url()}: ${e.message}`))
  }
  app.on('window', watch)
  app.windows().forEach(watch)
  await stubMessageBoxes(app)
  if (TRACE) await app.context().tracing.start({ screenshots: true, snapshots: true })
  return { app, rendererErrors }
}

/**
 * Resolves once nothing moves the element: no running animation or transition of its place or size,
 * its own or an ancestor's. Runs in the renderer (this tsconfig has no DOM lib).
 */
async function atRest(el: unknown): Promise<void> {
  type Animation = {
    readonly playState: string
    readonly finished: Promise<unknown>
    readonly effect: {
      getKeyframes(): object[]
      getComputedTiming(): { endTime: number }
    } | null
  }
  type Element = { readonly parentElement: Element | null; getAnimations(): Animation[] }
  const MOVES =
    /^(transform|translate|scale|rotate|top|left|right|bottom|inset|width|height|margin|gridTemplate)/
  // a spinner or a countdown never comes to rest in time
  const LONGEST_MS = 2000
  for (;;) {
    const moving: Promise<unknown>[] = []
    for (let e = el as Element | null; e !== null; e = e.parentElement)
      for (const a of e.getAnimations())
        if (
          a.playState === 'running' &&
          a.effect !== null &&
          a.effect.getComputedTiming().endTime <= LONGEST_MS &&
          a.effect.getKeyframes().some((k) => Object.keys(k).some((p) => MOVES.test(p)))
        )
          moving.push(a.finished)
    if (moving.length === 0) return
    await Promise.allSettled(moving)
  }
}

const POINTER_ACTIONS = ['click', 'dblclick', 'hover', 'check', 'uncheck'] as const
const pointed = new WeakSet<object>()

/**
 * Pointer actions of every locator wait until their target stands still (hardening DF1391).
 * Playwright calls a target stable when two frames show it at one place; on CI's slow frames an
 * opening menu's animation has not begun by then, the pointer goes where the item starts, and the
 * item then moves from under it. Doc: docs/conventions/testing.md#load-stable-tests
 */
function pointAtRest(page: Page): void {
  type Action = (this: Locator, options?: { timeout?: number }) => Promise<void>
  const proto = Object.getPrototypeOf(page.locator('html')) as Record<string, Action>
  if (pointed.has(proto)) return
  pointed.add(proto)
  for (const name of POINTER_ACTIONS) {
    const act = proto[name]!
    proto[name] = async function (options) {
      const started = Date.now()
      const timeout = options?.timeout
      // a target that is not there, or not one, is the action's own error to report
      await this.evaluate(atRest, undefined, timeout ? { timeout } : {}).catch(() => undefined)
      return act.call(
        this,
        timeout ? { ...options, timeout: Math.max(1, timeout - (Date.now() - started)) } : options,
      )
    }
  }
}

/** The app each window belongs to (`elementShot` captures through it). */
const appOf = new WeakMap<Page, ElectronApplication>()

/**
 * A PNG of `target`'s box, through Electron's `webContents.capturePage`, written to `path` if
 * given. Use it instead of `locator.screenshot()` (or `page.screenshot({ clip })`): hidden windows
 * draw off screen (hardening DF901), and there a clipped DevTools capture leaves the 3D view's
 * WebGL canvas out, and blank in later captures until it draws again. A full `page.screenshot()`
 * is fine. Doc: docs/conventions/testing.md#app-playwright-for-electron
 */
export async function elementShot(target: Locator, opts: { path?: string } = {}): Promise<Buffer> {
  const page = target.page()
  const app = appOf.get(page)
  if (app === undefined) throw new Error('elementShot: the page is not an app window')
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (box === null) throw new Error('elementShot: the target has no box')
  const win = await app.browserWindow(page)
  const png = await win.evaluate(async (w, b) => {
    const rect = {
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.round(b.width),
      height: Math.round(b.height),
    }
    return (await w.webContents.capturePage(rect)).toPNG().toString('base64')
  }, box)
  const buffer = Buffer.from(png, 'base64')
  if (opts.path !== undefined) await writeFile(opts.path, buffer)
  return buffer
}

/** What the stubbed native message boxes were asked (main process global, see stubMessageBoxes). */
interface MessageBoxStub {
  /** Label of the button to press; a box without it presses its first "…quit…" button, else Cancel. */
  answer: string | undefined
  readonly asked: { message: string; detail?: string; buttons: string[] }[]
}

/**
 * Native message boxes (the quit confirmations, src/main/index.ts) cannot be driven by Playwright
 * and would show on screen, so every launch replaces them: by default they answer with the quit
 * button ("Quit without saving", "Stop run and quit"), so closing the app at the end of a test
 * never waits. `answerMessageBoxes` picks another button; `askedMessageBoxes` lists the questions.
 */
async function stubMessageBoxes(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const stub: MessageBoxStub = { answer: undefined, asked: [] }
    ;(globalThis as unknown as { dfyomMessageBoxes: MessageBoxStub }).dfyomMessageBoxes = stub
    dialog.showMessageBox = ((...args: unknown[]) => {
      const o = args[args.length - 1] as Electron.MessageBoxOptions
      const buttons = o.buttons ?? ['OK']
      stub.asked.push({ message: o.message, ...(o.detail ? { detail: o.detail } : {}), buttons })
      let response = stub.answer === undefined ? -1 : buttons.indexOf(stub.answer)
      if (response < 0) response = buttons.findIndex((b) => /quit/i.test(b))
      if (response < 0) response = o.cancelId ?? 0
      return Promise.resolve({ response, checkboxChecked: false })
    }) as typeof dialog.showMessageBox
  })
}

/**
 * Closes the app through its normal quit path (`app.close()` quits it). The Library window asks
 * about an unsaved draft in the window itself (Save / Discard / Cancel), not in a native message
 * box, so nothing stubbed answers it; left alone, the quit waits for it forever and the worker's
 * teardown hangs (hardening B1). While the app quits, such a prompt is answered with Discard;
 * returns how many were.
 * Doc: docs/conventions/testing.md#end-to-end
 */
export async function closeApp(app: ElectronApplication): Promise<number> {
  let done = false
  let answered = 0
  const closed = app.close().finally(() => {
    done = true
  })
  const discard = async () => {
    for (const w of app.windows()) {
      const prompt = w.getByRole('dialog', { name: /^Save changes to / })
      if (!(await prompt.isVisible().catch(() => false))) continue
      await prompt
        .getByRole('button', { name: 'Discard' })
        .click({ timeout: 1000 })
        .catch(() => undefined)
      // P8: count a prompt once it is gone, not by the click's result. A click that landed can
      // still reject (Discard lets the quit close the window while Playwright finishes the click),
      // and a prompt still closing must not be clicked and counted again. A click that didn't
      // land leaves the prompt open: the next round tries again.
      const gone = await prompt.waitFor({ state: 'hidden', timeout: 15_000 }).then(
        () => true,
        () => w.isClosed(),
      )
      if (gone) answered++
    }
  }
  while (!done) {
    await Promise.race([closed, new Promise((r) => setTimeout(r, 200))])
    if (!done) await discard()
  }
  await closed
  return answered
}

/** The next native message boxes press the button labelled `label`. */
export async function answerMessageBoxes(app: ElectronApplication, label: string): Promise<void> {
  await app.evaluate((_e, l) => {
    ;(globalThis as unknown as { dfyomMessageBoxes: MessageBoxStub }).dfyomMessageBoxes.answer = l
  }, label)
}

/** The native message boxes asked so far (message, detail, buttons). */
export function askedMessageBoxes(app: ElectronApplication): Promise<MessageBoxStub['asked']> {
  return app.evaluate(
    () => (globalThis as unknown as { dfyomMessageBoxes: MessageBoxStub }).dfyomMessageBoxes.asked,
  )
}

export const test = base.extend<{ dfyom: AppFixture }>({
  // Playwright requires the destructuring pattern for fixture dependencies, even when empty.
  // eslint-disable-next-line no-empty-pattern
  dfyom: async ({}, use, testInfo) => {
    const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
    const { app, rendererErrors } = await launchApp(dataDir)
    try {
      await use({ app, dataDir, rendererErrors })
    } finally {
      const failed = testInfo.status !== testInfo.expectedStatus
      // A trace survives only while the app runs: a test that already closed it has none.
      if (TRACE && failed && app.windows().length > 0) {
        const path = testInfo.outputPath('trace.zip')
        const stopped = await app
          .context()
          .tracing.stop({ path })
          .then(() => true)
          .catch(() => false)
        if (stopped)
          testInfo.attachments.push({ name: 'trace', path, contentType: 'application/zip' })
      }
      if (failed) {
        // the app's logs (main, workers, machine host) next to the trace, before the folder goes
        await cp(join(dataDir, 'logs'), testInfo.outputPath('logs'), { recursive: true }).catch(
          () => undefined,
        )
      }
      await closeApp(app)
      await rm(dataDir, { recursive: true, force: true })
    }
  },
})

/**
 * Selects the Run dock's tab `name`: from its strip, or from its pane's "More tabs" menu where the
 * strip has no room for it (at the designed 16 px root, DF393, the default 1440 px window's dock
 * lists Machine settings there). Doc: docs/conventions/inspector-layout.md (Overflow, DF172)
 */
export async function selectDockTab(page: Page, name: string | RegExp): Promise<void> {
  const dock = page.getByRole('region', { name: 'Dock' })
  // a RegExp for a tab whose name carries its live state ("Spindle, on")
  const tab =
    typeof name === 'string'
      ? dock.getByRole('tab', { name, exact: true })
      : dock.getByRole('tab', { name })
  if ((await tab.count()) === 0) {
    const panes = dock.getByRole('button', { name: 'More tabs' })
    for (let i = 0; i < (await panes.count()); i++) {
      await panes.nth(i).click()
      const item = page.getByRole('menuitem', {
        name: typeof name === 'string' ? new RegExp(`^${name}`) : name,
      })
      if ((await item.count()) > 0) {
        await item.click()
        break
      }
      await page.keyboard.press('Escape')
    }
  } else await tab.click()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
}

/**
 * Chooses `start` (Corners, Grid, Offset, Arc, Mirror) of the open row menu's Make Clones ▸ (QoL
 * Q4): the Clones draft opens with that start's rows. Doc: docs/conventions/ui.md#clones
 */
export async function makeClones(page: Page, start: string): Promise<void> {
  await page.getByRole('menuitem', { name: 'Make Clones', exact: true }).click()
  await page
    .getByRole('menu', { name: 'Make Clones' })
    .getByRole('menuitem', { name: start })
    .click()
  await expect(page.getByRole('menu')).toHaveCount(0)
}

/**
 * Opens one of design mode's part-setup dialogs (D45: Stock, Shapes) from the main
 * toolbar, unless it is open; returns the dialog. While a modal dialog is open the rest of the
 * window is hidden from role queries: close it (`closeDialog`) before using the navigator or the
 * inspector. Doc: docs/conventions/ui.md#design-sidebar-and-setup-dialogs-v04-d45
 */
export async function openPartSetup(page: Page, name: 'Stock' | 'Shapes'): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name })
  if (!(await dialog.isVisible()))
    await page.getByRole('toolbar', { name: 'Part setup' }).getByRole('button', { name }).click()
  await expect(dialog).toBeVisible()
  return dialog
}

/**
 * Makes the Stock dialog's part the whole stock (no part frame), as every part was before stock
 * and part PF2: a new part otherwise starts 9 mm in from each side. Call it in the dialog's form
 * after the stock's sizes are set, before Create part. Specs written for a part that is its stock
 * (stored positions = stock positions, goldens of files without a frame) use it.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf2
 */
export async function wholeStockPart(form: Locator): Promise<void> {
  for (const [stock, part] of [
    ['Length (X)', 'Part length (X)'],
    ['Width (Y)', 'Part width (Y)'],
  ] as const) {
    const size = await form
      .getByLabel(stock, { exact: true })
      .and(form.locator('input'))
      .inputValue()
    const field = form.getByLabel(part, { exact: true }).and(form.locator('input'))
    await field.fill(size)
    await field.press('Enter')
    await field.blur()
  }
}

/** The Shape Editor windows open now (window kind `shapes`), oldest first. */
export async function shapeEditorWindows(app: ElectronApplication): Promise<Page[]> {
  const found: Page[] = []
  for (const w of app.windows()) {
    const kind = await w
      // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
      .evaluate(
        () =>
          (globalThis as unknown as { dfyom?: { windowKind?: string } }).dfyom?.windowKind ?? null,
      )
      .catch(() => null)
    if (kind === 'shapes') found.push(w)
  }
  return found
}

/**
 * The project's Shape Editor window (DF94), once a shape row, "Edit shape" or Window → Shape
 * Editor opened it (hidden like every window); with the parts the tests use: its inspector, its
 * flat view (region "Shape Editor") and its shape list.
 * Doc: docs/conventions/ui.md#shape-editor-window-df94
 */
export async function shapeEditorWindow(app: ElectronApplication): Promise<{
  page: Page
  inspector: Locator
  editor: Locator
  list: Locator
}> {
  let page: Page | undefined
  await expect
    .poll(async () => (page = (await shapeEditorWindows(app))[0]) !== undefined, {
      timeout: 15_000,
    })
    .toBe(true)
  const p = page!
  await p.waitForLoadState('domcontentloaded')
  return {
    page: p,
    inspector: p.getByRole('complementary', { name: 'Inspector' }),
    editor: p.getByRole('region', { name: 'Shape Editor' }),
    list: p.getByRole('navigation', { name: 'Shapes' }),
  }
}

/**
 * Opens the Reference panel in the right sidebar (dogfood DF3: the toolbar's "Reference" toggle)
 * unless it is open; returns the inspector that shows it.
 * Doc: docs/conventions/ui.md#reference-panel-hardening-df2df8
 */
export async function openReferencePanel(page: Page): Promise<Locator> {
  const toggle = page.getByRole('toolbar', { name: 'Part setup' }).getByRole('button', {
    name: 'Reference',
  })
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await expect(inspector.getByRole('heading', { name: 'Reference', exact: true })).toBeVisible()
  return inspector
}

/**
 * Fits the panel's reference to the stock through Fit mode (DF5): `scale` false keeps the scale,
 * else the checked stock dimensions govern (default X and Y); `height` Top / Centre / Bottom.
 */
export async function fitReference(
  panel: Locator,
  opts: { height?: 'Top' | 'Centre' | 'Bottom'; scale?: false } = {},
): Promise<void> {
  await panel.getByRole('button', { name: 'Fit to stock…' }).click()
  const fit = panel.getByRole('region', { name: 'Fit to stock' })
  if (opts.scale === false) await fit.getByRole('checkbox', { name: 'Scale to fit' }).click()
  if (opts.height)
    await fit
      .getByRole('radiogroup', { name: 'Height' })
      .getByRole('radio', { name: opts.height })
      .click()
  await fit.getByRole('button', { name: 'Apply' }).click()
  await expect(fit).toBeHidden()
}

/** What a window did while it should have been idle (`idleActivity`). */
export interface IdleActivity {
  /** WebGL frames drawn (`clear` calls of the viewport's context). */
  readonly frames: number
  /** Run-status pushes the window received. */
  readonly statusPushes: number
}

/**
 * Counts the viewport's WebGL frames and the run-status pushes in `page` over `ms` of wall time
 * (P7, idle cost: an idle window draws nothing and hears nothing; the viewport renders on demand,
 * the machine host posts a status only when it changed). The one wait on time in the suite: idling
 * is what it checks. Counting starts once nothing was drawn for 250 ms: under load the last render
 * of the state the test waited on came up to 60 ms after its event. A window that never rests that
 * long is counted after 3 s all the same, so what keeps drawing is still found.
 * Doc: docs/research/2026-11-23-idle-cost.md
 */
export async function idleActivity(page: Page, ms = 2000): Promise<IdleActivity> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(async (wait) => {
    const g = globalThis as unknown as {
      WebGL2RenderingContext: { prototype: { clear(mask: number): void } }
      dfyom: { run: { onStatus(l: () => void): () => void } }
      setTimeout(fn: () => void, ms: number): void
      requestAnimationFrame(fn: () => void): number
    }
    const pause = (ms: number) => new Promise<void>((r) => g.setTimeout(r, ms))
    const frame = () => new Promise<void>((r) => g.requestAnimationFrame(() => r()))
    const proto = g.WebGL2RenderingContext.prototype
    const clear = proto.clear
    let frames = 0
    let statusPushes = 0
    proto.clear = function (this: unknown, mask: number) {
      frames++
      clear.call(this, mask)
    }
    for (let i = 0, before = -1; i < 12 && before !== frames; i++) {
      before = frames
      await pause(250)
      await frame()
    }
    frames = 0
    const off = g.dfyom.run.onStatus(() => statusPushes++)
    await pause(wait)
    off()
    proto.clear = clear
    return { frames, statusPushes }
  }, ms)
}

/**
 * Whether the window's WebGL is a software renderer (SwiftShader on Linux CI): the app's own test
 * (`isSoftwareRenderer` in sim-surface.ts) of a throwaway context's renderer name. A test that
 * repeats a check over many window states may check fewer there (DF437), at a few frames a second.
 */
export async function softwareRenderer(page: Page): Promise<boolean> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(() => {
    interface Gl {
      getExtension(n: string): unknown
      getParameter(p: number): unknown
    }
    const doc = (
      globalThis as unknown as {
        document: { createElement(t: string): { getContext(k: string): Gl | null } }
      }
    ).document
    const gl = doc.createElement('canvas').getContext('webgl2')
    if (gl === null) return false
    const info = gl.getExtension('WEBGL_debug_renderer_info') as {
      UNMASKED_RENDERER_WEBGL: number
    } | null
    const name = info === null ? '' : String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
    ;(gl.getExtension('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext()
    return /swiftshader|llvmpipe|softpipe|software/i.test(name)
  })
}

/** Closes an open dialog by its "Done" (or `button`) and waits until it is gone. */
export async function closeDialog(dialog: Locator, button = 'Done'): Promise<void> {
  await dialog.getByRole('button', { name: button }).click()
  await expect(dialog).toBeHidden()
}

/**
 * The button that ends a tool change or program pause: a tool change with its Z not set has "Z is
 * already right" there (docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4).
 */
export const GO_ON = /^(Continue|Z is already right|Use this Z anyway)$/

/**
 * Sets the work zero on X, Y and Z with the "0" buttons in the Run inspector's Position table
 * (DF88: there is no "Zero X Y Z" button), waiting for each to reach the DRO and then for the
 * window to have applied the three commands' action events. The DRO follows the machine's status
 * push, which can come well before a command's event under load (1.7 s measured); the event bumps
 * the window's project revision and re-renders it, so a check right after the zeroing (P7's
 * `idleActivity`, P13) would see that render.
 */
export async function zeroXyz(page: Page): Promise<void> {
  const dro = page
    .getByRole('complementary', { name: 'Inspector' })
    .getByRole('table', { name: 'Position' })
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const before = await page.evaluate(() => {
    const g = globalThis as unknown as {
      dfyomZeroEvents?: number
      dfyom: { project: { onEvent(l: (e: { name?: string }) => void): () => void } }
    }
    if (g.dfyomZeroEvents === undefined) {
      g.dfyomZeroEvents = 0
      g.dfyom.project.onEvent((e) => {
        if (e.name === 'run.workZero.set') g.dfyomZeroEvents = (g.dfyomZeroEvents ?? 0) + 1
      })
    }
    return g.dfyomZeroEvents
  })
  for (const axis of ['X', 'Y', 'Z']) {
    await dro.getByRole('button', { name: `Set ${axis} zero` }).click()
    await expect(dro.getByRole('cell', { name: `Work position ${axis}` })).toHaveText(/^-?0\.0+/)
  }
  await expect
    .poll(() =>
      page.evaluate(() => (globalThis as unknown as { dfyomZeroEvents: number }).dfyomZeroEvents),
    )
    .toBe(before + 3)
}

/**
 * Jogs the idle machine `to` a machine position (or `by` a step) through the bridge and waits until
 * it is there and Idle. "Idle" on screen alone does not say so: the jog replies once GRBL took it,
 * before the machine moved, so the next command met state Jog (hardening DF975).
 */
export async function jogAndWait(
  page: Page,
  jog: ({ readonly to: readonly number[] } | { readonly by: readonly number[] }) & {
    readonly feed: number
  },
): Promise<void> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const call = (name: string, args: object) =>
    page.evaluate(
      ([n, a]) =>
        (
          globalThis as unknown as {
            dfyom: {
              call(n: string, a: object): Promise<{ ok: boolean; value?: unknown }>
            }
          }
        ).dfyom.call(n, a),
      [name, args] as const,
    )
  type Status = { state: string; mpos: number[] }
  const status = async () => (await call('run.status.get', {})).value as Status
  const to = 'to' in jog ? jog.to : (await status()).mpos.map((v, i) => v + jog.by[i]!)
  const r = await call('run.machine.jog', jog)
  expect(r.ok, `run.machine.jog ${JSON.stringify(r)}`).toBe(true)
  await expect
    .poll(
      async () => {
        const s = await status()
        return s.state === 'Idle' && s.mpos.every((v, i) => Math.abs(v - to[i]!) < 0.01)
      },
      { timeout: 30_000 },
    )
    .toBe(true)
}

/**
 * The homed virtual machine to where the Run flows set their work zero: 400 mm X− and Y−, then
 * 50 mm Z−, as eight 100 mm and five 10 mm jog-pad clicks did, as two jogs through the bridge
 * (DF437: thirteen clicks, each waiting for Idle, cost 15–25 s a test on a software renderer; the
 * jog pad has its own tests, run-jog and run-manual).
 */
export async function jogToStart(page: Page): Promise<void> {
  await jogAndWait(page, { by: [-400, -400, 0], feed: 3000 })
  await jogAndWait(page, { by: [0, 0, -50], feed: 3000 })
}

/**
 * Clicks `home` (Run's Home button) and waits for that homing to have run: a new
 * `run.machine.home` job finished without error (`job.list`), then the machine Idle. "Idle" on
 * screen alone does not say so: a machine `run.connection.open { prepare: true }` already homed is
 * Idle before the homing starts, and the next command met state Home (hardening DF926: "cannot jog
 * in state Home", "Start run" in Home).
 */
export async function homeAndWait(page: Page, home: Locator): Promise<void> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const call = async <T>(name: string): Promise<T> => {
    const r = await page.evaluate(
      (n) =>
        (
          globalThis as unknown as {
            dfyom: { call(n: string, a: object): Promise<{ ok: boolean; value?: unknown }> }
          }
        ).dfyom.call(n, {}),
      name,
    )
    expect(r.ok, `${name} ${JSON.stringify(r)}`).toBe(true)
    return r.value as T
  }
  type Job = { jobId: string; name: string; state: string; outcome?: { ok: boolean } }
  const homings = async () =>
    (await call<{ jobs: Job[] }>('job.list')).jobs.filter((j) => j.name === 'run.machine.home')
  const before = new Set((await homings()).map((j) => j.jobId))
  await home.click()
  await expect
    .poll(
      async () => {
        const job = (await homings()).find((j) => !before.has(j.jobId))
        if (job === undefined) return 'not started'
        if (job.state !== 'finished') return `homing ${job.state}`
        if (job.outcome?.ok !== true) return `homing failed ${JSON.stringify(job.outcome)}`
        return (await call<{ state: string }>('run.status.get')).state
      },
      { timeout: 60_000 },
    )
    .toBe('Idle')
}

/**
 * Shows an inspector field kept behind a closed More row, accordion or tab (DF110: Anchor,
 * Rotation, Floor fillet radius, Slot width, tab positions) the way a message's target is shown:
 * the field sends the reveal event (`revealInInspector`), every closed disclosure around it opens.
 * `label` is the field's accessible name (an input's label, a radiogroup's name). Specs call this
 * before setting a rarely used field, never ad-hoc clicks on "More (…)".
 * Doc: docs/conventions/inspector-layout.md#inspector-structure-df110
 */
export async function revealField(scope: Locator, label: string): Promise<void> {
  await scope
    .getByLabel(label, { exact: true })
    .first()
    .evaluate((el) => {
      // runs in the renderer; this tsconfig has no DOM lib, hence the structural types
      const Event = (globalThis as unknown as { CustomEvent: new (n: string, o: object) => object })
        .CustomEvent
      ;(el as unknown as { dispatchEvent(e: object): boolean }).dispatchEvent(
        new Event('dfyom-inspector-reveal', { bubbles: true }),
      )
    })
  await expect(scope.getByLabel(label, { exact: true }).first()).toBeVisible()
}

/**
 * Selects inspector tab `name` ("Feeds") in `scope` unless it is selected (DF110 S5: hidden tab
 * panels stay mounted, but role queries skip them). Doc: docs/conventions/inspector-layout.md
 */
export async function openInspectorTab(scope: Locator, name: string): Promise<void> {
  const tab = scope.getByRole('tab', { name: new RegExp(`^${name}\\b`) })
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
}

/**
 * The accessible name of the Plan dock's tab `name` ("Passes"), with or without its severity dot
 * (", has warnings": a finding about one of its fields, also a pass's own since DF880), for
 * `getByRole('tab', { name: planDockTab('Passes') })`. Doc: docs/conventions/ui.md#warnings-and-dfm
 */
export const planDockTab = (name: 'Passes' | 'Feeds' | 'Presets'): RegExp =>
  new RegExp(`^${name}(\\s*, has (warnings|errors))?$`)

/**
 * The pass level of the selected plan operation (it was the Plan dock's tab `name`): the Plan
 * inspector since DF893 PR8 (the operation editor, one column); "Presets" opens its closed
 * accordion. Returns the inspector. Doc: docs/plans/proposal-plan-ui-revamp.md
 */
export async function openDockTab(page: Page, name: string): Promise<Locator> {
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (name === 'Presets') await openInspectorGroup(inspector, 'Presets')
  return inspector
}

/** Opens the closed inspector accordion `title` ("Tool setup") in `scope`; returns its region. */
export async function openInspectorGroup(scope: Locator, title: string): Promise<Locator> {
  const region = scope.getByRole('region', { name: title, exact: true })
  // the group may be re-rendering (a library change just landed): wait for it, or the count
  // below reads 0 and the accordion stays closed
  await expect(region).toBeVisible()
  const toggle = region.locator(':scope > div > :is(h3, h4) > button[aria-expanded]')
  if ((await toggle.count()) > 0 && (await toggle.getAttribute('aria-expanded')) === 'false')
    await toggle.click()
  return region
}

/**
 * The sheet of an interrupted run: the emergency-stop advice while the connection is lost (alpha
 * UXR5), "Run interrupted" once it is back.
 */
export const INTERRUPTED = /^(May still be moving: use the emergency stop|Run interrupted)$/

/**
 * Hardening DF694: the "Piece" of a pre-flight or setup-change prompt: the one the last run cut is
 * chosen (DF1223). Only where the start counts on that run: the next setup, a resume.
 */
export async function samePiece(dialog: Locator): Promise<void> {
  const choice = dialog.getByRole('radio', { name: 'Same as the last run' })
  await expect(choice).toBeChecked({ timeout: 60_000 })
}

/** UXR3: a setup change's work zero is the last setup's: says the axes not set again still fit. */
export async function sameZero(change: Locator): Promise<void> {
  await change.getByRole('checkbox', { name: 'Already right for this setup' }).check()
}

/**
 * The rows of a reordered list stand still (they glide to their new places): a grip measured before
 * is no longer where the pointer presses (DF1224).
 */
export async function rowsAtRest(list: Locator): Promise<void> {
  await list.evaluate(async (el) => {
    type Running = { finished: Promise<unknown> }
    const list = el as unknown as { getAnimations(o: { subtree: boolean }): Running[] }
    // a glide starts a frame after the rows changed places, and frames are slow in CI
    const frame = (globalThis as unknown as { requestAnimationFrame(f: () => void): void })
      .requestAnimationFrame
    for (let i = 0; i < 2; i++) await new Promise<void>((done) => frame(done))
    // transitions only: a busy row's spinner never ends
    const glides = list
      .getAnimations({ subtree: true })
      .filter((a) => a.constructor.name === 'CSSTransition')
    await Promise.allSettled(glides.map((a) => a.finished))
  })
}

/**
 * A side panel stands still: after a mode switch its new content slides in, and what was measured
 * at the start of the slide is 1.5 rem beside where the pointer presses (DF1233).
 */
export async function sideAtRest(side: Locator): Promise<void> {
  await expect(side).not.toHaveAttribute('data-phase')
}

/** The whole text of a shown version: `version`, or with its commit (docs/conventions/versioning.md). */
export const builtVersion = (version: string, prefix = ''): RegExp =>
  new RegExp(`^${prefix}${version.replaceAll('.', '\\.')}(\\+[0-9a-z.]+)?$`)

export { expect } from '@playwright/test'
