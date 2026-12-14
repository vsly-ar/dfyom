/**
 * The oracle of the corner relief tests: a small sheet planned through the commands, its program
 * exported, and the program's text alone swept through a height field (skin.fixture.ts). What may
 * be cut is worked out here by hand from the corner, the tool and the clearance; nothing is read
 * from the app's reliefs.
 * Spec: docs/modes/corner-reliefs.md#testing
 */
import { len } from '../library/library.fixture'
import { flat6 } from './plan.fixture'
import { Field, motions, skinSheet, type SkinSheet } from './skin.fixture'

export const SHEET = { length: 80, width: 60, thickness: 10 } as const
/** The sheet's columns (mm). */
export const CELL = 0.1
export type Point = readonly [number, number]

/** The sheet with flat end mills of the given Ø (mm) beside the usual library. */
export async function reliefSheet(
  diameters: readonly number[] = [],
  opts: Parameters<typeof skinSheet>[0] = {},
): Promise<SkinSheet & { mills: ReadonlyMap<number, string> }> {
  const { stock, ...rest } = opts
  const s = await skinSheet({
    ...rest,
    stock: {
      length: `${SHEET.length} mm`,
      width: `${SHEET.width} mm`,
      thickness: `${SHEET.thickness} mm`,
      ...stock,
    },
  })
  const mills = new Map<number, string>([[6, s.tools.flat6]])
  for (const d of diameters) {
    if (mills.has(d)) continue
    const values = { ...flat6(), name: `Flat ${d}`, diameter: len(String(d)) }
    const added = await s.run('library.tool.add', {
      values: {
        ...values,
        diameter: `${d} mm`,
        fluteLength: '20 mm',
        overallLength: '60 mm',
        shankDiameter: `${d} mm`,
        fluteCount: '2',
        presets: [],
      },
    })
    mills.set(d, (added as { id: string }).id)
  }
  // the same object: it keeps the plan's id as it is made
  return Object.assign(s, { mills })
}

export const specific = (id: string) => ({ kind: 'specific', toolLibraryItemId: id })

/** The program swept with the Ø of each tool change. */
export function swept(
  lines: readonly string[],
  upTo = Infinity,
  size: ConstructorParameters<typeof Field>[1] = SHEET,
): Field {
  const field = new Field(CELL, size)
  const inch = lines.some((l) => /^G90 .*G20/.test(l))
  let radius: number | undefined
  let at = 0
  for (const m of motions(lines)) {
    for (; at <= m.line; at++) {
      const t = /^\(DFYOM TOOL CHANGE \d+: .*?, ([\d.]+) (?:mm|in) /.exec(lines[at]!)
      if (t !== null) radius = (Number(t[1]) * (inch ? 25.4 : 1)) / 2
    }
    if (m.line >= upTo) break
    if (radius === undefined) throw new Error('no tool')
    field.cut(m, radius)
  }
  return field
}

/** The centres of the columns the test wants to know of. */
export function columns(field: Field, want: (p: Point, z: number) => boolean): Point[] {
  const out: Point[] = []
  for (let j = 0; j < field.ny; j++)
    for (let i = 0; i < field.nx; i++) {
      const p: Point = [(i + 0.5) * field.cell, (j + 0.5) * field.cell]
      if (want(p, field.z[j * field.nx + i]!)) out.push(p)
    }
  return out
}

export const inBox = (p: Point, min: Point, max: Point, grow = 0): boolean =>
  p[0] > min[0] - grow && p[0] < max[0] + grow && p[1] > min[1] - grow && p[1] < max[1] + grow

export const inCircle = (p: Point, c: Point, r: number): boolean =>
  Math.hypot(p[0] - c[0], p[1] - c[1]) < r

/** A dogbone's centre by hand: from the corner, `r` along the diagonal into the air. */
export const dogboneAt = (corner: Point, air: Point, r: number): Point => [
  corner[0] + (air[0] * r) / Math.SQRT2,
  corner[1] + (air[1] * r) / Math.SQRT2,
]
