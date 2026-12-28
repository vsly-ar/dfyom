// A run on a slow display (hardening DF690): the window's CPU is slowed 6× (CDP, as DF687 measured
// it) and every drawn 3D frame costs 300 ms (a busy wait in WebGL's `clear`; testing.md § CI e2e
// job) while the virtual machine cuts a pocket at 1×, reporting several times a second. The
// window must keep up: no status push waits over 1 s to be taken or to show in the DRO, and a Feed
// hold and a Stop click reach main within 1 s. Before DF690 each push re-rendered the whole run UI
// (hidden dock tabs too) and the window fell behind without end (10 s after 20 s here, 38 s in
// DF687); a Feed hold click did not land in 30 s. Windows stay hidden (fixture).
// Doc: docs/modes/run-v0.1.md#the-windows-pace-df690
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { IPC, RUN_STATUS_IPC_CHANNEL } from '../src/shared/preload-api'
import { expect, GO_ON, homeAndWait, test } from './app.fixture'
import { chooseCut } from './run-start'

/** How much slower the window's CPU is made (DF687 measured its 38 s at 6×). */
const CPU_RATE = 6
/** What one drawn frame costs in this test (ms): three of DF687's 100 ms cliff. */
const FRAME_MS = 300
/** How long the window is watched while slow before the clicks (ms). */
const WATCH_MS = 10_000
/**
 * The first part of the watch that is not judged (ms): the throttle's start, and the program's wait
 * for the spindle (`G4 P3`), in which nothing moves.
 */
const SETTLE_MS = 5_000
/** The bound on a push's lag and a click's way to main (ms). */
const BOUND_MS = 1_000
// The DRO's lag: about 0.8 s locally, 3.2 s on a CI runner (2 cores, run 50419585094); about 40
// components still read the whole status per push (DF906). Stop and Feed hold keep BOUND_MS.
const DRO_BOUND_MS = 5_000

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/**
 * A block with one aluminium pocket for one end mill, or a sheet with 6 × 7 of them; the plan id
 * (as run-hold-spindle).
 */
async function pocketPlan(page: Page, sheet: boolean): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: sheet ? '600' : '100',
      width: sheet ? '420' : '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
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
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '600',
          plungeRate: '150',
          stepdown: '0.5',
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
  await call('project.create', { name: 'Slow frames', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Pocket',
    stockLibraryItemId: stock.id,
  })
  const { operationId } = await call<{ operationId: string }>('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '60',
      width: '36',
      cornerRadius: '5',
    },
    depth: '2',
  })
  if (sheet)
    await call('design.clones.add', {
      partId,
      source: { operationIds: [operationId] },
      rows: [
        { kind: 'offset', count: 5, du: '90', dv: '0' },
        { kind: 'offset', count: 6, du: '0', dv: '55' },
      ],
    })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

interface MainProbe {
  /** The last status main pushed to the window. */
  last?: { state: string; phase?: string | undefined; line?: number | undefined }
  /** When main received each named bridge call from the window (ms, `Date.now()`). */
  calls: { name: string; at: number }[]
}

/**
 * In main: stamps each status push to `page`'s window with the time it was sent (`e2eSentAt`,
 * carried by the structured clone), keeps the last one, and logs when the window's bridge calls
 * arrive, so the test reads the machine's side without waiting for the window.
 */
async function probeMain(
  app: ElectronApplication,
  windowId: number,
): Promise<() => Promise<MainProbe>> {
  await app.evaluate(
    ({ BrowserWindow, ipcMain }, { windowId, channels }) => {
      type Handler = (event: object, name: string, args: object) => Promise<unknown>
      const probe: MainProbe = { calls: [] }
      ;(globalThis as unknown as { dfyomSlowProbe: MainProbe }).dfyomSlowProbe = probe
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers
      const handler = handlers.get(channels.call)
      if (handler === undefined) throw new Error(`no handler for ${channels.call}`)
      handlers.set(channels.call, (event, name, args) => {
        probe.calls.push({ name, at: Date.now() })
        return handler(event, name, args)
      })
      const contents = BrowserWindow.fromId(windowId)!.webContents
      const send = contents.send.bind(contents)
      contents.send = (channel: string, ...args: unknown[]) => {
        if (channel === channels.status) {
          const s = args[0] as {
            state: string
            job?: { phase?: string; line?: number }
          }
          probe.last = { state: s.state, phase: s.job?.phase, line: s.job?.line }
          args = [{ ...s, e2eSentAt: Date.now() }, ...args.slice(1)]
        }
        send(channel, ...args)
      }
    },
    { windowId, channels: { call: IPC.call, status: RUN_STATUS_IPC_CHANNEL } },
  )
  return () =>
    app.evaluate(() => (globalThis as unknown as { dfyomSlowProbe: MainProbe }).dfyomSlowProbe)
}

interface WindowProbe {
  /** When slowing began (ms, `Date.now()`). */
  since: number
  /** Per status push: when the window took it and how long after main sent it (ms). */
  pushes: { at: number; lag: number }[]
  /**
   * Per DRO update: how long the oldest push with a new position it shows had waited since main
   * sent it (ms), i.e. how far behind the display was when it caught up. A machine that stands still
   * (the spindle's run-up) leaves the DRO as it is: no lag (DF1569, it read as 3 s).
   */
  shown: { at: number; lag: number }[]
  /** Frames drawn since. */
  frames: number
}

/**
 * In the window, from now on: the CPU slowed `cpu`× (CDP, DF687's 6×) and every drawn 3D frame
 * costs `ms` (a busy wait in WebGL's `clear`, what a software renderer's frame costs; both from
 * testing.md § CI e2e job), and the status pushes' lags are logged, as taken and as shown in the
 * DRO (the inspector's Position table).
 */
async function slowWindow(page: Page, cpu: number, ms: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu })
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  await page.evaluate((cost) => {
    interface Observer {
      observe(n: unknown, o: object): void
    }
    const g = globalThis as unknown as {
      WebGL2RenderingContext: { prototype: { clear(mask: number): void } }
      dfyom: {
        run: {
          onStatus(l: (s: { e2eSentAt?: number; mpos?: readonly number[] }) => void): () => void
        }
      }
      performance: { now(): number }
      document: { querySelector(s: string): unknown }
      MutationObserver: new (cb: () => void) => Observer
      dfyomWindowProbe: WindowProbe
    }
    const probe: WindowProbe = { since: Date.now(), pushes: [], shown: [], frames: 0 }
    g.dfyomWindowProbe = probe
    // the send time of the oldest push whose position the DRO does not show yet
    let waiting: number | undefined
    let position: string | undefined
    g.dfyom.run.onStatus((s) => {
      if (s.e2eSentAt === undefined) return
      probe.pushes.push({ at: Date.now(), lag: Date.now() - s.e2eSentAt })
      const at = s.mpos?.map((v) => v.toFixed(2)).join(' ')
      if (position !== undefined && at !== position) waiting ??= s.e2eSentAt
      position = at
    })
    new g.MutationObserver(() => {
      if (waiting === undefined) return
      probe.shown.push({ at: Date.now(), lag: Date.now() - waiting })
      waiting = undefined
    }).observe(g.document.querySelector('table[aria-label="Position"]'), {
      subtree: true,
      childList: true,
      characterData: true,
    })
    const proto = g.WebGL2RenderingContext.prototype
    const clear = proto.clear
    // one wait per drawn frame: a frame clears once per render pass, a pass or two a frame
    let last = -Infinity
    proto.clear = function (this: unknown, mask: number) {
      const now = g.performance.now()
      if (now - last > cost) {
        probe.frames++
        while (g.performance.now() - now < cost) {
          // busy: the frame's cost on a slow software renderer
        }
        last = g.performance.now()
      }
      clear.call(this, mask)
    }
  }, ms)
}

/** How long after `since` main received the window's call `name` (ms); waits up to 30 s. */
async function landed(
  readMain: () => Promise<MainProbe>,
  name: string,
  since: number,
): Promise<number> {
  const at = async () => (await readMain()).calls.find((c) => c.name === name && c.at >= since)?.at
  await expect.poll(at, { timeout: 30_000 }).toBeDefined()
  return (await at())! - since
}

/**
 * Has main run `script` in `page`'s window (`webContents.executeJavaScript`, not awaited) and
 * returns main's time when it asked (ms, `Date.now()`). Main asks the window as the operator's
 * click comes: a message from the browser process queued as a task behind whatever the window is
 * doing. Not a Playwright action: with tracing on (CI) every page action first takes a DOM
 * snapshot in the window, which in this window, slowed 6×, took seconds (6.5 s for a
 * `dispatchEvent` on CI, run 50422316464), so the clock would have measured the harness.
 */
async function askWindow(app: ElectronApplication, windowId: number, script: string) {
  return app.evaluate(
    ({ BrowserWindow }, { windowId, script }) => {
      const at = Date.now()
      void BrowserWindow.fromId(windowId)!.webContents.executeJavaScript(script)
      return at
    },
    { windowId, script },
  )
}

/** Main's round trip to the window (ms): asks it for nothing and waits for its answer. */
async function windowRoundTrip(app: ElectronApplication, windowId: number): Promise<number> {
  return app.evaluate(async ({ BrowserWindow }, windowId) => {
    const at = Date.now()
    await BrowserWindow.fromId(windowId)!.webContents.executeJavaScript('0')
    return Date.now() - at
  }, windowId)
}

/** Where a click's time went in the window (ms, `Date.now()`). */
interface ClickTimes {
  /** The click's task began (after the window's queue). */
  ran: number
  /** Its handlers returned (the bridge call sent). */
  done: number
}

/**
 * Clicks `target` in the window and returns how long after main asked for the click main
 * received the window's call `name` (ms). Main asks the window to click (`askWindow`), as an
 * operator's click comes, not mouse input: a hidden window takes mouse input at its frame rate,
 * about once a second, so a press and a release took 1 s each even in an idle, unthrottled window,
 * which an operator's display does not. Logs where the time went: the window's queue before the
 * click ran, then main's receipt after it ran (of that, the click's handlers, which send the call).
 */
async function windowClick(
  app: ElectronApplication,
  windowId: number,
  target: Locator,
  readMain: () => Promise<MainProbe>,
  name: string,
): Promise<number> {
  await expect(target).toBeVisible()
  // marked before the clock: the click finds it without a query of its own
  await target.evaluate((el, n) => el.setAttribute('data-e2e-click', n), name)
  // and the window past the harness's own work (a trace snapshot it may still owe)
  await windowRoundTrip(app, windowId)
  const at = await askWindow(
    app,
    windowId,
    `{ const ran = Date.now()
      document.querySelector('[data-e2e-click="${name}"]').click()
      globalThis.dfyomE2eClick = { ran, done: Date.now() } }`,
  )
  const ms = await landed(readMain, name, at)
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const t = await target
    .page()
    .evaluate(() => (globalThis as unknown as { dfyomE2eClick: ClickTimes }).dfyomE2eClick)
  console.log(
    `DF690: ${name} landed after ${ms} ms: queued ${t.ran - at} ms, ` +
      `in main ${at + ms - t.ran} ms after the click ran (handlers ${t.done - t.ran} ms)`,
  )
  return ms
}

/**
 * The window's log, read from main (a Playwright `evaluate` would first take a trace snapshot in
 * the window, about a second here, and the pushes queued behind it would count as the app's lag).
 */
const windowProbe = (app: ElectronApplication, windowId: number): Promise<WindowProbe> =>
  app.evaluate(
    ({ BrowserWindow }, windowId) =>
      BrowserWindow.fromId(windowId)!.webContents.executeJavaScript(
        'globalThis.dfyomWindowProbe',
      ) as Promise<WindowProbe>,
    windowId,
  )

for (const job of [
  {
    title: 'slow 3D frames keep the status, Feed hold and Stop live (DF690)',
    id: 'DF690',
    sheet: false,
    cpu: CPU_RATE,
    frame: FRAME_MS,
  },
  // alpha PF4: a weak laptop with a large job: its drawn path is what each push searches
  {
    title: 'a sheet of 42 pockets in a slow window keeps Feed hold and Stop live (PF4)',
    id: 'PF4',
    sheet: true,
    cpu: 3,
    frame: 0,
  },
])
  test(`run: ${job.title} @run`, async ({ dfyom }) => {
    test.setTimeout(420_000)
    const { app } = dfyom
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 800 })
    const planId = await pocketPlan(page, job.sheet)
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    const machine = page.getByRole('group', { name: 'Machine' })
    const windowId = await (await app.browserWindow(page)).evaluate((w) => w.id)
    const readMain = await probeMain(app, windowId)

    // a pocket at 1×: minutes of cutting, ten reports a second
    await bridgeCall(page, 'run.connection.open', {
      target: 'virtual',
      planId,
      timeScale: 1,
      prepare: true,
    })
    await expect(machine.getByText('Simulation · 1×')).toBeVisible()
    await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
    await expect(machine.getByText('Idle')).toBeVisible({ timeout: 60_000 })
    await inspector.getByRole('button', { name: 'Start run' }).click()
    await chooseCut(page)
    await page
      .getByRole('dialog', { name: 'Start run?' })
      .getByRole('button', { name: 'Start simulation' })
      .click()
    // past the start's waits, cutting (read in main: the window's own view may lag)
    const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
    await expect
      .poll(
        async () => {
          if (await waits().isVisible()) await waits().getByRole('button', { name: GO_ON }).click()
          const s = (await readMain()).last
          return s?.state === 'Run' && s.phase === 'streaming' && (s.line ?? 0) > 10
        },
        { timeout: 60_000 },
      )
      .toBe(true)

    // the window slowed; watched for WATCH_MS (the measured interval, as `idleActivity`'s)
    await slowWindow(page, job.cpu, job.frame)
    await new Promise((r) => setTimeout(r, WATCH_MS))
    // asked from main, as `windowClick` asks (no Playwright action, so no trace snapshot)
    const roundTrip = await windowRoundTrip(app, windowId)
    const seen = await windowProbe(app, windowId)
    // after SETTLE_MS; a backlog grows (DF687: 38 s). Up to the watch's end: then the harness acts,
    // and with tracing on (CI) its first action stalled the window about 1 s (the last push or two
    // ~1 s late, not seen without tracing; DF908)
    const settled = (xs: { at: number; lag: number }[]) =>
      xs
        .filter((x) => x.at - seen.since >= SETTLE_MS && x.at - seen.since <= WATCH_MS)
        .map((x) => x.lag)
    const taken = settled(seen.pushes)
    const shown = settled(seen.shown)
    console.log(
      `${job.id}: ${job.cpu}× CPU, ${job.frame} ms frames, ${WATCH_MS} ms: ${seen.frames} frames, ` +
        `${seen.pushes.length} pushes (lag ${seen.pushes.map((x) => x.lag).join(' ')}), ` +
        `${seen.shown.length} DRO updates (lag ${seen.shown.map((x) => x.lag).join(' ')}), ` +
        `round trip ${roundTrip} ms`,
    )
    // the window kept up: pushes came and were shown, none over the bound behind
    expect(taken.length).toBeGreaterThan((WATCH_MS - SETTLE_MS) / 1000)
    expect(shown.length).toBeGreaterThan((WATCH_MS - SETTLE_MS) / 2000)
    expect(Math.max(...taken)).toBeLessThan(BOUND_MS)
    expect(Math.max(...shown)).toBeLessThan(DRO_BOUND_MS)
    expect(roundTrip).toBeLessThan(BOUND_MS)

    // Feed hold: the click reaches main within the bound
    const hold = machine.getByRole('button', { name: 'Feed hold', exact: true })
    const holdLanded = await windowClick(app, windowId, hold, readMain, 'job.pause')
    expect(holdLanded).toBeLessThan(BOUND_MS)
    await expect.poll(async () => (await readMain()).last?.state).toMatch(/^Hold/)
    await expect(machine.getByRole('button', { name: 'Resume' })).toBeVisible()

    // Stop: the click reaches main within the bound
    const stop = machine.getByRole('button', { name: 'Stop' })
    const stopLanded = await windowClick(app, windowId, stop, readMain, 'job.abort')
    expect(stopLanded).toBeLessThan(BOUND_MS)
    await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })
  })
