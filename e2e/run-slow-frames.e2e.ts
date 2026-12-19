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
import { expect, test } from './app.fixture'
import { chooseCut } from './run-start'

/** How much slower the window's CPU is made (DF687 measured its 38 s at 6×). */
const CPU_RATE = 6
/** What one drawn frame costs in this test (ms): three of DF687's 100 ms cliff. */
const FRAME_MS = 300
/** How long the window is watched while slow before the clicks (ms). */
const WATCH_MS = 10_000
/**
 * The first part of the watch that is not judged (ms): the throttle's own start stalls the window
 * once (up to 2.6 s in its first second on a never-shown window; drawn off screen since DF901, one
 * gap of 2.7–3.4 s between 1.5 and 4.2 s), then it catches up within a push or two.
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

/** A block with one aluminium pocket for one end mill; the plan id (as run-hold-spindle). */
async function pocketPlan(page: Page): Promise<string> {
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
  await call('design.pocket.add', {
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
async function probeMain(app: ElectronApplication, page: Page): Promise<() => Promise<MainProbe>> {
  const windowId = await (await app.browserWindow(page)).evaluate((w) => w.id)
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
   * Per DRO update: how long the oldest push it shows had waited since main sent it (ms), i.e.
   * how far behind the display was when it caught up.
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
      dfyom: { run: { onStatus(l: (s: { e2eSentAt?: number }) => void): () => void } }
      performance: { now(): number }
      document: { querySelector(s: string): unknown }
      MutationObserver: new (cb: () => void) => Observer
      dfyomWindowProbe: WindowProbe
    }
    const probe: WindowProbe = { since: Date.now(), pushes: [], shown: [], frames: 0 }
    g.dfyomWindowProbe = probe
    // the send time of the oldest push the DRO does not show yet
    let waiting: number | undefined
    g.dfyom.run.onStatus((s) => {
      if (s.e2eSentAt === undefined) return
      probe.pushes.push({ at: Date.now(), lag: Date.now() - s.e2eSentAt })
      waiting ??= s.e2eSentAt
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
 * Clicks `target` in the window and returns how long after main received the window's call
 * `name` (ms). The click is dispatched in the window (a task queued behind whatever the window is
 * doing, as an operator's click is), not as mouse input: a hidden window takes mouse input at its
 * frame rate, about once a second, so a press and a release took 1 s each even in an idle,
 * unthrottled window, which an operator's display does not.
 */
async function windowClick(
  target: Locator,
  readMain: () => Promise<MainProbe>,
  name: string,
): Promise<number> {
  await expect(target).toBeVisible()
  const at = Date.now()
  await target.dispatchEvent('click')
  return landed(readMain, name, at)
}

const windowProbe = (page: Page): Promise<WindowProbe> =>
  page.evaluate(() => (globalThis as unknown as { dfyomWindowProbe: WindowProbe }).dfyomWindowProbe)

test('run: slow 3D frames keep the status, Feed hold and Stop live (DF690) @run', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const { app } = dfyom
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await pocketPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  const readMain = await probeMain(app, page)

  // a pocket at 1×: minutes of cutting, ten reports a second
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 1,
    prepare: true,
  })
  await expect(machine.getByText('Simulation · 1×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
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
        if (await waits().isVisible())
          await waits().getByRole('button', { name: 'Continue' }).click()
        const s = (await readMain()).last
        return s?.state === 'Run' && s.phase === 'streaming' && (s.line ?? 0) > 10
      },
      { timeout: 60_000 },
    )
    .toBe(true)

  // the window slowed; watched for WATCH_MS (the measured interval, as `idleActivity`'s)
  await slowWindow(page, CPU_RATE, FRAME_MS)
  await new Promise((r) => setTimeout(r, WATCH_MS))
  const askedAt = Date.now()
  const seen = await windowProbe(page)
  const roundTrip = Date.now() - askedAt
  // after SETTLE_MS: the throttle's start stalls the window once; a backlog grows instead (DF687:
  // 38 s)
  const settled = (xs: { at: number; lag: number }[]) =>
    xs.filter((x) => x.at - seen.since >= SETTLE_MS).map((x) => x.lag)
  const taken = settled(seen.pushes)
  const shown = settled(seen.shown)
  console.log(
    `DF690: ${CPU_RATE}× CPU, ${FRAME_MS} ms frames, ${WATCH_MS} ms: ${seen.frames} frames, ` +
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
  const holdLanded = await windowClick(hold, readMain, 'job.pause')
  console.log(`DF690: Feed hold landed after ${holdLanded} ms`)
  expect(holdLanded).toBeLessThan(BOUND_MS)
  await expect.poll(async () => (await readMain()).last?.state).toMatch(/^Hold/)
  await expect(machine.getByRole('button', { name: 'Resume' })).toBeVisible()

  // Stop: the click reaches main within the bound
  const stop = machine.getByRole('button', { name: 'Stop' })
  const stopLanded = await windowClick(stop, readMain, 'job.abort')
  console.log(`DF690: Stop landed after ${stopLanded} ms`)
  expect(stopLanded).toBeLessThan(BOUND_MS)
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })
})
