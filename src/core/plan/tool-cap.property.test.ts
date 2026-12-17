// @module-tag heavy
// Spec: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860: no posted feed ever
// exceeds a tool's max feed, and no plunge its max plunge rate, with feed by engagement (DF165)
// on (a preset's feed, not entered or locked). Random caps, presets and pockets from a fixed
// seed; each case generates and exports a real plan (about 1–2 s).
import { describe, expect, it } from 'vitest'
import { Ok, type AsyncAppResult } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { designSetup } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { feed, len, libraryInput, machineValues, num, rpm } from '../library/library.fixture'
import type { ExportFiles } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'

const region2d = nodeRegion2d()
const ui = uiSource()

/** mulberry32: a small seeded PRNG, so a failure repeats. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = (r: () => number, lo: number, hi: number) => lo + (hi - lo) * r()
const whole = (v: number) => String(Math.round(v))

interface Case {
  readonly maxFeed?: number
  readonly maxPlunge?: number
  readonly presetFeed: number
  readonly presetPlunge: number
  readonly stepover: number
  readonly pocket: { length: string; width: string; depth: string; cornerRadius: string }
}

/** Generates and exports one plan: a 6 mm flat with `c`'s caps and preset, one pocket. */
async function posted(c: Case): Promise<string> {
  const written: string[] = []
  const files: ExportFiles = {
    write(target, text) {
      written.push(text)
      return Promise.resolve(Ok({ filePath: target })) as AsyncAppResult<{ filePath: string }>
    },
  }
  const s = await designSetup({
    services: {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
      exportFiles: files,
    },
    stock: {
      name: 'Pine',
      shape: 'block',
      length: '100',
      width: '80',
      thickness: '20',
      material: { name: 'Pine', class: 'softwood' },
    },
  })
  await s.run('library.tool.add', {
    values: libraryInput({
      name: 'Flat 6 XL',
      type: 'flatEndMill',
      diameter: len('6'),
      fluteLength: len('25'),
      overallLength: len('60'),
      fluteCount: num('2'),
      toolMaterial: 'carbide',
      ...(c.maxFeed === undefined ? {} : { maxFeedRate: feed(whole(c.maxFeed)) }),
      ...(c.maxPlunge === undefined ? {} : { maxPlungeRate: feed(whole(c.maxPlunge)) }),
      presets: [
        {
          name: 'Pine',
          materialClass: 'softwood',
          spindleSpeed: rpm('18000'),
          feedRate: feed(whole(c.presetFeed)),
          plungeRate: feed(whole(c.presetPlunge)),
          stepdown: len('2'),
          stepover: len(c.stepover.toFixed(2)),
        },
      ],
    }),
  })
  const { kind: _, ...m } = machineValues()
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({
      ...m,
      name: '3020',
      travel: { x: len('300'), y: len('200'), z: len('80') },
      maxFeedRate: { x: feed('3000'), y: feed('3000'), z: feed('1000') },
    }),
  })) as { id: string }
  const { depth, ...size } = c.pocket
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['50', '40'], ...size },
    depth,
  })
  await s.run('project.apply', {})
  const { planId } = (await s.run('plan.create', {
    partId: s.partId,
    machineLibraryItemId: machine.id,
  })) as { planId: string }
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  expectOk(await s.d.dispatch('plan.export', { planId, target: '/out/p.nc' }, ui))
  expect(written).toHaveLength(1)
  return written[0]!
}

/** Each fed line's F and whether it moves straight down (Z only, lower). */
function fedLines(gcode: string): { f: number; plunge: boolean; line: string }[] {
  const out: { f: number; plunge: boolean; line: string }[] = []
  let f = NaN
  let motion = ''
  let z = NaN
  for (const raw of gcode.split('\n')) {
    const line = raw.replace(/\(.*?\)|;.*$/g, '').trim()
    if (line === '') continue
    const g = /\bG0?([0-3])\b/.exec(line)
    if (g !== null) motion = g[1]!
    const fw = /F(-?[\d.]+)/.exec(line)
    if (fw !== null) f = Number(fw[1])
    const zw = /Z(-?[\d.]+)/.exec(line)
    const moves = /[XYZ]-?[\d.]/.test(line)
    if (moves && motion !== '0' && motion !== '') {
      const nz = zw === null ? z : Number(zw[1])
      out.push({ f, plunge: !/[XY]-?[\d.]/.test(line) && nz < z, line })
    }
    if (zw !== null) z = Number(zw[1])
  }
  return out
}

describe('tool max feed: the posted program (DF860, property)', () => {
  it('feed by engagement raises an uncapped preset feed (the rule under test is on)', async () => {
    const c: Case = {
      presetFeed: 600,
      presetPlunge: 200,
      stepover: 2.4,
      pocket: { length: '60', width: '40', depth: '4', cornerRadius: '4' },
    }
    const free = fedLines(await posted(c))
    expect(Math.max(...free.map((l) => l.f))).toBeGreaterThan(600)
    const capped = fedLines(await posted({ ...c, maxFeed: 600, maxPlunge: 200 }))
    expect(Math.max(...capped.map((l) => l.f))).toBeLessThanOrEqual(600)
  })

  it('no F above the tool caps, for random caps, presets and pockets', async () => {
    const r = prng(860)
    for (let k = 0; k < 6; k++) {
      const maxFeed = pick(r, 300, 900)
      const maxPlunge = r() < 0.7 ? pick(r, 100, 400) : undefined
      const c: Case = {
        maxFeed,
        ...(maxPlunge === undefined ? {} : { maxPlunge }),
        // at the cap up to 2.5 × over it: feed by engagement raises a preset at the cap
        presetFeed: maxFeed * pick(r, 1, 2.5),
        presetPlunge: pick(r, 100, 900),
        stepover: pick(r, 1.2, 3.6),
        pocket: {
          length: whole(pick(r, 30, 70)),
          width: whole(pick(r, 20, 50)),
          depth: whole(pick(r, 2, 8)),
          cornerRadius: whole(pick(r, 3, 6)),
        },
      }
      const lines = fedLines(await posted(c))
      expect(lines.length, JSON.stringify(c)).toBeGreaterThan(0)
      const feedCap = Math.round(maxFeed)
      const plungeCap = Math.min(
        feedCap,
        maxPlunge === undefined ? Infinity : Math.round(maxPlunge),
      )
      for (const l of lines) {
        expect(l.f, `${JSON.stringify(c)}: ${l.line}`).toBeLessThanOrEqual(feedCap + 0.05)
        if (l.plunge)
          expect(l.f, `${JSON.stringify(c)}: ${l.line}`).toBeLessThanOrEqual(plungeCap + 0.05)
      }
    }
  }, 240_000)
})
