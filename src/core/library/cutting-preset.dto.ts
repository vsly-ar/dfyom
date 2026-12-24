/**
 * Persisted shape of a cutting preset library item (v0.7 PW12, kind `cuttingPreset`): one pass's
 * feeds as ratios of the tool Ø (so they scale to another tool of the type) and optional non-feed
 * params, keyed by pass type, tool, material and optionally machine. Shape only; the rules live in
 * `PassPreset` (cutting-preset.ts). Not to be confused with a tool's own `CuttingPreset`
 * (tool.dto.ts), which stays and ranks as source `tool`.
 * Doc: docs/architecture/library.md#cutting-presets-library-kind-v07-pw12
 */
import { z } from 'zod'
import { isLaserType, PASS_TYPES, type LaserWorkType, type PassType } from '../plan/passes/model'
import { ItemIdSchema, MaterialClassSchema, NOTES_MAX, quantityDto } from './item'
import { RigiditySchema } from './machine.dto'
import { PRESET_NAME_MAX, TOOL_TYPES } from './tool.dto'

/**
 * The pass types a preset can be for: every type with feeds (a witness mark has none, a laser mark
 * takes its laser's own presets); since PW15
 * the decorative ones too (their own tool's feeds and their params, fluting's built-ins). DF1360: not
 * a brush, whose ratios of chip and surface speed mean nothing with the spindle off.
 */
export const PRESET_PASS_TYPES = PASS_TYPES.filter(
  (t): t is Exclude<PassType, 'mark' | 'brush' | 'laserMark' | LaserWorkType> =>
    t !== 'mark' && t !== 'brush' && !isLaserType(t),
)
export type PresetPassType = (typeof PRESET_PASS_TYPES)[number]

/**
 * Where a preset comes from (proposal § Presets): `builtin` (in code, read-only), `recommended`
 * (saved from calculator values), `user` (saved from entered or preset values), `proven` (marked
 * after a cut: Run offers it later). A library item is never `builtin`.
 */
export const PROVENANCES = ['builtin', 'recommended', 'user', 'proven'] as const
export type Provenance = (typeof PROVENANCES)[number]
export const STORED_PROVENANCES = ['recommended', 'user', 'proven'] as const

/** Upper bounds of the ratios (model invariants, cutting-preset.ts). */
export const PRESET_LIMITS = {
  vc: 2000,
  fz: 0.2,
  plunge: 1.5,
  ap: 5,
  ae: 1,
  params: 30,
  paramText: 60,
} as const

// Field descriptions kept short: tools/list budget (llm-api.md#implementation-task-310).
export const PassPresetValuesDtoSchema = z.object({
  kind: z.literal('cuttingPreset'),
  name: z.string().min(1).max(PRESET_NAME_MAX),
  notes: z.string().max(NOTES_MAX).optional(),
  passType: z.enum(PRESET_PASS_TYPES),
  provenance: z.enum(STORED_PROVENANCES).optional(), // absent: user
  toolType: z.enum(TOOL_TYPES),
  toolId: ItemIdSchema.optional().describe('Exact library tool'),
  diameter: quantityDto('length').optional(),
  fluteCount: z.number().int().min(1).optional(),
  tipAngle: z.number().optional().describe('deg'),
  materialClass: MaterialClassSchema,
  materialName: z.string().min(1).max(PRESET_NAME_MAX).optional(),
  machineId: ItemIdSchema.optional(),
  rigidity: RigiditySchema.optional(), // the machine's when saved
  vc: z.number().describe('Surface speed m/min'),
  fz: z.number().describe('Chip load ÷ Ø'),
  plunge: z.number().optional().describe('Plunge ÷ feed rate'),
  ap: z.number().optional().describe('Stepdown ÷ Ø'),
  ae: z.number().optional().describe('Stepover ÷ Ø'),
  params: z.record(z.string(), z.string()).optional().describe('Pass params as entered'),
})
export type PassPresetValuesDTO = z.output<typeof PassPresetValuesDtoSchema>
