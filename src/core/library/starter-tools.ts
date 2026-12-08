/**
 * Hardening DF310 (UX audit 2026-12-08 #7, first run): the starter tools Plan offers to add when
 * the tool library is empty, as `library.tool.add` command input (quantity strings in `units`):
 * the common hobby set a first plan needs: a 6 mm and a 3 mm two-flute flat end mill (¼″ and ⅛″),
 * a 6 mm (¼″) 118° drill and a 12 mm (½″) 90° V-bit. Carbide, no presets: auto mode's calculator
 * gives the feeds. Added only when the user asks; the library still starts empty (nothing seeded).
 * Doc: docs/architecture/library.md#starter-tools-df310
 */
import type { UnitSystem } from '../project/document'

export interface StarterTool {
  /** `library.tool.add`'s `values` (quantity strings in the unit system's bare unit). */
  readonly values: Readonly<Record<string, unknown>>
}

const flat = (name: string, d: string, lcf: string, oal: string) => ({
  name,
  type: 'flatEndMill',
  diameter: d,
  fluteLength: lcf,
  overallLength: oal,
  fluteCount: '2',
  toolMaterial: 'carbide',
  presets: [],
})

/** The starter set in the project's unit system. */
export function starterTools(units: UnitSystem): readonly StarterTool[] {
  const mm = units === 'mm'
  return [
    { values: mm ? flat('Flat 6', '6', '20', '50') : flat('Flat 1/4', '1/4', '3/4', '2') },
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
        presets: [],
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
