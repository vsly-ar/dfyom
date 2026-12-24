/**
 * Persisted shape of a tool item's values and its feeds-and-speeds presets.
 * Shape only; domain rules live in Tool / CuttingPreset. Doc: docs/architecture/library.md#tool
 */
import { z } from 'zod'
import { HolderDtoSchema } from './holder.dto'
import { commonValuesShape, MaterialClassSchema, quantityDto } from './item'

export const TOOL_TYPES = [
  'flatEndMill',
  'bullNoseEndMill',
  'ballEndMill',
  'drill',
  'chamferMill',
  // docs/modes/tapered-ball-nose.md#tool-model (hardening DF124): library tools only
  'taperedBallEndMill',
  // EB6 (proposal-edge-finishes.md § Toolpaths and tools): a fillet's one-pass tool; library
  // tools only (sizes vary by maker, EBQ9)
  'cornerRoundingMill',
  // docs/architecture/library.md#brush (DF1360): the brushed finish only, never a cutting tool
  'brush',
] as const
export type ToolType = (typeof TOOL_TYPES)[number]

/**
 * The types a generalized tool (the design tool field's `{ kind: "generalized" }`) can have: every
 * type but the tapered ball end mill, which has no standard series (tapered-ball-nose.md#tool-model).
 */
export const GENERALIZED_TOOL_TYPES = [
  'flatEndMill',
  'bullNoseEndMill',
  'ballEndMill',
  'drill',
  'chamferMill',
] as const satisfies readonly ToolType[]
export type GeneralizedToolType = (typeof GENERALIZED_TOOL_TYPES)[number]

/** End mills (flat, bull nose, ball): not a drill, a chamfer mill or a tapered ball end mill. */
export const isEndMillType = (t: ToolType): boolean =>
  t === 'flatEndMill' || t === 'bullNoseEndMill' || t === 'ballEndMill'

/** Included angle range of a chamfer mill / V-bit (docs/modes/design-v0.4.md#chamfer-mill-tool-type). */
export const CHAMFER_MILL_ANGLE = { min: 10, max: 150 } as const

/** Taper angle per side of a tapered ball end mill (docs/modes/tapered-ball-nose.md#tool-model, Q150). */
export const TAPER_ANGLE = { min: 0.5, max: 30 } as const

/** A brush's bristles (docs/architecture/library.md#brush). */
export const BRUSH_WIRES = ['stainless', 'brass', 'carbonSteel', 'nylon'] as const
export type BrushWire = (typeof BRUSH_WIRES)[number]

export const TOOL_MATERIALS = ['carbide', 'hss', 'other'] as const
export type ToolMaterial = (typeof TOOL_MATERIALS)[number]

export const PRESET_NAME_MAX = 60
export const COATING_MAX = 60

export const CuttingPresetDtoSchema = z.object({
  name: z.string().min(1).max(PRESET_NAME_MAX).describe('Unique per tool'),
  materialClass: MaterialClassSchema.optional().describe('Absent = any'),
  spindleSpeed: quantityDto('spindleSpeed'),
  feedRate: quantityDto('feedRate'),
  plungeRate: quantityDto('feedRate'),
  stepdown: quantityDto('length').optional(),
  stepover: quantityDto('length').optional().describe('≤ DC'),
  recommended: z
    .boolean()
    .optional()
    .describe(
      'Speed, feed, plunge, stepdown follow calculator on each save (needs materialClass; false: your own)',
    ),
})
export type CuttingPresetDTO = z.output<typeof CuttingPresetDtoSchema>

export const ToolValuesDtoSchema = z.object({
  kind: z.literal('tool'),
  ...commonValuesShape,
  type: z.enum(TOOL_TYPES),
  diameter: quantityDto('length').describe('DC'),
  cornerRadius: quantityDto('length')
    .optional()
    .describe('RE: bull nose (< DC/2); cornerRoundingMill its concave R'),
  fluteLength: quantityDto('length').describe('LCF'),
  overallLength: quantityDto('length').describe('OAL > LCF'),
  // the MAX stickout: the file keeps its old name (DF945 TSQ4), everything else says `maxStickout`
  // (tool-api.ts; docs/architecture/library.md#max-and-min-stickout-df945)
  stickout: quantityDto('length').optional().describe('Farthest out of collet'),
  minStickout: quantityDto('length').optional().describe('Farthest in'),
  shankDiameter: quantityDto('length').optional(),
  fluteCount: quantityDto('scalar').optional().describe('NOF; not a brush'),
  pointAngle: quantityDto('angle').optional().describe('SIG: drill only, 0° < SIG < 180°'),
  angle: quantityDto('angle').optional().describe('Included angle: chamferMill only, 10°–150°'),
  taperAngle: quantityDto('angle')
    .optional()
    .describe('Per side: taperedBallEndMill only, 0.5°–30°'),
  tipDiameter: quantityDto('length')
    .optional()
    .describe(
      'chamferMill (absent = pointed), taperedBallEndMill (ball Ø), cornerRoundingMill (pilot): < DC',
    ),
  toolMaterial: z.enum(TOOL_MATERIALS).optional(),
  coating: z.string().max(COATING_MAX).optional(),
  // per-tool holder override (docs/modes/tool-holder.md#model, hardening DF132 H6)
  holder: HolderDtoSchema.optional().describe("Overrides machine's holder"),
  // DF860: hard caps (docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860)
  maxFeedRate: quantityDto('feedRate').optional().describe('Cap on every feed'),
  maxPlungeRate: quantityDto('feedRate').optional(),
  // brush only (docs/architecture/library.md#brush)
  maxSpeed: quantityDto('spindleSpeed').optional(),
  wire: z.enum(BRUSH_WIRES).optional(),
  wireDiameter: quantityDto('length').optional(),
  presets: z.array(CuttingPresetDtoSchema).default([]),
})
export type ToolValuesDTO = z.output<typeof ToolValuesDtoSchema>
