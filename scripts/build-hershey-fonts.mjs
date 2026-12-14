/**
 * Regenerates src/core/text/hershey/fonts.json from the Hershey SVG fonts in the `hersheytext`
 * dev dependency. Run: node scripts/build-hershey-fonts.mjs
 * From cnc-code (the user's own project, D103): `scripts/build-hershey-fonts.mjs`.
 * Source, licence and data format: docs/modes/text.md#fonts-and-licences.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const svgDir = join(dirname(require.resolve('hersheytext/package.json')), 'svg_fonts')
const out = join(import.meta.dirname, '../src/core/text/hershey/fonts.json')

/** id → [SVG file, display name]. Only Dr. Hershey's own designs (the EMS* fonts are newer). */
const FONTS = [
  ['hershey-sans', 'HersheySans1.svg', 'Hershey Sans (single line)'],
  ['hershey-sans-bold', 'HersheySansMed.svg', 'Hershey Sans Bold (double line)'],
  ['hershey-serif', 'HersheySerifMed.svg', 'Hershey Serif (double line)'],
  ['hershey-script', 'HersheyScript1.svg', 'Hershey Script (single line)'],
]

const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
const r1 = (n) => Math.round(n * 10) / 10

/** Cubic Bézier → points (start excluded), fine enough at engraving sizes. */
function cubic(x0, y0, x1, y1, x2, y2, x3, y3) {
  const pts = []
  for (let k = 1; k <= 12; k++) {
    const t = k / 12,
      u = 1 - t
    pts.push(
      r1(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3),
      r1(u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3),
    )
  }
  return pts
}

/** SVG path data (M, L, C, Z: what these fonts use) → strokes of flat [x, y, x, y, …]. */
function strokes(d) {
  const res = []
  const tok = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? []
  let cur = null
  for (let i = 0; i < tok.length;) {
    const c = tok[i++]
    if (c === 'M') res.push((cur = []))
    else if (c === 'Z' || c === 'z') {
      cur.push(cur[0], cur[1])
      continue
    } else if (c === 'C') {
      // Repeated C: more coordinate sextets after the command.
      do {
        const [x1, y1, x2, y2, x3, y3] = tok.slice(i, (i += 6)).map(Number)
        cur.push(...cubic(cur.at(-2), cur.at(-1), x1, y1, x2, y2, x3, y3))
      } while (i < tok.length && !/[A-Za-z]/.test(tok[i]))
      continue
    } else if (c !== 'L') throw new Error(`unexpected path command ${c}`)
    cur.push(r1(+tok[i++]), r1(+tok[i++]))
    // Implicit repeated L (or L after M): more coordinate pairs after the command.
    while (i < tok.length && !/[A-Za-z]/.test(tok[i])) cur.push(r1(+tok[i++]), r1(+tok[i++]))
  }
  return res.filter((s) => s.length >= 4)
}

const fonts = FONTS.map(([id, file, name]) => {
  const svg = readFileSync(join(svgDir, file), 'utf8')
  const fontTag = svg.match(/<font\s[^>]*>/)[0]
  const defaultAdv = +attr(fontTag, 'horiz-adv-x')
  const glyphs = {}
  for (const tag of svg.match(/<glyph\s[^>]*>/g)) {
    const u = attr(tag, 'unicode')
    if (u === undefined) continue
    const ch = decode(u)
    if ([...ch].length !== 1) continue
    const d = attr(tag, 'd')
    glyphs[ch] = { a: +(attr(tag, 'horiz-adv-x') ?? defaultAdv), s: d ? strokes(d) : [] }
  }
  // Cap height measured from "H" (the font-face cap-height attribute is not the drawn one).
  const capHeight = Math.max(...glyphs.H.s.flatMap((s) => s.filter((_, i) => i % 2 === 1)))
  return { id, name, capHeight, glyphs }
})

const notice =
  'The Hershey Fonts were originally created by Dr. A. V. Hershey while working at the ' +
  'U. S. National Bureau of Standards. The format of the Font data in this distribution was ' +
  'originally created by James Hurt, Cognition, Inc., 900 Technology Park Drive, Billerica, ' +
  'MA 01821 (mit-eddie!ci-dandelion!hurt). SVG conversion by Windell H. Oskay, ' +
  'evilmadscientist.com, via the hersheytext package (MIT).'
writeFileSync(out, JSON.stringify({ notice, fonts }) + '\n')
console.log(`wrote ${out}`)
for (const f of fonts)
  console.log(f.id, 'capHeight', f.capHeight, 'glyphs', Object.keys(f.glyphs).length)
