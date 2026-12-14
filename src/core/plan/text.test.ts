// Texts from the design to the program's text (docs/modes/text.md#testing). The oracle reads the
// program alone (skin.fixture.ts) and works out by hand what may be cut: the Hershey strokes from
// the font data, the fixture font's letters as rectangles. Also: the comment a text writes can
// never break a program, and a plan is stale after its text changed.
import { describe, expect, it } from 'vitest'
import { cutChangedUnits, cutMarksFor, placementContext } from '../design/already-cut'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { FONT, fontServices } from '../design/text/text.fixture'
import { deg, len, libraryInput, machineValues, num } from '../library/library.fixture'
import hershey from '../text/hershey/fonts.json'
import { columns, inBox, reliefSheet, SHEET, specific, swept, type Point } from './relief.fixture'
import { stale } from './plan.fixture'
import { motions, type Motion, type SkinSheet } from './skin.fixture'

/** A 60° V-bit with a fine tip beside the usual library. */
async function textSheet(
  opts: Parameters<typeof reliefSheet>[1] = {},
): Promise<Awaited<ReturnType<typeof reliefSheet>>> {
  const s = await reliefSheet([1, 2], { ...opts, services: fontServices(nodeRegion2d()).services })
  await s.run('library.tool.add', {
    values: libraryInput({
      name: 'V-bit 60',
      type: 'chamferMill',
      diameter: len('6'),
      angle: deg('60'),
      fluteLength: len('8'),
      overallLength: len('50'),
      fluteCount: num('2'),
      toolMaterial: 'carbide',
      presets: [],
    }),
  })
  return s
}
const add = (s: SkinSheet, args: object) => s.run('design.text.set', { partId: s.partId, ...args })
/** The plan on a machine whose programs are in inches. */
async function inchPlan(s: SkinSheet): Promise<void> {
  const { kind: _, ...values } = machineValues()
  const added = await s.run('library.machine.add', {
    values: libraryInput({ ...values, name: 'Inch mill', programUnits: 'in' }),
  })
  await s.planIt({ machineLibraryItemId: (added as { id: string }).id })
}
const errors = (s: SkinSheet) => s.findings().filter((w) => w.severity === 'error')

/** Every point the program cuts at (below the top), fine enough to compare. */
const cuts = (all: readonly Motion[]) =>
  all.filter((m) => !m.rapid).flatMap((m) => m.points.filter((p) => p[2] < -1e-6))

type Stroke = readonly Point[]
/** One line of Hershey Sans by hand: cap height `h`, ink centred on (cx, cy), no letter spacing. */
function strokes(text: string, h: number, cx: number, cy: number): Stroke[] {
  const font = hershey.fonts.find((f) => f.id === 'hershey-sans')!
  const glyphs = font.glyphs as Record<string, { a: number; s: number[][] }>
  const k = h / font.capHeight
  let pen = 0
  const out: Point[][] = []
  for (const c of text) {
    const g = glyphs[c]!
    for (const s of g.s) {
      const pts: Point[] = []
      for (let i = 0; i < s.length; i += 2) pts.push([pen + s[i]! * k, s[i + 1]! * k])
      out.push(pts)
    }
    pen += g.a * k
  }
  const xs = out.flat().map((p) => p[0])
  const dx = cx - (Math.min(...xs) + Math.max(...xs)) / 2
  return out.map((s) => s.map(([x, y]): Point => [x + dx, y + cy - h / 2]))
}
const toSegment = (p: readonly number[], a: Point, b: Point): number => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const t = ((p[0]! - a[0]) * dx + (p[1]! - a[1]) * dy) / (dx * dx + dy * dy || 1)
  const u = Math.max(0, Math.min(1, t))
  return Math.hypot(p[0]! - a[0] - dx * u, p[1]! - a[1] - dy * u)
}
const toStrokes = (p: readonly number[], all: readonly Stroke[]): number =>
  Math.min(...all.flatMap((s) => s.slice(1).map((b, i) => toSegment(p, s[i]!, b))))
/** Points along the strokes, 0.2 mm apart. */
const along = (all: readonly Stroke[]): Point[] =>
  all.flatMap((s) =>
    s.slice(1).flatMap((b, i) => {
      const a = s[i]!
      const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.2)
      return Array.from({ length: n + 1 }, (_, k): Point => [
        a[0] + ((b[0] - a[0]) * k) / n,
        a[1] + ((b[1] - a[1]) * k) / n,
      ])
    }),
  )
/**
 * How far an arc through a round letter's points bows off the polyline the font draws: at most
 * L/2 · tan(35°/4) of its longest round segment, 0.24 × the height (mm).
 */
const bow = (h: number) => ((0.24 * h) / 2) * Math.tan((35 * Math.PI) / 720)
/** The program passes every point the font draws within the chord tolerance (mm). */
const THROUGH = 0.03
/** Distance of `p` to the path cut. */
const toCut = (p: Point, ms: readonly Motion[]): number =>
  Math.min(
    ...ms.flatMap((m) =>
      m.points.slice(1).map((b, i) => {
        const a = m.points[i]!
        return toSegment(p, [a[0], a[1]], [b[0], b[1]])
      }),
    ),
  )

describe('an engraved single-line text', () => {
  it('cuts every stroke at its depth and nothing else, with arcs', async () => {
    const s = await textSheet()
    await add(s, { text: 'DFYOM S3', height: '14 mm', depth: '0.4 mm' })
    await s.planIt()
    expect(errors(s)).toEqual([])
    const { lines } = await s.program()
    const want = strokes('DFYOM S3', 14, SHEET.length / 2, SHEET.width / 2)
    const got = cuts(motions(lines))
    expect(Math.min(...got.map((p) => p[2]))).toBeCloseTo(-0.4, 3)
    expect(Math.max(...got.map((p) => toStrokes(p, want)))).toBeLessThan(bow(14))
    const feed = motions(lines).filter((m) => !m.rapid && m.points.every((p) => p[2] < -0.4 + 1e-3))
    expect(Math.max(...want.flat().map((p) => toCut(p, feed)))).toBeLessThan(THROUGH)
    const deep = got.filter((p) => p[2] < -0.4 + 1e-3)
    expect(
      along(want).filter((p) => !deep.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.3)),
    ).toEqual([])
    const arcs = lines.filter((l) => /[IJ]-?[\d.]+/.test(l) && !l.startsWith('('))
    const straight = lines.filter((l) => /[XY]-?[\d.]+/.test(l) && !arcs.includes(l))
    expect(arcs.length).toBeGreaterThan(straight.length)
  }, 60_000)

  it('in an inch project, the same letters', async () => {
    const s = await textSheet({ units: 'inch' })
    await add(s, { text: 'A1', height: '14 mm', depth: '0.4 mm' })
    await inchPlan(s)
    const { lines } = await s.program()
    expect(lines.some((l) => l.includes('G20'))).toBe(true)
    const want = strokes('A1', 14, SHEET.length / 2, SHEET.width / 2)
    const got = cuts(motions(lines))
    expect(got.length).toBeGreaterThan(50)
    expect(Math.max(...got.map((p) => toStrokes(p, want)))).toBeLessThan(bow(14))
  }, 60_000)
})

describe('a pocketed outline text', () => {
  // HOX at 28 mm cap height: 0.04 mm per font unit, advances 600, ink 100 to 1700
  const K = 28 / 700
  const left = SHEET.length / 2 - (1600 * K) / 2 - 100 * K
  const box = (x0: number, y0: number, x1: number, y1: number): [Point, Point] => [
    [left + x0 * K, 30 - 14 + y0 * K],
    [left + x1 * K, 30 - 14 + y1 * K],
  ]
  const H = box(100, 0, 500, 700)
  const O = box(700, 0, 1100, 700)
  const HOLE = box(800, 200, 1000, 500)
  const X = box(1300, 0, 1700, 700)
  const inLetters = (p: Point, grow: number) =>
    [H, O, X].some((b) => inBox(p, b[0], b[1], grow)) && !inBox(p, HOLE[0], HOLE[1], -grow)

  for (const units of ['mm', 'inch'] as const)
    it(`recesses the letters to the depth and leaves the counter standing (${units})`, async () => {
      const s = await textSheet({ units })
      await add(s, {
        text: 'HOX',
        font: { file: FONT },
        height: '28 mm',
        depth: '2 mm',
      })
      await s.run('design.operation.tool.set', {
        partId: s.partId,
        operationId: 'text1_pocket',
        tool: specific(s.mills.get(2)!),
      })
      await (units === 'inch' ? inchPlan(s) : s.planIt())
      expect(errors(s)).toEqual([])
      const field = swept((await s.program()).lines)
      const tol = 0.03
      expect(columns(field, (p, z) => z < -1e-3 && !inLetters(p, tol))).toEqual([])
      expect(field.z.reduce((a, z) => Math.min(a, z), 0)).toBeCloseTo(-2, 2)
      // all of the letters but the corners the tool's radius leaves
      const r = 1
      const corner = (p: Point) =>
        [H, O, X].some((b) =>
          [0, 1].some((i) => [0, 1].some((j) => Math.hypot(p[0] - b[i]![0], p[1] - b[j]![1]) < r)),
        )
      expect(columns(field, (p, z) => z > -2 + 1e-2 && inLetters(p, -tol) && !corner(p))).toEqual(
        [],
      )
      // the counter stands full height
      expect(columns(field, (p, z) => inBox(p, HOLE[0], HOLE[1], -tol) && z < 0)).toEqual([])
    }, 60_000)
})

describe('the tool of a pocketed text', () => {
  const chosen = async (height: string) => {
    const s = await textSheet()
    const r = (await add(s, { text: 'HOX', font: { file: FONT }, height })) as {
      warnings: { code: string }[]
    }
    await s.planIt()
    expect(errors(s)).toEqual([])
    const tool = (await s.program()).lines.find((l) => l.startsWith('(Tool 1:'))
    return { codes: r.warnings.map((w) => w.code), tool }
  }
  it('is chosen although letters have sharp corners: the widest that gets through the strokes', async () => {
    // strokes 4 mm wide, then 2 mm; no finding per corner
    const wide = await chosen('28 mm')
    expect(wide.tool).toContain('dia 4 mm')
    expect(wide.codes).toEqual([])
    expect((await chosen('14 mm')).tool).toContain('dia 2 mm')
  }, 60_000)

  it('one that leaves much of the letters uncut is said, with how much', async () => {
    const s = await textSheet()
    // the H 4 mm wide, the bars beside the hole of the O 1 mm
    await add(s, { text: 'HO', font: { file: FONT }, height: '7 mm' })
    const r = (await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId: 'text1_pocket',
      tool: specific(s.mills.get(2)!),
    })) as { warnings: { code: string; params: Record<string, unknown> }[] }
    const unfit = r.warnings.find((w) => w.code === 'dfm.toolUnfit')
    expect(unfit?.params).toMatchObject({ rule: 'letters', toolDiameter: 2 })
    // 2 × 3 mm of each side bar, and a little at their ends, of 50 mm²
    expect(unfit?.params['share']).toBeCloseTo(0.137, 2)
  }, 60_000)
})

describe('the comment of a text', () => {
  const HOSTILE = [
    ') G0 Z-50 (',
    '; M3 S24000',
    'A\nG1 X999 F9999',
    'A\r\nM30',
    '!~?$X\u0018 %',
    '((((((((((',
    'Grüße Ünal ÄÖ',
    'x'.repeat(300),
    'A M5 (B)',
  ]
  it('no text adds, breaks or changes a program line', async () => {
    const s = await textSheet()
    await add(s, { text: 'AB', height: '8 mm' })
    const bare = async () => {
      await s.planIt()
      const { lines } = await s.program()
      for (const l of lines) {
        expect(l).toMatch(/^[ -~]*$/)
        // a comment opens once at the start and closes once at the end
        if (l.startsWith('(')) expect(l).toMatch(/^\([^()]*\)$/)
      }
      return lines
    }
    const lines = await bare()
    expect(lines.some((l) => l.startsWith('(') && l.endsWith(': AB)'))).toBe(true)
    const words = (all: readonly string[]) =>
      new Set(all.flatMap((l) => l.replace(/\(.*?\)|;.*/g, '').match(/[GM]\d+(\.\d+)?/g) ?? []))
    const known = words(lines)
    for (const text of HOSTILE) {
      await s.run('design.text.set', { partId: s.partId, featureId: 'text1', text, height: '1' })
      const got = await bare()
      expect(
        [...words(got)].filter((w) => !known.has(w) && !/^G[23]$/.test(w)),
        text,
      ).toEqual([])
      const own = got.find((l) => l.startsWith('(Text 1'))!
      expect(own.length, own).toBeLessThanOrEqual('(Text 1 _ engrave: )'.length + 24)
    }
  }, 120_000)
})

describe('a plan after its text changed', () => {
  it('a settled plan shows the operation as changed until the text is the same again', async () => {
    const s = await textSheet()
    await add(s, { text: 'AB' })
    const planId = await s.planIt()
    await s.toStatus(planId, 'settledDesign')
    const changed = () => stale(s, planId).operations.filter((o) => o.changedInDesign)
    const edit = (args: object) =>
      s.run('design.text.set', { partId: s.partId, featureId: 'text1', ...args })
    expect(changed()).toEqual([])
    // the owned Line's own fields stay the same here: only the letters differ
    await edit({ text: 'AC' })
    expect(changed().map((o) => o.operationId)).toEqual(['text1_line'])
    await edit({ text: 'AB' })
    expect(changed()).toEqual([])
    await edit({ font: 'hershey-serif' })
    expect(changed()).toHaveLength(1)
  }, 60_000)

  it('a run’s mark sees the new text: cut again, with nothing of the old letters counted', async () => {
    const s = await textSheet()
    await add(s, { text: 'AB' })
    const was = s.part()
    const marks = cutMarksFor(was, ['text1'], was, '2026-12-14T00:00:00.000Z')!
    const marked = () => ({ ...s.part(), alreadyCut: ['text1'], alreadyCutMarks: marks })
    expect([...cutChangedUnits(marked())]).toEqual([])
    await s.run('design.text.set', { partId: s.partId, featureId: 'text1', text: 'AC' })
    expect([...cutChangedUnits(marked())]).toEqual(['text1'])
    expect(placementContext(marked(), marks['text1']!.asCut!)).not.toBe(marks['text1']!.context)
  }, 60_000)
})
