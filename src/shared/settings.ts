/**
 * App settings (GUI preferences): one store per app instance, owned by the main process and
 * persisted in `<appData>/settings.json`; every window mirrors it.
 * Doc: docs/conventions/ui.md#settings
 *
 * Settings are not part of any project and not reachable by agents: "Allow local agents to
 * connect" guards the agents' own access (docs/architecture/llm-api.md#local-http).
 */
import { z } from 'zod'
import { AnchorDtoSchema } from '../core/design/part.dto'
import { UnitSystemSchema } from '../core/project/document'
import { MATERIAL_CLASSES } from '../core/library/item'
import { APP_MODES } from '../core/modes'
import { BACK_OFF_DEFAULT_MM, BACK_OFF_MAX_MM, BACK_OFF_MIN_MM } from '../core/run/back-off'
import { BED_MAP_AGE } from '../core/run/bed-map'
import { SIM_PRESETS, type SimPreset } from '../core/run/sim/column-map'
import { CHORD_PATTERN, HOTKEY_IDS, JOG_DIRS, JOG_KEY_PATTERN } from './hotkeys'

export const THEMES = ['system', 'light', 'dark'] as const
export type ThemeSetting = (typeof THEMES)[number]

/**
 * Jog hotkey styles in Run mode (DF88, docs/conventions/ui.md#jog-hotkeys): videogame (WASD,
 * Space/Q for Z), gSender's defaults without their Shift (alpha UXR1), arrow keys, the user's own keys (`customJogKeys`,
 * hardening DF677) or none.
 */
export const JOG_KEY_STYLES = ['game', 'gsender', 'arrows', 'custom', 'off'] as const
export type JogKeyStyle = (typeof JOG_KEY_STYLES)[number]

/** DF140: the `jogFeed` / `jogStep` key while no library machine is known. */
export const NO_MACHINE_KEY = '*'

/** The side panels of one panel group the user resized: panel id → width in px (DF1525). */
export const PanelSizesSchema = z.record(z.string(), z.number().positive().max(10_000))

/**
 * Hardening DF228 RL1: the dock under the 3D view (docs/modes/run-layout.md#36-persistence):
 * collapsed to its tab strip, expanded at `height` (rem) or maximised over the viewport region.
 */
export const DOCK_STATES = ['collapsed', 'expanded', 'maximised'] as const
export type DockState = (typeof DOCK_STATES)[number]

/**
 * One dock layout per mode and window size class (`run.wide`): its state, its expanded height
 * (rem) and its panes (tab ids, the selected one, the share of the dock's width). RL1 keeps one
 * pane; RL6 adds the side-by-side panes and `arranged`, set by every dock that has panes: a
 * one-pane entry without it was written before panes existed and takes its class's default panes
 * once (`normalizeLayout`). An entry that does not parse reads as null: that class starts from its
 * default (pre-alpha, no migration).
 */
export const DockLayoutSchema = z.object({
  arranged: z.literal(true).optional(),
  state: z.enum(DOCK_STATES),
  height: z.number().finite().min(2).max(500),
  panes: z
    .array(
      z.object({
        tabs: z.array(z.string().min(1).max(50)).min(1).max(50),
        selected: z.string().min(1).max(50),
        fraction: z.number().min(0).max(1),
      }),
    )
    .min(1)
    .max(4),
})
export type DockLayoutSetting = z.output<typeof DockLayoutSchema>

const AxisResultSchema = z.object({
  spread: z.number().finite(),
  stdDev: z.number().finite(),
  mean: z.number().finite(),
})
const ReadingSchema = z.object({
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  z: z.number().finite().optional(),
})

/**
 * v0.5 RV8: a machine's last homing repeatability test (docs/modes/run-machine.md#homing-repeatability-rv8):
 * when, where the target's start was (MPos), the probe kind, per axis the spread, standard
 * deviation and mean (mm), pass (Q224: every spread under 0.02 mm); `check`: the last lost-steps
 * check against it (one probe without homing: the drift from the means).
 */
export const RepeatabilityResultSchema = z.object({
  date: z.string().min(1).max(40),
  at: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  probe: z.string().min(1).max(20),
  cycles: z.number().int().min(1).max(20),
  readings: z.array(ReadingSchema).max(20),
  axes: z.object({
    x: AxisResultSchema.optional(),
    y: AxisResultSchema.optional(),
    z: AxisResultSchema.optional(),
  }),
  pass: z.boolean(),
  check: z.object({ date: z.string().min(1).max(40), drift: ReadingSchema }).optional(),
})
export type RepeatabilityResult = z.output<typeof RepeatabilityResultSchema>

const Range = z.tuple([z.number().finite(), z.number().finite()])

/**
 * v0.5 RV9: one calibration cut (docs/modes/run-calibration.md#saved-results): when, which test,
 * the tool (its library name and Ø as cut), the plan and setup it was cut on, its footprint on the
 * stock top (WCS, mm: later cuts keep out of it), what was cut, and what the user read: the
 * caliper readings of a dimension test, the chosen step of a feed ladder; `summary` is the
 * suggestion text shown then.
 */
export const CalibrationRecordSchema = z.object({
  date: z.string().min(1).max(40),
  test: z.enum(['dimension', 'feedLadder']),
  tool: z.object({ name: z.string().max(200), diameter: z.number().finite().positive() }),
  planId: z.string().min(1).max(200),
  setupId: z.string().min(1).max(200),
  footprint: z.object({ x: Range, y: Range }),
  /** As cut: the dimension test's nominal size, the depth; the ladder's steps and what varied. */
  size: z.number().finite().positive().optional(),
  depth: z.number().finite().positive(),
  vary: z.enum(['feed', 'stepdown']).optional(),
  steps: z
    .array(
      z.object({
        n: z.number().int().min(1).max(20),
        factor: z.number().finite(),
        feed: z.number().finite(),
        stepdown: z.number().finite(),
      }),
    )
    .max(20)
    .optional(),
  readings: z.record(z.string().min(1).max(20), z.number().finite()).optional(),
  step: z.number().int().min(1).max(20).optional(),
  summary: z.string().max(500).optional(),
})
export type CalibrationRecord = z.output<typeof CalibrationRecordSchema>

const Num = z.number().finite()

/**
 * v0.5 RV10: a setup's stock surface map (docs/modes/run-surface.md#the-map): when, the probe kind,
 * the margin it was laid out with, the grid (work X/Y, mm), the heights relative to the first
 * point (null: not measured, under a clamp or missed), the skipped points, and G54 X/Y (machine)
 * it was taken at.
 */
export const SurfaceMapRecordSchema = z.object({
  date: z.string().min(1).max(40),
  probe: z.string().min(1).max(20),
  margin: Num.min(0),
  setupId: z.string().min(1).max(200),
  origin: z.tuple([Num, Num]),
  spacing: z.tuple([Num.positive(), Num.positive()]),
  cols: z.number().int().min(2).max(30),
  rows: z.number().int().min(2).max(30),
  z: z.array(Num.nullable()).max(900),
  skipped: z.array(z.number().int().min(0)).max(900).optional(),
  workZero: z.tuple([Num, Num]),
})
export type SurfaceMapRecord = z.output<typeof SurfaceMapRecordSchema>

/** RV10: "Follow the surface map"'s largest map range (mm, Settings › Run). */
export const SURFACE_MAX_RANGE = { min: 0.1, max: 5, default: 1 } as const

const Vec3 = z.tuple([Num, Num, Num])

/**
 * v0.5 RV11: a machine's bed map (docs/modes/run-surface.md#the-bed-map-rv11): when, the probe
 * kind, the margin, the grid (machine X/Y, mm), the contacts' machine Z (null: not measured), the
 * stickout of what touched (when given), and what makes it stale: the homing (travel, pull-off,
 * homing mask), the work area bound (null: none) and the repeatability result's date (null: none).
 */
export const BedMapRecordSchema = z.object({
  date: z.string().min(1).max(40),
  probe: z.string().min(1).max(20),
  margin: Num.min(0),
  origin: z.tuple([Num, Num]),
  spacing: z.tuple([Num.positive(), Num.positive()]),
  cols: z.number().int().min(2).max(30),
  rows: z.number().int().min(2).max(30),
  z: z.array(Num.nullable()).max(900),
  stickout: Num.positive().optional(),
  homing: z.object({ travel: Vec3, pullOff: Num, homingMask: z.number().int().min(0).max(7) }),
  workArea: z.object({ min: Vec3, max: Vec3 }).nullable(),
  repeatability: z.string().min(1).max(40).nullable(),
})
export type BedMapRecord = z.output<typeof BedMapRecordSchema>

/** Hardening DF217: slots per quick slot row (docs/modes/run-goto.md#quick-slots-df217). */
export const QUICK_SLOT_COUNT = 4
/** DF217: one stored value, machine mm (a G54 offset or a machine position); null: empty. */
const QuickSlotSchema = z.object({ at: Vec3, date: z.string().min(1).max(40) }).nullable()
/** DF217: one project's quick slots: the work zero row and the position row. */
export const QuickSlotsRecordSchema = z.object({
  zero: z.array(QuickSlotSchema).max(QUICK_SLOT_COUNT),
  position: z.array(QuickSlotSchema).max(QUICK_SLOT_COUNT),
})
export type QuickSlotsRecord = z.output<typeof QuickSlotsRecordSchema>

const fields = {
  /** Light / Dark / System (follow the OS); `data-theme` on the root (ui.md decision 1). */
  theme: z.enum(THEMES),
  /** App-level reduced motion, independent of the OS preference; `data-motion='reduce'`. */
  reduceMotion: z.boolean(),
  /** v0.7 PW16 (PQ8): explanations start open (Plan's Why, the drawing's explain overlay). */
  showWhy: z.boolean(),
  /** Serve agents over local HTTP (llm-api.md#local-http); default on. */
  allowLocalAgents: z.boolean(),
  /**
   * Side panel widths per panel group id (`shell`, `shape-editor`), written when the user resizes
   * one; new windows start from them (DF1525, docs/conventions/ui.md#app-shell).
   */
  panelSizes: z.record(z.string(), PanelSizesSchema),
  /**
   * Placement anchor of new positioned operations made in the UI (design-v0.2.md#placement-anchors);
   * the window passes it as `anchor` (agents pass their own or get the centre).
   */
  defaultAnchor: AnchorDtoSchema,
  /**
   * Unit system of the Library window's forms when it was opened without a project: the last one
   * chosen there (docs/conventions/ui-library-window.md, L5).
   */
  libraryUnits: UnitSystemSchema,
  /**
   * How the Library window groups each list (item kind → grouping, `tool` → `type`), its last choice
   * there (DF1529, docs/conventions/ui-library-window.md#grouping); one it does not know is none.
   */
  libraryGroups: z.record(z.string().min(1).max(40), z.string().min(1).max(40)),
  /**
   * Snap grid step per unit system, each in its own unit (mm, inch): the Shape Editor and the tab
   * markers snap to it in projects of that system (task U3, docs/conventions/ui.md#snap-and-measure).
   */
  snapGrid: z.object({ mm: z.number().positive().finite(), inch: z.number().positive().finite() }),
  /**
   * Seconds without a new edit after which a window applies its pending changes by itself
   * (DF28, docs/architecture/apply.md#auto-apply-df28); 0 = off (Apply by hand only).
   */
  autoApplyDelay: z.number().int().min(0).max(600),
  /**
   * Side panels shown per mode (DF30, docs/conventions/ui.md#mode-switching): a mode without an
   * entry shows both. Only the panel toggles write it.
   */
  sidePanels: z.partialRecord(
    z.enum(APP_MODES),
    z.object({ navigator: z.boolean(), inspector: z.boolean() }),
  ),
  /**
   * Machine library id of the machine last chosen for a plan (DF45): preselected by the Plan start
   * card (docs/conventions/ui.md#plan-start-df29). `null`: none yet. Only plan mode writes it.
   */
  lastMachine: z.string().min(1).nullable(),
  /**
   * QoL DF366: the stock of the last part created with the Stock dialog (its library stock, else
   * its size as typed and its material); the dialog starts from it
   * (docs/conventions/ui.md#stock-dialog-df11df13). `null`: none yet. Only the Stock dialog writes it.
   */
  lastStock: z
    .object({
      libraryItemId: z.string().min(1).max(200).optional(),
      units: UnitSystemSchema,
      size: z.tuple([
        z.string().min(1).max(64),
        z.string().min(1).max(64),
        z.string().min(1).max(64),
      ]),
      material: z.object({ name: z.string().min(1).max(200), class: z.enum(MATERIAL_CLASSES) }),
    })
    .nullable(),
  /** Jog hotkey style in Run mode (DF88, docs/conventions/ui.md#jog-hotkeys). */
  jogKeys: z.enum(JOG_KEY_STYLES),
  /**
   * Hardening DF677: the app hotkeys the user changed in Settings › Hotkeys (action → chord, e.g.
   * `stop` → `Mod+Period`); an action not listed has its default (`HOTKEYS`, src/shared/hotkeys.ts).
   * Replaced whole by each change (Reset drops an entry).
   */
  hotkeys: z.partialRecord(z.enum(HOTKEY_IDS), z.string().regex(CHORD_PATTERN)),
  /** Hardening DF677: the custom jog style's keys (direction → `code`), as `hotkeys`. */
  customJogKeys: z.partialRecord(z.enum(JOG_DIRS), z.string().regex(JOG_KEY_PATTERN)),
  /**
   * Library machine ids whose real-machine Home confirmation was turned off with "Don't ask again"
   * (DF88, docs/conventions/ui.md#jog-position-and-probing-df88); the settings dialog clears it.
   */
  skipHomeConfirm: z.array(z.string().min(1)).max(1000),
  /**
   * Hardening DF143: "Advanced user" (off by default): skips the motion confirmations listed in
   * docs/modes/run.md#advanced-user-df143 and offers "Unlock and back off" after a limit switch hit
   * while jogging. Confirmations that guard data or a run's pre-flight stay.
   */
  advancedUser: z.boolean(),
  /**
   * DF1532: "Experimental" (off by default): offers what is not finished, now a round bar as a
   * stock (docs/conventions/ui.md#experimental). Files that hold it open either way.
   */
  experimental: z.boolean(),
  /**
   * Hardening DF177 (DF173 Q1): "Use the controller's work zero before homing" (off by default):
   * Go to may use the work zero GRBL kept from an earlier session before the machine is homed,
   * in the work frame, with a warning that it counts from the power-up point
   * (docs/modes/run.md#work-zero-across-sessions-df167). Runs still need homing.
   */
  storedWorkZeroUnhomed: z.boolean(),
  /**
   * Hardening DF243: "Stop spindle on feed hold" (off by default): once a run's feed hold stands
   * still (`Hold:0`) the spindle stops (GRBL's spindle stop override); Resume starts it and waits
   * for its spin-up first (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243).
   */
  holdSpindleStop: z.boolean(),
  /**
   * Hardening DF997: the probe contact tone is muted (every window) until the probe input reads
   * open on a connection, so an input stuck closed can be silenced and a fixed one sounds again
   * (docs/modes/run-probing.md#probe-tone-df205-df986).
   */
  probeToneMuted: z.boolean(),
  /** DF143: how far "Unlock and back off" jogs off a limit switch (mm). */
  limitBackOff: z.number().min(BACK_OFF_MIN_MM).max(BACK_OFF_MAX_MM),
  /**
   * DF129 RC4: after a connection lost during a run, reconnect to the same device by itself (reads
   * only, never moves; docs/modes/run-recovery.md#auto-reconnect); default on.
   */
  autoReconnect: z.boolean(),
  /**
   * Jog feed (mm/min) per library machine id: the jog feed slider's last value (DF88); since
   * DF140 the key `*` (`NO_MACHINE_KEY`) holds it while no library machine is known.
   */
  jogFeed: z.record(z.string().min(1), z.number().positive().finite()),
  /**
   * Cutting jog feed (mm/min) per library machine id (`*` without one), as `jogFeed`: the jog feed
   * while the spindle turns (v0.5 RV1, Q217, docs/modes/run-machine.md#spindle-while-jogging-rv1).
   */
  cuttingJogFeed: z.record(z.string().min(1), z.number().positive().finite()),
  /**
   * Jog step per library machine id (`*` without one), as `jogFeed` (hardening DF140,
   * docs/conventions/ui.md#jog-pad-df140): the chosen step and the step picker's custom value (mm).
   */
  jogStep: z.record(
    z.string().min(1),
    z.object({
      step: z.number().positive().finite(),
      custom: z.number().positive().finite().optional(),
    }),
  ),
  /**
   * Open state of inspector accordions and More rows per inspector kind and group id
   * (`pocket.corners`: true = open), written when the user toggles one (DF110,
   * docs/conventions/inspector-layout.md#accordions). Not in the dialog.
   */
  inspectorGroups: z.record(z.string().min(1).max(100), z.boolean()),
  /**
   * Hardening DF1189: Design's view draws the part's planes, written by the eye button of the
   * navigator's Planes header (docs/conventions/ui.md#planes-list-df1189). Not in the dialog.
   */
  showPlanes: z.boolean(),
  /**
   * Hardening DF1200: Design turns the view to the selected operation's side, as Plan does
   * (docs/conventions/ui.md#the-selected-side-up-df1200).
   */
  turnToSide: z.boolean(),
  /** Selected tab per inspector kind (`plan.op` → `feeds`), as `inspectorGroups` (DF110). */
  inspectorTabs: z.record(z.string().min(1).max(100), z.string().min(1).max(100)),
  /**
   * Hardening DF228 RL5: the view each active (i) opens on a click, by the (i)'s id (`run.homing`
   * → `show`); an (i) not listed opens its first view. Replaced whole by each pick (`chooseView`
   * drops the entry of a first view), docs/conventions/info-tips.md#active-i. Not in the dialog.
   */
  infoChoices: z.record(z.string().min(1).max(100), z.string().min(1).max(100)),
  /**
   * v0.5 RV8: the last homing repeatability test per library machine id (app state, not copied
   * into plans; docs/modes/run-machine.md#homing-repeatability-rv8).
   */
  homingRepeatability: z.record(z.string().min(1), RepeatabilityResultSchema),
  /**
   * v0.5 RV9: the calibration cuts per library machine id, newest last (at most 50; app state,
   * docs/modes/run-calibration.md#saved-results).
   */
  calibration: z.record(z.string().min(1), z.array(CalibrationRecordSchema).max(50)),
  /**
   * v0.5 RV10: the stock surface map per `planId/setupId` (app state, not in the plan; null in a
   * patch clears one; docs/modes/run-surface.md#the-map).
   */
  surfaceMaps: z.record(z.string().min(1).max(500), SurfaceMapRecordSchema.nullable()),
  /** v0.5 RV10: the largest map range "Follow the surface map" accepts (mm, default 1). */
  surfaceMapMaxRange: z.number().min(SURFACE_MAX_RANGE.min).max(SURFACE_MAX_RANGE.max),
  /**
   * v0.5 RV11: the bed map per library machine id (app state; null in a patch clears one;
   * docs/modes/run-surface.md#the-bed-map-rv11).
   */
  bedMaps: z.record(z.string().min(1), BedMapRecordSchema.nullable()),
  /** v0.5 RV11: days after which a bed map warns as old (Settings › Run, default 30). */
  bedMapMaxAge: z.number().int().min(BED_MAP_AGE.min).max(BED_MAP_AGE.max),
  /**
   * Hardening DF217: the Position panel's quick slots per project id (`*` without a project; app
   * state, not in the project; docs/modes/run-goto.md#quick-slots-df217).
   */
  quickSlots: z.record(z.string().min(1).max(200), QuickSlotsRecordSchema),
  /**
   * Hardening DF1676: which coordinates the position slots show; what is stored stays machine mm
   * (docs/modes/run-goto.md#machine-or-work-coordinates-df1676). Not in the dialog.
   */
  quickSlotFrame: z.enum(['machine', 'work']),
  /**
   * Hardening DF228 RL1: the dock's layout per mode and window size class (`run.narrow`,
   * `run.wide`, `run.xwide`; UI state, not in the project; docs/modes/run-layout.md#36-persistence).
   * A null entry (or one that does not parse) is that class's default.
   */
  dockLayouts: z.record(z.string().min(1).max(100), DockLayoutSchema.nullable().catch(null)),
  /**
   * Hardening DF227 SM4b: the simulated stock's quality preset (Fast / Balanced / Fine), written
   * by the Simulation tab and laid by every new simulation (Simulate, Restart simulation; UI
   * state; docs/modes/run-simulation.md#implementation-sm4b). Not in the dialog.
   */
  simQuality: z.enum(Object.keys(SIM_PRESETS) as [SimPreset, ...SimPreset[]]),
  /**
   * Hardening DF227 SM8: "Practice errors" (SMQ5, off by default): every new simulation lays its
   * stock a little misplaced and twisted and gives each tool a length, written by the Simulation
   * tab (UI state; docs/modes/run-simulation.md#implementation-sm8). Not in the dialog.
   */
  simPractice: z.boolean(),
}

/** The settings file; a missing field takes its default (new settings need no migration). */
export const AppSettingsSchema = z.object({
  theme: fields.theme.default('system'),
  reduceMotion: fields.reduceMotion.default(false),
  showWhy: fields.showWhy.default(false),
  allowLocalAgents: fields.allowLocalAgents.default(true),
  panelSizes: fields.panelSizes.catch({}).default({}),
  defaultAnchor: fields.defaultAnchor.default({ u: 'centre', v: 'centre' }),
  libraryUnits: fields.libraryUnits.default('mm'),
  libraryGroups: fields.libraryGroups.catch({}).default({}),
  snapGrid: fields.snapGrid.default({ mm: 1, inch: 1 / 16 }),
  autoApplyDelay: fields.autoApplyDelay.default(10),
  sidePanels: fields.sidePanels.default({}),
  lastMachine: fields.lastMachine.default(null),
  lastStock: fields.lastStock.catch(null).default(null),
  jogKeys: fields.jogKeys.default('game'),
  hotkeys: fields.hotkeys.catch({}).default({}),
  customJogKeys: fields.customJogKeys.catch({}).default({}),
  skipHomeConfirm: fields.skipHomeConfirm.default([]),
  autoReconnect: fields.autoReconnect.default(true),
  advancedUser: fields.advancedUser.default(false),
  experimental: fields.experimental.default(false),
  storedWorkZeroUnhomed: fields.storedWorkZeroUnhomed.default(false),
  holdSpindleStop: fields.holdSpindleStop.default(false),
  probeToneMuted: fields.probeToneMuted.default(false),
  limitBackOff: fields.limitBackOff.default(BACK_OFF_DEFAULT_MM),
  jogFeed: fields.jogFeed.default({}),
  cuttingJogFeed: fields.cuttingJogFeed.default({}),
  jogStep: fields.jogStep.default({}),
  inspectorGroups: fields.inspectorGroups.default({}),
  showPlanes: fields.showPlanes.default(true),
  turnToSide: fields.turnToSide.default(true),
  inspectorTabs: fields.inspectorTabs.default({}),
  infoChoices: fields.infoChoices.catch({}).default({}),
  homingRepeatability: fields.homingRepeatability.default({}),
  calibration: fields.calibration.default({}),
  surfaceMaps: fields.surfaceMaps.default({}),
  surfaceMapMaxRange: fields.surfaceMapMaxRange.default(SURFACE_MAX_RANGE.default),
  bedMaps: fields.bedMaps.default({}),
  bedMapMaxAge: fields.bedMapMaxAge.default(BED_MAP_AGE.default),
  quickSlots: fields.quickSlots.default({}),
  quickSlotFrame: fields.quickSlotFrame.catch('machine').default('machine'),
  dockLayouts: fields.dockLayouts.default({}),
  simQuality: fields.simQuality.catch('balanced').default('balanced'),
  simPractice: fields.simPractice.catch(false).default(false),
})

export type AppSettings = Readonly<z.output<typeof AppSettingsSchema>>

/** A partial update (no defaults); `panelSizes` entries change the named panels only. */
export const AppSettingsPatchSchema = z.object(fields).partial().strict()
export type AppSettingsPatch = Readonly<z.input<typeof AppSettingsPatchSchema>>

/** What reading a damaged settings file left out (alpha EX5). */
export interface DroppedSetting {
  readonly field: keyof AppSettings
  /** How many entries of a list or a table went; absent: the whole field took its default. */
  readonly entries?: number
}

/** One field: read whole, else its valid entries. `undefined`: nothing of it can be used. */
function salvage(
  schema: z.ZodType,
  value: unknown,
): { readonly value: unknown; readonly lost: number } | undefined {
  const whole = schema.safeParse(value)
  if (whole.success) return { value: whole.data, lost: 0 }
  if (schema instanceof z.ZodArray && Array.isArray(value)) {
    const element = schema.element as z.ZodType
    let good = value.filter((v) => element.safeParse(v).success)
    // longer than allowed: the newest are last (calibration cuts)
    while (good.length > 1 && !schema.safeParse(good).success)
      good = good.slice(Math.ceil(good.length / 20))
    const read = schema.safeParse(good)
    return read.success && good.length > 0
      ? { value: read.data, lost: value.length - good.length }
      : undefined
  }
  if (
    schema instanceof z.ZodRecord &&
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  ) {
    const keyType = schema.keyType as z.ZodType
    const valueType = schema.valueType as z.ZodType
    let lost = 0
    const good: [string, unknown][] = []
    for (const [k, v] of Object.entries(value)) {
      // a table of lists (calibration cuts per machine) loses single cuts, not a machine's
      const entry = !keyType.safeParse(k).success
        ? undefined
        : valueType instanceof z.ZodArray
          ? salvage(valueType, v)
          : valueType.safeParse(v).success
            ? { value: v, lost: 0 }
            : undefined
      lost += entry?.lost ?? 1
      if (entry !== undefined) good.push([k, entry.value])
    }
    const read = schema.safeParse(Object.fromEntries(good))
    return read.success && good.length > 0 ? { value: read.data, lost } : undefined
  }
  return undefined
}

/**
 * Reads the settings file's content (alpha EX5): a bad value costs only itself. A field that does
 * not parse takes its default; in a list or a table (bed maps, calibration cuts, hotkeys) only the
 * bad entries go. `dropped` says what; `'all'`: the content is no settings object.
 * Doc: docs/conventions/ui.md#settings
 */
export function readSettings(raw: unknown): {
  readonly settings: AppSettings
  readonly dropped: readonly DroppedSetting[] | 'all'
} {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { settings: DEFAULT_SETTINGS, dropped: 'all' }
  const kept: Record<string, unknown> = {}
  const dropped: DroppedSetting[] = []
  for (const field of Object.keys(fields) as (keyof typeof fields)[]) {
    const value = (raw as Record<string, unknown>)[field]
    if (value === undefined) continue
    const read = salvage(fields[field], value)
    if (read === undefined) dropped.push({ field })
    else {
      kept[field] = read.value
      if (read.lost > 0) dropped.push({ field, entries: read.lost })
    }
  }
  return { settings: AppSettingsSchema.parse(kept), dropped }
}

export const DEFAULT_SETTINGS: AppSettings = AppSettingsSchema.parse({})

/**
 * Applies a validated patch: plain fields replace, `panelSizes` merges by panel, and `sidePanels`, `jogFeed`,
 * `cuttingJogFeed`, `jogStep`,
 * `inspectorGroups`, `inspectorTabs`, `homingRepeatability`, `calibration`, `surfaceMaps`,
 * `bedMaps`, `quickSlots` and `dockLayouts` merge by key (a null `surfaceMaps` or `bedMaps` entry removes that map).
 */
export function mergeSettings(
  current: AppSettings,
  patch: z.output<typeof AppSettingsPatchSchema>,
): AppSettings {
  return {
    theme: patch.theme ?? current.theme,
    reduceMotion: patch.reduceMotion ?? current.reduceMotion,
    showWhy: patch.showWhy ?? current.showWhy,
    allowLocalAgents: patch.allowLocalAgents ?? current.allowLocalAgents,
    panelSizes: {
      ...current.panelSizes,
      ...Object.fromEntries(
        Object.entries(patch.panelSizes ?? {}).map(([group, sizes]) => [
          group,
          { ...current.panelSizes[group], ...sizes },
        ]),
      ),
    },
    defaultAnchor: patch.defaultAnchor ?? current.defaultAnchor,
    libraryUnits: patch.libraryUnits ?? current.libraryUnits,
    libraryGroups: { ...current.libraryGroups, ...(patch.libraryGroups ?? {}) },
    snapGrid: patch.snapGrid ?? current.snapGrid,
    autoApplyDelay: patch.autoApplyDelay ?? current.autoApplyDelay,
    sidePanels: { ...current.sidePanels, ...(patch.sidePanels ?? {}) },
    lastMachine: patch.lastMachine === undefined ? current.lastMachine : patch.lastMachine,
    lastStock: patch.lastStock === undefined ? current.lastStock : patch.lastStock,
    jogKeys: patch.jogKeys ?? current.jogKeys,
    hotkeys: patch.hotkeys ?? current.hotkeys,
    customJogKeys: patch.customJogKeys ?? current.customJogKeys,
    skipHomeConfirm: patch.skipHomeConfirm ?? current.skipHomeConfirm,
    autoReconnect: patch.autoReconnect ?? current.autoReconnect,
    advancedUser: patch.advancedUser ?? current.advancedUser,
    experimental: patch.experimental ?? current.experimental,
    storedWorkZeroUnhomed: patch.storedWorkZeroUnhomed ?? current.storedWorkZeroUnhomed,
    holdSpindleStop: patch.holdSpindleStop ?? current.holdSpindleStop,
    probeToneMuted: patch.probeToneMuted ?? current.probeToneMuted,
    limitBackOff: patch.limitBackOff ?? current.limitBackOff,
    jogFeed: { ...current.jogFeed, ...(patch.jogFeed ?? {}) },
    cuttingJogFeed: { ...current.cuttingJogFeed, ...(patch.cuttingJogFeed ?? {}) },
    jogStep: { ...current.jogStep, ...(patch.jogStep ?? {}) },
    inspectorGroups: { ...current.inspectorGroups, ...(patch.inspectorGroups ?? {}) },
    showPlanes: patch.showPlanes ?? current.showPlanes,
    turnToSide: patch.turnToSide ?? current.turnToSide,
    inspectorTabs: { ...current.inspectorTabs, ...(patch.inspectorTabs ?? {}) },
    infoChoices: patch.infoChoices ?? current.infoChoices,
    homingRepeatability: {
      ...current.homingRepeatability,
      ...(patch.homingRepeatability ?? {}),
    },
    calibration: { ...current.calibration, ...(patch.calibration ?? {}) },
    surfaceMaps: Object.fromEntries(
      Object.entries({ ...current.surfaceMaps, ...(patch.surfaceMaps ?? {}) }).filter(
        ([, v]) => v !== null,
      ),
    ),
    surfaceMapMaxRange: patch.surfaceMapMaxRange ?? current.surfaceMapMaxRange,
    bedMaps: Object.fromEntries(
      Object.entries({ ...current.bedMaps, ...(patch.bedMaps ?? {}) }).filter(
        ([, v]) => v !== null,
      ),
    ),
    bedMapMaxAge: patch.bedMapMaxAge ?? current.bedMapMaxAge,
    quickSlots: { ...current.quickSlots, ...(patch.quickSlots ?? {}) },
    quickSlotFrame: patch.quickSlotFrame ?? current.quickSlotFrame,
    dockLayouts: { ...current.dockLayouts, ...(patch.dockLayouts ?? {}) },
    simQuality: patch.simQuality ?? current.simQuality,
    simPractice: patch.simPractice ?? current.simPractice,
  }
}
