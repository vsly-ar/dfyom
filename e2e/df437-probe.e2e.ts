// DF437-TEMP: a diagnostic of the renderer's load during a simulated run on Linux CI. Removed
// before the branch is merged.
import { mkdir, writeFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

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
  await call('project.create', { name: 'Probe', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Pocket',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['50', '30'], length: '60', width: '36', cornerRadius: '5' },
    depth: '2',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

interface ProfileNode {
  id: number
  callFrame: { functionName: string; url: string; lineNumber: number }
  hitCount?: number
}

const OUT = 'node_modules/.cache/df437-probe'

async function measure(page: Page, label: string, ms: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 1000 })
  await page.evaluate(() => {
    const g = globalThis as unknown as Record<string, unknown> & {
      requestAnimationFrame(f: (t: number) => void): number
      PerformanceObserver: new (cb: (l: { getEntries(): { duration: number }[] }) => void) => {
        observe(o: object): void
      }
    }
    const frames: number[] = []
    const long: number[] = []
    const gl = { clears: 0, draws: 0 }
    g['__probe'] = { frames, long, gl }
    const proto = (g as unknown as { WebGL2RenderingContext: { prototype: Record<string, unknown> } })
      .WebGL2RenderingContext.prototype
    if (proto['__df437'] === undefined) {
      proto['__df437'] = true
      for (const name of ['clear', 'drawElements', 'drawArrays', 'drawElementsInstanced']) {
        const orig = proto[name] as (...a: unknown[]) => unknown
        const ids = new WeakMap<object, number>()
        let nextId = 0
        proto[name] = function (this: Record<string, unknown>, ...a: unknown[]) {
          const c = (g['__probe'] as { gl: { clears: number; draws: number } }).gl
          if (name === 'clear') c.clears++
          else c.draws++
          const timing = g['__df437Timing'] as Map<string, number[]> | undefined
          if (timing === undefined) return orig.apply(this, a)
          const finish = () => (this['finish'] as () => void).call(this)
          const getParameter = this['getParameter'] as (p: number) => unknown
          finish()
          const t = performance.now()
          const r = orig.apply(this, a)
          finish()
          const dt = performance.now() - t
          const prog = getParameter.call(this, 0x8b8d) as object | null
          let id = prog === null ? -1 : ids.get(prog)
          if (prog !== null && id === undefined) ids.set(prog, (id = nextId++))
          const n = name === 'drawArrays' ? a[2] : name === 'clear' ? 0 : a[1]
          const w = (this['drawingBufferWidth'] as number) ?? 0
          const h = (this['drawingBufferHeight'] as number) ?? 0
          const key = `${name} prog${id} n${String(n)} ${w}x${h}`
          const e = timing.get(key) ?? [0, 0]
          e[0]! += 1
          e[1]! += dt
          timing.set(key, e)
          return r
        }
      }
    }
    let last = -1
    const tick = (t: number) => {
      if (last >= 0) frames.push(t - last)
      last = t
      g.requestAnimationFrame(tick)
    }
    g.requestAnimationFrame(tick)
    new g.PerformanceObserver((l) => {
      for (const e of l.getEntries()) long.push(e.duration)
    }).observe({ entryTypes: ['longtask'] })
  })
  await cdp.send('Profiler.start')
  const t0 = Date.now()
  let evals = 0
  let maxEval = 0
  while (Date.now() - t0 < ms) {
    const s = Date.now()
    await page.evaluate(() => 1)
    maxEval = Math.max(maxEval, Date.now() - s)
    evals++
    await page.waitForTimeout(200)
  }
  const { profile } = (await cdp.send('Profiler.stop')) as unknown as {
    profile: { nodes: ProfileNode[]; startTime: number; endTime: number }
  }
  const probe = await page.evaluate(
    () =>
      (
        globalThis as unknown as {
          __probe: { frames: number[]; long: number[]; gl: { clears: number; draws: number } }
        }
      ).__probe,
  )
  const self = new Map<string, number>()
  let total = 0
  for (const n of profile.nodes) {
    const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`
    self.set(k, (self.get(k) ?? 0) + (n.hitCount ?? 0))
    total += n.hitCount ?? 0
  }
  const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)
  const f = [...probe.frames].sort((a, b) => a - b)
  const summary = {
    label,
    ms,
    frames: probe.frames.length,
    glClears: probe.gl.clears,
    glDraws: probe.gl.draws,
    frameMedian: f[Math.floor(f.length / 2)],
    frameP90: f[Math.floor(f.length * 0.9)],
    frameMax: f[f.length - 1],
    longTasks: probe.long.length,
    longTaskMs: Math.round(probe.long.reduce((a, b) => a + b, 0)),
    longMax: Math.round(Math.max(0, ...probe.long)),
    evals,
    maxEval,
    samples: total,
    top: top.map(([k, v]) => `${((v / Math.max(1, total)) * 100).toFixed(1)}% ${k}`),
  }
  console.log(`DF437 ${JSON.stringify(summary, null, 1)}`)
  await mkdir(OUT, { recursive: true })
  await writeFile(`${OUT}/${label}.cpuprofile`, JSON.stringify(profile))
  await writeFile(`${OUT}/${label}.json`, JSON.stringify(summary, null, 1))
  await cdp.detach()
}

test('DF437 probe: renderer load during a simulated run @run', async ({ dfyom }) => {
  test.setTimeout(400_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const gpu = await dfyom.app.evaluate(async ({ app }) => ({
    status: app.getGPUFeatureStatus(),
    info: await app.getGPUInfo('basic'),
  }))
  console.log(`DF437 gpu ${JSON.stringify(gpu)}`)
  const gl = await page.evaluate(() => {
    const d = (globalThis as unknown as { document: { createElement(t: string): unknown } })
      .document
    const c = d.createElement('canvas') as {
      getContext(t: string): {
        getExtension(n: string): { UNMASKED_RENDERER_WEBGL: number } | null
        getParameter(p: number): unknown
      } | null
    }
    const ctx = c.getContext('webgl2')
    const ext = ctx?.getExtension('WEBGL_debug_renderer_info')
    return ctx && ext ? String(ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'none'
  })
  console.log(`DF437 webgl ${gl}`)
  const planId = await pocketPlan(page)
  await measure(page, '1-design-idle', 5000)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  await measure(page, '2-run-idle', 5000)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const machine = page.getByRole('group', { name: 'Machine' })
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 10,
    prepare: true,
  })
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await measure(page, '3-run-connected', 5000)
  await navigator.getByRole('button', { name: 'Home' }).click()
  await measure(page, '4-homing', 8000)
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 120_000 })
  await bridgeCall(page, 'run.machine.jog', { to: [-400, -400, -50], feed: 1000 })
  await measure(page, '5-jogging', 10_000)
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 120_000 })
  await measure(page, '6-idle-after-jog', 5000)
  // every draw timed with gl.finish() around it: where SwiftShader spends a frame
  await page.evaluate(() => {
    ;(globalThis as unknown as Record<string, unknown>)['__df437Timing'] = new Map()
  })
  await bridgeCall(page, 'run.machine.jog', { to: [-300, -300, -40], feed: 1000 })
  await measure(page, '7-jogging-timed', 10_000)
  const timing = await page.evaluate(() =>
    [...((globalThis as unknown as Record<string, unknown>)['__df437Timing'] as Map<string, number[]>)]
      .map(([k, v]) => ({ k, n: v[0]!, ms: Math.round(v[1]!) }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 40),
  )
  console.log(`DF437 timing ${JSON.stringify(timing, null, 1)}`)
})
