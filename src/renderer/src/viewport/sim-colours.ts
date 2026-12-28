// The simulated stock's colour modes (hardening DF227 SM7): Material (SM4b's looks), Deviation
// from the design (over-cut `--danger`, material left `--info`, `--vp-dev-neutral` within the
// threshold and in the edge band, the Material look outside the part) and Tool (the plan-wide
// tool that last cut a cell, `--vp-cut-tool-1…8` in turn). The 3D layer's shader does the same
// per vertex (`SimStockLayer.tsx`); these are its rules in TypeScript, for the tests and the
// legend. Pure: no three.js, no DOM. Doc: docs/modes/run-simulation.md#implementation-sm7
import {
  designColumns,
  designTexture,
  DESIGN_BAND,
  DESIGN_EMPTY,
  DESIGN_OUTSIDE,
  type PlannedOff,
} from '../../../core/design/reference-compare-sim'
import { COMPARE_THRESHOLD_MM } from '../../../core/design/reference-compare'
import type { SimTilesHeader } from '../../../core/run/sim/tiles'
import type { Palette, Rgb } from './colours'

export const SIM_COLOUR_MODES = ['material', 'deviation', 'tool'] as const
export type SimColourMode = (typeof SIM_COLOUR_MODES)[number]

/** The shader's `simMode` per colour mode (Deviation without a design draws Material). */
export const SIM_MODE_ID: Readonly<Record<SimColourMode, number>> = {
  material: 0,
  deviation: 1,
  tool: 2,
}

/** The deviation colours' threshold (deviation.md's default, mm). */
export const SIM_DEVIATION_THRESHOLD = COMPARE_THRESHOLD_MM
/** At this |deviation| (mm) and beyond, the over-cut and under-cut colours are full. */
export const SIM_DEVIATION_FULL = 1
/** Just past the threshold, the colour is this share of the way from neutral to full. */
const DEVIATION_START = 0.45

/** The tool colours in turn (the plan-wide index 1 is the first). */
export const SIM_TOOL_COLOURS = 8

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]

/**
 * A compared cell's colour by its deviation (simulated − designed, mm; positive = material
 * left): neutral within `threshold`, else from part-way to the full over-cut (`--danger`) or
 * under-cut (`--info`) colour at `SIM_DEVIATION_FULL`.
 */
export function deviationColour(
  dev: number,
  threshold: number,
  palette: Pick<Palette, 'devNeutral' | 'danger' | 'info'>,
): Rgb {
  const a = Math.abs(dev)
  if (a < threshold) return palette.devNeutral
  const full = dev < 0 ? palette.danger : palette.info
  const t = Math.min(
    1,
    Math.max(0, (a - threshold) / Math.max(1e-6, SIM_DEVIATION_FULL - threshold)),
  )
  return t >= 1 ? full : mix(mix(palette.devNeutral, full, DEVIATION_START), full, t)
}

/** What a design texture value says about its cell. */
export function designCell(v: number): 'outside' | 'band' | 'empty' | 'compared' {
  return v <= (DESIGN_BAND + DESIGN_OUTSIDE) / 2
    ? 'band'
    : v <= DESIGN_OUTSIDE / 2
      ? 'outside'
      : v <= DESIGN_EMPTY / 2
        ? 'empty'
        : 'compared'
}

/**
 * DF1608: the deviation drawn in a column off the part with `standing` mm of material in it:
 * nothing for a tab of the height planned (`v`: the design texture), else all that stands.
 */
export const emptyDeviation = (v: number, standing: number, threshold: number): number =>
  standing <= DESIGN_EMPTY - v + threshold ? 0 : standing

/** The tool colours in turn, from the palette. */
export function toolColours(palette: Palette): Rgb[] {
  return [
    palette.cutTool1,
    palette.cutTool2,
    palette.cutTool3,
    palette.cutTool4,
    palette.cutTool5,
    palette.cutTool6,
    palette.cutTool7,
    palette.cutTool8,
  ]
}

/** The colour of the plan-wide tool `index` (1-based; 0 = raw: the Material look, undefined). */
export function toolColour(index: number, palette: Palette): Rgb | undefined {
  return index <= 0 ? undefined : toolColours(palette)[(index - 1) % SIM_TOOL_COLOURS]
}

/** The CSS token of the plan-wide tool `index`'s colour (the legend's swatch). */
export const toolToken = (index: number): string =>
  `--vp-cut-tool-${((index - 1) % SIM_TOOL_COLOURS) + 1}`

/**
 * The design texture (RG per cell: the design's top and under, or a sentinel: `designTexture`) for
 * the simulated stock's grid, from the plan's part mesh (part frame); `planned`: its tabs and
 * alignment aids.
 */
export function simDesignTexture(
  mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> },
  header: Pick<SimTilesHeader, 'stock' | 'cell' | 'nu' | 'nv'>,
  planned?: PlannedOff,
): Float32Array | undefined {
  const d = designColumns(mesh.positions, mesh.indices, header.stock, header.cell)
  if (d.nu !== header.nu || d.nv !== header.nv) return undefined
  return designTexture(d, SIM_DEVIATION_THRESHOLD, planned)
}
