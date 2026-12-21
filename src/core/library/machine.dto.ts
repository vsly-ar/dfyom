/**
 * Persisted shape of a machine item's values (limits mirror GRBL `$` settings).
 * Shape only; domain rules live in Machine. Doc: docs/architecture/library.md#machine
 */
import { z } from 'zod'
import { BedDtoSchema } from './bed.dto'
import { HolderDtoSchema } from './holder.dto'
import { commonValuesShape, quantityDto } from './item'
import { LaserDtoSchema } from './laser.dto'

/**
 * Machine rigidity presets, lowest first (the default when unset). Their factors live in the
 * calculator: docs/architecture/feeds-speeds.md#machine-rigidity-presets
 */
export const RIGIDITY_PRESETS = [
  'extrusion',
  'hobby',
  'prosumer',
  'fixedGantry',
  'benchMill',
  'rigidMill',
] as const
export type Rigidity = (typeof RIGIDITY_PRESETS)[number]
export const RigiditySchema = z.enum(RIGIDITY_PRESETS)

/**
 * Feeds levels (v0.7 PW11), gentlest first: how much of the rigidity preset a pass uses. The
 * factors live in the calculator: docs/architecture/feeds-speeds.md#feeds-levels-pw11
 */
export const FEEDS_LEVELS = [
  'conservative',
  'semiConservative',
  'normal',
  'slightlyAggressive',
] as const
export type FeedsLevel = (typeof FEEDS_LEVELS)[number]
export const FeedsLevelSchema = z.enum(FEEDS_LEVELS)

/**
 * XY corner the machine homes to (Z always homes up); GRBL `$23` bits 0 (X to −) and 1 (Y to −).
 * Doc: docs/modes/run.md#machine-coordinates-and-the-homing-corner-df33
 */
export const HOMING_CORNERS = ['backRight', 'backLeft', 'frontRight', 'frontLeft'] as const
export type HomingCorner = (typeof HOMING_CORNERS)[number]
export const HomingCornerSchema = z.enum(HOMING_CORNERS)

const axes = <S extends z.ZodType>(s: S) => z.object({ x: s, y: s, z: s })

/**
 * DF1051: the range of `$I`'s `[OPT:]` build values a machine stores (`plannerBlocks`,
 * `rxBufferBytes`): blocks as the run journal takes them, the RX size as the sender fills it
 * (`sender.ts` `rxBufferBytes`: a full 80-byte line up to 1024).
 * Doc: docs/architecture/library.md#controller-build-df1051
 */
export const PLANNER_BLOCKS_MIN = 2
export const PLANNER_BLOCKS_MAX = 1000
export const RX_BUFFER_MIN = 80
export const RX_BUFFER_MAX = 1024

/**
 * What probes (v0.5 RV4): a Z touch plate, an XYZ corner plate (the clip on the bit), the bit on
 * a conductive stock, a 3D touch probe. Doc: docs/modes/run-probing.md#probe-settings-rv4
 */
export const PROBE_KINDS = ['zPlate', 'xyzPlate', 'tool', '3d'] as const
export type ProbeKind = (typeof PROBE_KINDS)[number]

/** The probe's settings (v0.5 RV4); thickness and size stay `probePlateThickness`/`Size`. */
export const ProbeDtoSchema = z.object({
  kind: z.enum(PROBE_KINDS),
  wallOffsetX: quantityDto('length').optional().describe('xyzPlate X wall out from edge'),
  wallOffsetY: quantityDto('length').optional(),
  tipDiameter: quantityDto('length').optional().describe('3d ball Ø'),
  fastFeed: quantityDto('feedRate').optional(),
  slowFeed: quantityDto('feedRate').optional(),
  retract: quantityDto('length').optional(),
  // hardening DF172: an offset 3D probe on the Z carriage (shares the probe input; its tip may
  // hang below the bit), docs/modes/run-tool-setter-outline.md#safety
  carriage3d: z.boolean().optional().describe('3D probe on Z carriage'),
})
export type ProbeDTO = z.output<typeof ProbeDtoSchema>

const WorkAreaSideDto = z.object({
  min: quantityDto('length').optional(),
  max: quantityDto('length').optional(),
})

/**
 * v0.5 RV7: the reachable extents marked after homing, machine coordinates per axis and side.
 * Doc: docs/modes/run.md#work-area-rv7
 */
export const WorkAreaDtoSchema = z.object({
  x: WorkAreaSideDto.optional(),
  y: WorkAreaSideDto.optional(),
  z: WorkAreaSideDto.optional(),
})
export type WorkAreaDTO = z.output<typeof WorkAreaDtoSchema>

/**
 * Hardening DF169: where a manual tool change waits, in machine coordinates (G53, mm or in as
 * entered; `[−travel, 0]` per axis). Unset Z = the top of the Z travel (−pull-off); X and Y both
 * or neither, unset = the tool stays over the touch-off spot.
 * Doc: docs/architecture/grbl.md#tool-change-position-hardening-df166
 */
export const ToolChangeDtoSchema = z.object({
  z: quantityDto('length').optional().describe('G53 Z; unset = top of travel (−pull-off)'),
  x: quantityDto('length').optional().describe('G53 X; with y'),
  y: quantityDto('length').optional().describe('G53 Y; with x'),
})
export type ToolChangeDTO = z.output<typeof ToolChangeDtoSchema>

/**
 * Hardening DF172 R2: where the touch plate lies as a tool setter, off the stock, in machine
 * coordinates (`[−travel, 0]`, X and Y both). Doc: docs/modes/run-tool-setter-outline.md#model
 */
export const ToolSetterDtoSchema = z.object({ x: quantityDto('length'), y: quantityDto('length') })
export type ToolSetterDTO = z.output<typeof ToolSetterDtoSchema>

export const MachineValuesDtoSchema = z.object({
  kind: z.literal('machine'),
  ...commonValuesShape,
  controller: z.literal('grbl').describe('grblHAL and FluidNC use same value'),
  travel: axes(quantityDto('length')).describe('Work envelope ($130–$132)'),
  maxFeedRate: axes(quantityDto('feedRate')).describe('Also G0 rapid rate ($110–$112)'),
  acceleration: axes(quantityDto('scalar'))
    .optional()
    .describe('Scalar values in mm/s² ($120–$122)'),
  junctionDeviation: quantityDto('length')
    .optional()
    .describe('$11: GRBL cornering model; unset = 0.010 mm'),
  arcTolerance: quantityDto('length')
    .optional()
    .describe('$12: arc chord tolerance; unset = 0.002 mm'),
  stepsPerMm: axes(quantityDto('scalar'))
    .optional()
    .describe('Scalar values in steps/mm ($100–$102); all three axes or none'),
  // DF1051: the controller's build ($I's [OPT:]), stored at a serial connect; time estimate only
  plannerBlocks: z
    .number()
    .int()
    .min(PLANNER_BLOCKS_MIN)
    .max(PLANNER_BLOCKS_MAX)
    .optional()
    .describe("[OPT:] planner blocks; unset = GRBL's 15"),
  rxBufferBytes: z
    .number()
    .int()
    .min(RX_BUFFER_MIN)
    .max(RX_BUFFER_MAX)
    .optional()
    .describe('[OPT:] RX buffer bytes; unset = 128'),
  spindle: z.object({
    control: z.enum(['gcode', 'manual']).describe('manual: export pauses for a dial router'),
    maxSpeed: quantityDto('spindleSpeed').describe('$30'),
    minSpeed: quantityDto('spindleSpeed').optional().describe('$31; below maxSpeed'),
    controllerMaxSpeed: quantityDto('spindleSpeed')
      .optional()
      .describe('$30 if not maxSpeed (PWM range); settings check only'),
    controllerMinSpeed: quantityDto('spindleSpeed')
      .optional()
      .describe('$31 if not minSpeed (PWM range); settings check only'),
    power: quantityDto('power')
      .optional()
      .describe('Rated output, for feeds and speeds power check'),
  }),
  rigidity: RigiditySchema.optional().describe('For feeds and speeds; unset = extrusion (lowest)'),
  feedsLevel: FeedsLevelSchema.optional().describe("Passes' default feeds level; unset = normal"),
  homingCorner: HomingCornerSchema.optional().describe(
    'XY homing corner ($23; Z homes up); unset = backRight ($23=0)',
  ),
  pullOff: quantityDto('length').optional().describe('$27 homing pull-off; unset = 1 mm'),
  softLimits: z.boolean().optional().describe('$20 soft limits; unset = on'),
  noseToTable: quantityDto('length')
    .optional()
    .describe('Spindle nose to table top, Z homed (Z headroom check)'),
  spoilboardThickness: quantityDto('length')
    .optional()
    .describe('Spoilboard on table, 0 = none (Z headroom check)'),
  probePlateSize: quantityDto('length')
    .optional()
    .describe('Largest Z touch plate extent; touch-off spot leaves room'),
  // Z touch plate (docs/modes/run-machine.md#probing-and-re-zero-m4)
  probePlateThickness: quantityDto('length')
    .optional()
    .describe('Z touch plate thickness; unset = no plate (no Probe Z in Run)'),
  // v0.5 RV4: X/Y probing (docs/modes/run-probing.md#probe-settings-rv4); unset = a Z plate
  probe: ProbeDtoSchema.optional(),
  // v0.5 RV7: the work area (docs/modes/run.md#work-area-rv7)
  workArea: WorkAreaDtoSchema.optional().describe('Marked reachable extents (MPos), set in Run'),
  workAreaMargin: quantityDto('length').optional().describe('Kept inside them; unset = 2 mm'),
  // DF169: the tool-change position (docs/architecture/grbl.md#tool-change-position-hardening-df166)
  toolChange: ToolChangeDtoSchema.optional().describe(
    'Machine coordinates (G53); unset = Z travel top over touch-off spot',
  ),
  // DF172 R2: the tool setter (docs/modes/run-tool-setter-outline.md#model)
  toolSetter: ToolSetterDtoSchema.optional().describe('Tool setter spot, machine X/Y'),
  // collet nut and spindle body (docs/modes/tool-holder.md#model, hardening DF132 H1)
  holder: HolderDtoSchema.optional(),
  // DF198 BH1: the bed hole pattern (docs/modes/bed-hole-pattern.md#machine-field-bed)
  bed: BedDtoSchema.optional(),
  // DF234 LZ2: a laser module beside the spindle (docs/architecture/library.md#laser-head)
  laser: LaserDtoSchema.optional(),
  programUnits: z.enum(['mm', 'in']).describe('G21/G20 in exported gCode'),
  toolChanger: z.literal('none').describe('Manual tool change (M0)'),
})

export type MachineValuesDTO = z.output<typeof MachineValuesDtoSchema>
