// A plate with a slot and two holes, and the same plate as a model file: for the tests of a part
// whose model changed (DF1610 to DF1612).
import type { DesignSetup } from './design.fixture'
import { compareSetup, partStl, SOURCES } from './reference-compare.testing'

const BLOCK = { name: 'Ply', shape: 'block', length: '120', width: '80' }
const PLY = { name: 'Birch plywood', class: 'sheetGood' }
export const board = (thickness: string) => ({ ...BLOCK, thickness, material: PLY })

export interface Plate {
  /** Where the slot lies along the plate, mm. */
  readonly slot?: string
  readonly hole?: string
}

/** A plate of 100 × 60 cut out with tabs, a slot 5 deep and two holes. */
export async function plate(s: DesignSetup, { slot = '40', hole = '5' }: Plate = {}) {
  const partId = s.partId
  const at = (x: string, y: string) => [x, y]
  await s.run('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      length: '40',
      width: '12',
      cornerRadius: '4',
      center: at(slot, '40'),
    },
    depth: '5',
  })
  for (const y of ['25', '55'])
    await s.run('design.drilling.add', { partId, center: ['80', y], diameter: hole })
  await s.run('design.profile.add', {
    partId,
    side: 'outside',
    shape: {
      kind: 'rectangle',
      length: '100',
      width: '60',
      cornerRadius: '3',
      center: at('60', '40'),
    },
    tabs: { count: '4', width: '6', thickness: '2' },
  })
}

/** The plate as a model file: of a design of its own, cut free without tabs. */
export async function plateModel(
  name: string,
  of: Plate = {},
): Promise<{ path: string; min: number[] }> {
  const s = await compareSetup(board('12'))
  await plate(s, of)
  const ops = s.d.doc.parts[s.partId]!.operations
  await s.run('design.profile.update', {
    partId: s.partId,
    operationId: ops.find((o) => o.kind === 'profile')!.id,
    tabs: { count: '0' },
  })
  const { bytes } = await partStl(s)
  const path = `/models/${name}.stl`
  SOURCES[path] = bytes
  return { path, min: [0, 0, -12] }
}
