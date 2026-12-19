/**
 * Hardening DF310 (UX audit 2026-12-08 #7, first run): the starter tools Plan offers to add when
 * the tool library is empty, as `library.tool.add` command input (quantity strings in `units`):
 * the common hobby set a first plan needs: a 6 mm and a 3 mm two-flute flat end mill (¼″ and ⅛″),
 * a 6 mm (¼″) 118° drill and a 12 mm (½″) 90° V-bit. Carbide; auto mode's calculator gives the end
 * mills' and the V-bit's feeds. The calculator has no drill data (feeds-speeds.md § Gaps), so the
 * drill carries presets for the hobby router materials (hardening DF540, UX audit 3 H4a).
 * Added only when the user asks; the library still starts empty (nothing seeded).
 * Doc: docs/architecture/library.md#starter-tools-df310
 */
import type { UnitSystem } from '../project/document'

export interface StarterTool {
  /** `library.tool.add`'s `values` (quantity strings in the unit system's bare unit). */
  readonly values: Readonly<Record<string, unknown>>
}

const flat = (name: string, d: string, lcf: string, oal: string, maxStickout?: string) => ({
  name,
  type: 'flatEndMill',
  diameter: d,
  fluteLength: lcf,
  overallLength: oal,
  ...(maxStickout === undefined ? {} : { maxStickout }),
  fluteCount: '2',
  toolMaterial: 'carbide',
  presets: [],
})

/**
 * Hardening DF540: the starter drill's presets, conservative for a hobby router (6000 rpm, a
 * manual spindle's low dial; 4000 in plastic so the chip does not melt) at a feed per revolution of
 * 0.08–0.1 mm for a 6 mm carbide twist drill, the drilling feed also the plunge (F8: `vf = fn · n`).
 * No metal presets: a 6 mm drill in aluminium on a hobby router is the user's own preset.
 * Doc: docs/architecture/library.md#starter-tools-df310
 */
const DRILL_PRESETS: readonly (readonly [string, string, number, number])[] = [
  // [name, material class, rpm, feed mm/min]
  ['Softwood', 'softwood', 6000, 600],
  ['Hardwood', 'hardwood', 6000, 500],
  ['Plywood and MDF', 'sheetGood', 6000, 500],
  ['Plastic', 'plastic', 4000, 300],
]

const drillPresets = (mm: boolean) =>
  DRILL_PRESETS.map(([name, materialClass, rpm, feed]) => {
    // inch projects: in/min, rounded to 0.1 in/min
    const f = mm ? String(feed) : String(Math.round((feed / 25.4) * 10) / 10)
    return {
      name,
      materialClass,
      spindleSpeed: String(rpm),
      feedRate: f,
      plungeRate: f,
    }
  })

/** The starter set in the project's unit system. */
export function starterTools(units: UnitSystem): readonly StarterTool[] {
  const mm = units === 'mm'
  return [
    // DF542 (UX audit 3 H4c): a 25 mm (1″) flute cuts a 20 mm (¾″) board through with its
    // breakthrough; a 6 × 25 × 60 two-flute end mill is a common hobby size, and its 6 mm shank fits
    // an ER11 collet. Chucked 30 mm (1¼″) out: the collet nut clears the stock top by 5 mm at
    // the full flute depth (shortStickout), with 30 mm (3 × shank) still in the collet
    {
      values: mm
        ? flat('Flat 6', '6', '25', '60', '30')
        : flat('Flat 1/4', '1/4', '1', '2 1/2', '1 1/4'),
    },
    { values: mm ? flat('Flat 3', '3', '12', '38') : flat('Flat 1/8', '1/8', '1/2', '1 1/2') },
    {
      values: {
        name: mm ? 'Drill 6' : 'Drill 1/4',
        type: 'drill',
        diameter: mm ? '6' : '1/4',
        fluteLength: mm ? '30' : '1',
        overallLength: mm ? '66' : '2 1/2',
        fluteCount: '2',
        pointAngle: '118',
        toolMaterial: 'carbide',
        presets: drillPresets(mm),
      },
    },
    {
      values: {
        name: 'V-bit 90°',
        type: 'chamferMill',
        diameter: mm ? '12' : '1/2',
        angle: '90',
        // the cutting edge: the cone's slant, DC / 2 / sin 45°
        fluteLength: mm ? '8.5' : '23/64',
        overallLength: mm ? '45' : '1 3/4',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [],
      },
    },
  ]
}
