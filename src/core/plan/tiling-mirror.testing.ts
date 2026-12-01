// Test-only: tiling's exit fixture (hardening DF184, X3), shaped like the developer's Mirror S04
// layer 1 but with its own geometry (none of the developer's files): an oval tray of 310 × 219 mm
// in a 400 × 288 × 18 mm walnut board, cut from both faces, planned on a 3020-like router of
// 300 × 200 mm travel with both setups turned 90° (the 400 mm along Y, one push per face).
// Not app code; headless.
// Docs: docs/modes/tiling.md#testing, docs/conventions/testing.md#fixtures
import type { DesignSetup } from '../design/design.fixture'

/** The board as the stock library takes it. */
export const MIRROR_STOCK = {
  name: 'Walnut board',
  shape: 'block',
  length: '400',
  width: '288',
  thickness: '18',
  material: { name: 'Walnut', class: 'hardwood' },
} as const

/** The router's travel (mm): X 300 fits the board's 288, Y 200 does not fit its 400. */
export const MIRROR_TRAVEL = { x: '300', y: '200', z: '80' } as const

/** The tray's outline: a stadium-like oval 310 × 219 mm in the middle of the board. */
const OUTLINE = {
  kind: 'rectangle',
  center: ['200', '144'],
  length: '310',
  width: '219',
  cornerRadius: '90',
} as const

/**
 * The tray: from the top a 12 mm cavity (270 × 179, R 70) and the through outline with 6 tabs
 * (Ø 6 slot); from the bottom a 3 mm recess (200 × 110, R 40) for a felt pad.
 */
export async function buildMirrorLayer(s: DesignSetup): Promise<void> {
  const partId = s.partId
  await s.run('design.pocket.add', {
    partId,
    shape: { ...OUTLINE, length: '270', width: '179', cornerRadius: '70' },
    depth: '12',
  })
  await s.run('design.pocket.add', {
    partId,
    on: 'stock.bottom',
    shape: { ...OUTLINE, length: '200', width: '110', cornerRadius: '40' },
    depth: '3',
  })
  await s.run('design.profile.add', {
    partId,
    shape: OUTLINE,
    slotWidth: '6',
    tabs: { count: '6', width: '8', thickness: '3' },
  })
}
