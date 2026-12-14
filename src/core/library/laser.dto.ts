/**
 * Persisted shape of a machine's laser head: a laser module beside the spindle (DF234 LZ2).
 * Shape only; domain rules live in laser.ts. Doc: docs/architecture/library.md#laser-head
 */
import { z } from 'zod'
import { MaterialClassSchema, quantityDto } from './item'

export const LASER_TEXT_MAX = 60
export const LASER_PASSES_MAX = 100

/**
 * `sharedPwm`: the laser gets the spindle's PWM signal. `ownOutput`: its socket carries a signal
 * of its own, not only a connector. Doc: docs/plans/proposal-laser.md#21-wiring-a-separate-signal-not-a-separate-connector
 */
export const LASER_WIRINGS = ['sharedPwm', 'ownOutput'] as const
export type LaserWiring = (typeof LASER_WIRINGS)[number]

/** The coolant output that runs the air pump. */
export const LASER_AIR_OUTPUTS = ['M8', 'M7'] as const
export type LaserAirOutput = (typeof LASER_AIR_OUTPUTS)[number]

export const LaserPresetDtoSchema = z.object({
  name: z.string().min(1).max(LASER_TEXT_MAX).describe('Unique per laser'),
  materialClass: MaterialClassSchema.optional().describe('None = any material'),
  finish: z.string().min(1).max(LASER_TEXT_MAX).optional().describe('Free text: anodised'),
  // a share, so 0.3 and 30% are the same and a bare 30 is refused, never read as 0.3 %
  power: quantityDto('scalar').describe('Share of full power: 30% or 0.3'),
  speed: quantityDto('feedRate'),
  passes: z.number().int().min(1).max(LASER_PASSES_MAX),
  lineInterval: quantityDto('length').optional().describe('Fills: between lines'),
  angle: quantityDto('angle').optional().describe('Fills; unset = 0°'),
  zStepPerPass: quantityDto('length').optional().describe('Focus down per pass; unset = 0'),
  airAssist: z.boolean().optional().describe('Needs the laser airAssist output'),
})
export type LaserPresetDTO = z.output<typeof LaserPresetDtoSchema>

// `control`, `wiring` and `presets` may be left out (agent API); the model stores them always
export const LaserDtoSchema = z
  .object({
    name: z.string().min(1).max(LASER_TEXT_MAX),
    power: quantityDto('power').describe('Optical output'),
    wavelength: quantityDto('scalar').describe('nm'),
    spotSize: quantityDto('length').optional(),
    offset: z
      .object({ x: quantityDto('length'), y: quantityDto('length') })
      .optional()
      .describe('Beam minus spindle axis, machine X/Y; unset = never measured'),
    focusBelowNose: quantityDto('length')
      .optional()
      .describe('Focal point below spindle nose, any sign; unset = never measured'),
    focusDistance: quantityDto('length').optional().describe('Module to focus'),
    control: z
      .object({
        maxS: quantityDto('scalar').optional().describe('$30 in laser mode; unset = 1000'),
        minS: quantityDto('scalar').optional().describe('$31 in laser mode; unset = 0'),
      })
      .optional(),
    wiring: z
      .enum(LASER_WIRINGS)
      .optional()
      .describe('ownOutput: a PWM signal of its own, not only a connector; unset = sharedPwm'),
    separateSignalConfirmed: z
      .boolean()
      .optional()
      .describe('Measured: laser signal 0 V while spindle runs; only with ownOutput'),
    airAssist: z.enum(LASER_AIR_OUTPUTS).optional().describe('Air pump output; unset = none'),
    pointer: z.boolean().optional().describe('Visible pointer beam'),
    presets: z.array(LaserPresetDtoSchema).optional(),
  })
  .describe('Laser module beside the spindle')
export type LaserDTO = z.output<typeof LaserDtoSchema>
