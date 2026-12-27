// A held jog ends when the window that holds it hangs, crashes, reloads or closes (DF1514), on
// the virtual machine at 1×. The machine is watched from the Help window, which keeps living (and
// keeps the app open) while the project window goes. Windows stay hidden (fixture).
// Doc: docs/modes/run-machine.md#a-hold-is-leased-df1514
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, homeAndWait, test } from './app.fixture'

const ROUTER = {
  name: 'Router',
  controller: 'grbl',
  travel: { x: '800', y: '600', z: '100' },
  maxFeedRate: { x: '5000', y: '5000', z: '1000' },
  spindle: { control: 'manual', maxSpeed: '24000' },
  programUnits: 'mm',
  toolChanger: 'none',
  homingCorner: 'backRight',
  pullOff: '1',
  softLimits: true,
}

/** The pad's feed: 2000 mm/min, so 800 mm of travel last 24 s. */
const MM_PER_S = 2000 / 60

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

interface Seen {
  readonly state: string
  readonly mpos: readonly number[]
}

/** Why the machine host ended the holds so far, from the app's log: `released` at once, or `silent`. */
async function ends(dataDir: string): Promise<string[]> {
  const logs = join(dataDir, 'logs')
  const texts = await Promise.all(
    (await readdir(logs)).sort().map((f) => readFile(join(logs, f), 'utf8')),
  )
  return [
    ...texts.join('').matchAll(/"held jog (ended|cancelled: its window does not answer)"/g),
  ].map((m) => (m[1] === 'ended' ? 'released' : 'silent'))
}

/** The window's one thread busy for 10 s: it takes no timer, key or pointer event. */
const hang = (app: ElectronApplication, windowId: number): Promise<void> =>
  app.evaluate(({ BrowserWindow }, windowId) => {
    BrowserWindow.fromId(windowId)!
      .webContents.executeJavaScript('{ const t = Date.now(); while (Date.now() - t < 10000) {} }')
      .catch(() => {}) // the window goes meanwhile
  }, windowId)

/** The project window with a homed virtual machine, and the Help window that watches it. */
async function setUp(app: ElectronApplication) {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await call(page, 'library.machine.add', { values: ROUTER })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const opened = app.waitForEvent('window')
  await page.keyboard.press('F1')
  const help = await opened
  await help.waitForLoadState('domcontentloaded')
  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  // homed at full speed, then the jog at the machine's own pace
  await call(page, 'run.timeScale.set', { scale: 'max' })
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await call(page, 'run.timeScale.set', { scale: 1 })
  // main knows of the homing before the window shows it, and until then no key jogs
  await expect(page.getByRole('group', { name: 'Machine' }).getByText('Idle')).toBeVisible()
  await expect(navigator.getByRole('button', { name: 'Jog X−' })).toBeEnabled()
  const windowId = await (await app.browserWindow(page)).evaluate((w) => w.id)
  const seen = async (): Promise<Seen> => {
    const s = await call<{ state: string; mpos: number[] }>(help, 'run.status.get')
    return { state: s.state, mpos: s.mpos }
  }
  /** Presses X− and waits until the machine jogs from it. */
  const hold = async () => {
    await navigator.getByRole('button', { name: 'Jog X−' }).hover()
    await page.mouse.down()
    await expect.poll(async () => (await seen()).mpos[0], { intervals: [50] }).toBeLessThan(-15)
    expect((await seen()).state).toBe('Jog')
  }
  /** How far the machine went on from now until it stood (mm); it must stand well before the edge. */
  const wayToStop = async (from: number): Promise<number> => {
    await expect
      .poll(async () => (await seen()).state, { intervals: [50], timeout: 8_000 })
      .toBe('Idle')
    return from - (await seen()).mpos[0]!
  }
  return { page, help, navigator, windowId, seen, hold, wayToStop }
}

// a living window ends its hold itself as it reloads or closes; a hung one cannot. A killed process
// is gone at once; one that crashes only when the system has written its dump (2 s here), so there
// the lease comes first
for (const [way, hung] of [
  ['kill', false],
  ['crash', false],
  ['reload', false],
  ['reload', true],
  ['close', false],
  ['close', true],
] as const)
  test(`jog hold: ends when its ${hung ? 'hung ' : ''}window goes by a ${way} (DF1514) @run`, async ({
    dfyom,
  }) => {
    test.setTimeout(120_000)
    const { app, dataDir } = dfyom
    const { windowId, seen, hold, wayToStop } = await setUp(app)
    await hold()
    if (hung) await hang(app, windowId)
    const from = (await seen()).mpos[0]!
    await app.evaluate(
      ({ BrowserWindow }, { windowId, way, hung }) => {
        const win = BrowserWindow.fromId(windowId)!
        if (way === 'close' && hung) win.destroy()
        else if (way === 'kill')
          (
            globalThis as unknown as { process: { kill(pid: number, signal: string): void } }
          ).process.kill(win.webContents.getOSProcessId(), 'SIGKILL')
        else if (way === 'crash') win.webContents.forcefullyCrashRenderer()
        else if (way === 'reload') win.webContents.reload()
        else win.close()
      },
      { windowId, way, hung },
    )
    const mm = await wayToStop(from)
    console.log(`DF1514: ${hung ? 'hung ' : ''}${way}: ${mm.toFixed(1)} mm on`)
    // the way on includes the test's own delay on a slow computer; that the hold ended at once and
    // not with its lease (1.5 s) is what the host says
    expect(mm).toBeLessThan(MM_PER_S * 3)
    if (way !== 'crash') await expect.poll(() => ends(dataDir)).toEqual(['released'])
  })

test('jog hold: ends when its window hangs, and the next jog goes (DF1514) @run', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const { app } = dfyom
  const { page, navigator, windowId, seen, hold, wayToStop } = await setUp(app)
  await hold()
  const from = (await seen()).mpos[0]!
  await hang(app, windowId)
  const mm = await wayToStop(from)
  console.log(`DF1514: hang: ${mm.toFixed(1)} mm on`)
  expect(mm).toBeLessThan(MM_PER_S * 3)
  // the window lives again, the button still down: told once, nothing moves by itself
  await expect(navigator.getByText('Stopped: window not responding')).toBeVisible({
    timeout: 30_000,
  })
  const stood = (await seen()).mpos[0]!
  await page.mouse.up()
  expect((await seen()).mpos[0]).toBe(stood)
  await navigator.getByRole('button', { name: 'Jog X+' }).click()
  await expect.poll(async () => (await seen()).mpos[0]).toBeGreaterThan(stood)
  await expect(navigator.getByText('Stopped: window not responding')).toHaveCount(0)
})

// what holds the jog has to come through the window, main and the machine host. With
// DFYOM_JOG_SHOTS=<dir>: jog-key-limit.png
test('jog hold: by key it ends after 3 s until pressed again, by pointer it goes on (DF1513) @run', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const { page, navigator, seen, wayToStop } = await setUp(dfyom.app)
  const told = navigator.getByText('Stopped: key held for 3 s')
  const from = (await seen()).mpos[0]!
  await page.keyboard.down('a')
  await expect.poll(async () => (await seen()).state, { intervals: [50] }).toBe('Jog')
  const mm = await wayToStop(from)
  console.log(`DF1513: key: ${mm.toFixed(1)} mm`)
  expect(mm).toBeGreaterThan(MM_PER_S * 2)
  expect(mm).toBeLessThan(MM_PER_S * 3.5)
  await expect(told).toBeVisible()
  const shots = process.env['DFYOM_JOG_SHOTS']
  if (shots !== undefined) await page.screenshot({ path: `${shots}/jog-key-limit.png` })
  // the key repeats: nothing starts
  const stood = (await seen()).mpos[0]!
  for (let i = 0; i < 5; i++) await page.keyboard.down('a')
  await page.waitForTimeout(600)
  expect((await seen()).mpos[0]).toBe(stood)
  await page.keyboard.up('a')
  await page.keyboard.down('a')
  await expect.poll(async () => (await seen()).mpos[0], { intervals: [50] }).toBeLessThan(stood)
  await page.keyboard.up('a')
  await wayToStop(stood)
  // the pointer: still going well after 3 s
  await navigator.getByRole('button', { name: 'Jog X−' }).hover()
  await page.mouse.down()
  await expect.poll(async () => (await seen()).state, { intervals: [50] }).toBe('Jog')
  await page.waitForTimeout(4_500)
  expect((await seen()).state).toBe('Jog')
  await expect(told).toHaveCount(0)
  await page.mouse.up()
  await wayToStop(stood)
})
