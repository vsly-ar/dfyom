// User-facing strings of the library forms: the Library window (tabs, lists, item editor, its
// prompts) and the quick "New tool" and "New machine" dialogs, which share the form components.
// Field names follow docs/architecture/library.md (ISO 13399 symbols in the drawing); terms from
// docs/glossary.md. Doc: docs/conventions/ui-library-window.md, docs/conventions/ui.md#plan-mode-task-37,
// #internationalization
import type { LibraryTabKind, MaterialClass } from '../../../core/library/item'
import {
  FLATNESS_UNKNOWN,
  type StockFlatness,
  type StockForm,
  type StockShape,
} from '../../../core/library/stock.dto'
import type { UnitSystem } from '../../../core/project/document'
import type { SkipRule } from '../../../core/library/grbl-import'
import type { HolderLength } from '../../../core/library/holder'
import type { HolderPresetId } from '../../../core/library/holder.dto'
import type {
  FeedsLevel,
  HomingCorner,
  ProbeKind,
  Rigidity,
} from '../../../core/library/machine.dto'
import type { BrushWire, ToolMaterial, ToolType } from '../../../core/library/tool.dto'
import type { HelpTip } from '../ui/info/help-tip'
import type { BaseType, SurfaceType, WorkholdingType } from '../../../core/library/workholding.dto'

const classes = {
  softwood: 'Softwood',
  hardwood: 'Hardwood',
  sheetGood: 'Sheet good',
  plastic: 'Plastic',
  aluminum: 'Aluminium',
  brass: 'Brass',
  steel: 'Steel',
  other: 'Other',
} satisfies Record<MaterialClass, string>

const AXES = ['x', 'y', 'z'] as const

/** One tip per axis field (`travel.x` … `travel.z`), its GRBL setting `first + axis`. */
const axisTips = (
  field: string,
  first: number,
  article: string,
  t: (axis: 'X' | 'Y' | 'Z') => Omit<HelpTip, 'grbl' | 'more'>,
): Record<string, HelpTip> =>
  Object.fromEntries(
    AXES.map((a, i) => [
      `${field}.${a}`,
      { ...t(a.toUpperCase() as 'X' | 'Y' | 'Z'), grbl: first + i, more: { article } },
    ]),
  )

const probeTip = (anchor: string, t: Omit<HelpTip, 'more'>): HelpTip => ({
  ...t,
  more: { article: 'probe-settings', anchor },
})

/**
 * DF229 HL2: the machine form's help tips by field path (`travel.x`, `probe.kind`); the plain
 * explanation is each `more` article (src/core/help/articles). Typical values: a 3020-class
 * router (screws, 300 × 200 mm) and a Shapeoko-class router (belts, trim router), orientation
 * only (docs/plans/proposal-help-tips.md#3-library-machine-page-every-field).
 */
const machineTips: Readonly<Record<string, HelpTip>> = {
  rigidity: {
    what: 'How stiff frame and drives are; the [[feed-rate|feeds]] calculator cuts shallower and slower on a lighter class.',
    why: 'If unsure, pick one class lower.',
    typical: 'Hobby router (3020 with ball screws, Shapeoko) · Aluminium extrusion (2020 builds)',
    more: { article: 'machine-rigidity' },
  },
  feedsLevel: {
    what: 'How hard plans use the rigidity: shallower and narrower cuts, or deeper and wider.',
    why: 'A pass can take its own; no level thins the chip.',
    typical: 'Normal · Conservative for a new machine or unattended runs',
    unset: 'Normal',
    more: { article: 'feeds-level' },
  },
  ...axisTips('travel', 130, 'travel', (a) => ({
    what: `How far ${a} moves end to end; plans check that stock and toolpaths fit inside it.`,
    why: 'GRBL’s value is real only with [[soft-limits|soft limits]]; else jog and measure.',
    typical:
      a === 'X'
        ? '300 mm (3020) · 400–425 mm (Shapeoko 3)'
        : a === 'Y'
          ? '200 mm (3020) · 400–425 mm (Shapeoko 3)'
          : '50–60 mm (3020) · ≈ 75 mm (Shapeoko 3)',
  })),
  noseToTable: {
    what: 'With Z homed, from the collet nut face down to the table: checks that tool and stock fit under the spindle.',
    why: 'Measure it with a ruler.',
    typical: 'A little more than the Z travel',
    unset: 'no Z headroom check',
    more: { article: 'spindle-nose' },
  },
  spoilboardThickness: {
    what: 'The sacrificial [[spoilboard]] the stock sits on; it counts in the Z headroom check.',
    typical: '6–19 mm MDF · 0 mm when the stock sits on the table',
    unset: 'checked as 0 mm',
    more: { article: 'spoilboard' },
  },
  probePlateSize: {
    what: 'The widest side of the [[touch-plate|touch plate]]; touch-off spots keep this much room on the stock.',
    typical: '20–60 mm',
    unset: 'no room kept',
    more: { article: 'touch-plate', anchor: 'size' },
  },
  probePlateThickness: {
    what: 'The plate’s thickness, printed on it or measured; Probe Z subtracts it to put Z0 on the stock top.',
    why: 'Without it, Run offers no Probe Z.',
    typical: '1.6 mm (circuit-board plate) · 10–20 mm (aluminium block)',
    more: { article: 'touch-plate', anchor: 'thickness' },
  },
  'probe.kind': probeTip('probe-kind', {
    what: 'What touches off: a Z plate, a corner plate for X, Y and Z, the bit on the stock, or a 3D [[probe]].',
    why: 'Run offers the probing steps that fit it.',
    typical: 'Z touch plate on most hobby kits',
  }),
  'probe.wallOffsetX': probeTip('plate-wall-x-and-y', {
    what: 'Corner plate: how far the wall the bit touches sits out from the stock edge, usually its thickness.',
    why: 'Run needs it to find X and Y with the plate.',
    typical: '5–15 mm, from the plate’s manual',
  }),
  'probe.wallOffsetY': probeTip('plate-wall-x-and-y', {
    what: 'Corner plate: the same distance for the wall the bit touches along Y.',
    typical: '5–15 mm, from the plate’s manual',
  }),
  'probe.tipDiameter': probeTip('ball-diameter', {
    what: 'The 3D probe’s stylus ball; edge results are corrected by its radius.',
    typical: '1–4 mm, often 2 mm',
  }),
  'probe.fastFeed': probeTip('seek-feed', {
    what: 'Speed of the first, searching move toward the plate or stock.',
    why: 'Fast enough not to wait, slow enough to stop before pressing hard.',
    typical: '100–200 mm/min',
    unset: '100 mm/min',
  }),
  'probe.slowFeed': probeTip('slow-feed', {
    what: 'Speed of the second, measuring touch; slower gives a more repeatable zero.',
    typical: '10–25 mm/min',
    unset: '20 mm/min',
  }),
  'probe.retract': probeTip('back-off', {
    what: 'How far the bit backs off after a touch, before the slow touch and between moves.',
    typical: '1–3 mm',
    unset: '2 mm',
  }),
  'probe.carriage3d': probeTip('3d-probe-on-the-z-carriage', {
    what: 'A 3D probe beside the spindle that shares the probe input; its tip may hang below the bit.',
    why: 'Run asks you to lift or remove it before probing with the plate.',
    typical: 'Off',
  }),
  homingCorner: {
    what: 'The corner X and Y drive to when [[homing]], where the [[limit-switch|switches]] sit; Z always homes up.',
    why: 'Must match GRBL, or the 3D view and travel checks are mirrored.',
    typical: 'Back right on most GRBL machines (GRBL default)',
    grbl: 23,
    more: { article: 'homing-corner' },
  },
  pullOff: {
    what: '[[homing|Homing]] backs off this far to release the [[limit-switch|limit switch]]; machine zero ends there.',
    why: 'Too small: homing fails.',
    typical: '1–3 mm',
    unset: '1 mm (GRBL default)',
    grbl: 27,
    more: { article: 'pull-off' },
  },
  softLimits: {
    what: 'GRBL alarms before a move past the [[travel]]; needs [[homing]] ($22).',
    why: 'DFYOM also refuses jogs and programs outside the travel.',
    typical: 'On with homing switches',
    unset: 'assumed on',
    grbl: 20,
    more: { article: 'soft-limits' },
  },
  'toolChange.z': {
    what: '[[machine-coordinates|Machine]] Z (G53) the spindle rises to at each tool change; 0 is the Z switch, lower is negative.',
    why: 'Never below the clearance height.',
    unset: 'top of Z less the pull-off',
    more: { article: 'tool-change', anchor: 'tool-change-position' },
  },
  'toolChange.x': {
    what: 'Machine X (G53) where the spindle waits at a tool change, set with Y.',
    typical: 'Front centre of the table, where you reach the collet',
    unset: 'above the touch-off spot',
    more: { article: 'tool-change', anchor: 'tool-change-position' },
  },
  'toolChange.y': {
    what: 'Machine Y (G53) where the spindle waits at a tool change, set with X.',
    typical: 'Front of the table',
    unset: 'above the touch-off spot',
    more: { article: 'tool-change', anchor: 'tool-change-position' },
  },
  toolSetter: {
    what: 'Where the plate lies as a [[tool-setter|tool setter]], off the stock; tool changes re-zero Z on it.',
    why: 'Fix it there (a shallow pocket, tape): it must not move during a setup.',
    typical: 'A table corner outside the stock',
    more: { article: 'tool-setter' },
  },
  'toolSetter.x': {
    what: 'Machine X (G53) of the tool setter’s centre, set with Y.',
    why: 'In Run, Use current position fills both.',
    unset: 'no tool setter',
    more: { article: 'tool-setter' },
  },
  'toolSetter.y': {
    what: 'Machine Y (G53) of the tool setter’s centre, set with X.',
    unset: 'no tool setter',
    more: { article: 'tool-setter' },
  },
  controller: {
    what: 'GRBL 1.1 and compatible firmware: how DFYOM writes gCode and talks to the machine.',
    more: { article: 'grbl' },
  },
  toolChanger: {
    what: 'The program stops (M0) at each tool change; you swap the bit, re-zero Z and continue.',
    more: { article: 'tool-change' },
  },
  programUnits: {
    what: 'Units of the exported program: mm (G21) or inch (G20); GRBL’s settings are always mm.',
    typical: 'mm, unless your sender needs inch',
    more: { article: 'gcode-units' },
  },
  ...axisTips('maxFeedRate', 110, 'max-rate', (a) => ({
    what: `Fastest ${a} move, also for [[g0|G0]] rapids.`,
    why: 'Plans flag a [[feed-rate|feed]] above it; run-time estimates follow it.',
    typical:
      a === 'Z'
        ? '500–1000 mm/min (3020) · lower than X and Y'
        : '1500–3000 mm/min (3020) · ≈ 5000 mm/min (Shapeoko)',
  })),
  ...axisTips('acceleration', 120, 'acceleration', (a) => ({
    what: `How quickly ${a} speeds up and slows down.`,
    why: 'Used for time estimates and the virtual machine, the way GRBL plans moves. All three axes or none.',
    typical: '100–500 mm/s², Z often lower · GRBL’s 10 mm/s² is a placeholder',
    unset: '200 mm/s² (Z 100) assumed',
  })),
  junctionDeviation: {
    what: 'How far GRBL may round the corner between two moves to keep its speed.',
    why: 'Larger: faster, softer corners. Run-time estimates use it.',
    typical: '0.005–0.02 mm',
    unset: '0.010 mm (GRBL default)',
    grbl: 11,
    more: { article: 'junction-deviation' },
  },
  arcTolerance: {
    what: 'How far the straight pieces GRBL cuts [[g2-g3|arcs]] with may stray from the true arc.',
    why: 'The default suits wood, plastics and aluminium.',
    typical: '0.002 mm, rarely changed',
    unset: '0.002 mm (GRBL default)',
    grbl: 12,
    more: { article: 'arc-tolerance' },
  },
  ...axisTips('stepsPerMm', 100, 'steps-per-mm', (a) => ({
    what: `Motor steps that move ${a} 1 mm, from the motor, [[microstepping]] and the screw or belt.`,
    why: 'Not used for cutting: kept so a [[settings-dump|$$]] import notices a reset controller.',
    typical: '320 steps/mm (5 mm screw, 8 microsteps) · 40 steps/mm (GT2 belt)',
    unset: 'not compared',
  })),
  'spindle.control': {
    what: 'Manual dial: you set the speed on the router. By gCode: the controller sets it from the program (M3 S…).',
    typical: 'Manual dial (trim router) · By gCode (DC or VFD spindle)',
    more: { article: 'spindle-control' },
  },
  'spindle.maxSpeed': {
    what: 'The fastest the spindle turns; feeds and speeds stay below it.',
    why: 'By gCode, GRBL clips a higher S, so plans flag one.',
    typical: '12,000 rpm (500 W DC) · 24,000 rpm (VFD) · 30,000 rpm (trim router)',
    grbl: 30,
    more: { article: 'spindle-speed', anchor: 'max-spindle-speed' },
  },
  // DF1600: a trim router is the machine that needs it; empty reads as "no limit" in the calculator
  'spindle.minSpeed': {
    what: 'The slowest speed the spindle runs reliably: suggested speeds and the S word never go below it.',
    why: 'Fill it in for a trim router, which cannot turn slowly.',
    typical: '10,000 rpm (trim router; some 16,000) · 6000–8000 (VFD) · 2000–3000 (DC)',
    unset: 'no limit, no warning',
    grbl: 31,
    more: { article: 'spindle-speed', anchor: 'min-spindle-speed' },
  },
  'spindle.controllerMinSpeed': {
    what: 'The S GRBL maps to the lowest [[pwm|PWM]] output, only when your speed controller uses another range.',
    why: 'DFYOM then writes S for that range.',
    typical: 'Empty in most cases',
    unset: 'the min spindle speed',
    grbl: 31,
    more: { article: 'pwm', anchor: 'controller-range' },
  },
  'spindle.controllerMaxSpeed': {
    what: 'The S GRBL maps to full [[pwm|PWM]] output, only when your speed controller uses another range.',
    why: 'DFYOM then writes S for that range.',
    typical: 'Empty in most cases',
    unset: 'the max spindle speed',
    grbl: 30,
    more: { article: 'pwm', anchor: 'controller-range' },
  },
  'spindle.power': {
    what: 'Rated spindle power; the feeds calculator lowers the depth, then the feed, when a cut needs more.',
    typical: '300–500 W DC (3020) · 710 W trim router (Shapeoko) · 1.5–2.2 kW VFD',
    unset: 'no power check',
    more: { article: 'spindle-power' },
  },
}

/**
 * DF229 HL3: the tool form's help tips by field (`diameter`, `fluteCount`; a tapered ball end
 * mill's tip and large end as `ballTip`, `largeEnd`). Typical values: hobby router cutters (1/8″,
 * 6 mm, 1/4″ shanks), orientation only (docs/plans/proposal-help-tips.md#4-slices).
 */
const toolTips = {
  type: {
    what: 'The cutter’s shape: it picks the sizes shown and which operations and toolpaths fit it.',
    why: 'A V-bit is a chamfer mill.',
    typical: 'Flat end mill (profiles, pockets) · V-bit (engraving, chamfers)',
    more: { article: 'tool-type' },
  },
  diameter: {
    what: 'Cutting diameter ([[tool-diameter|DC]]): toolpaths offset by half of it; it is the smallest inside corner.',
    why: 'Measure the flutes, not the shank.',
    typical: '3.175 mm (1/8″) · 6 mm · 6.35 mm (1/4″)',
    more: { article: 'tool-diameter' },
  },
  cornerRadius: {
    what: 'The bull nose’s corner fillet ([[corner-radius|RE]]); floors keep it where they meet the walls.',
    typical: '0.25–1 mm on 3–6 mm cutters',
    more: { article: 'corner-radius' },
  },
  roundingRadius: {
    what: 'The concave radius it forms: the fillet it rounds an edge to in one pass.',
    why: 'A fillet takes the corner rounding end mill of its radius.',
    typical: 'R 1 · R 2 · R 3 mm (1/16″, 1/8″)',
    more: { article: 'library-tool', anchor: 'corner-rounding-end-mill' },
  },
  pilot: {
    what: 'The flat or bearing below the radius; it rides in the air beside the edge.',
    unset: 'none (0 mm)',
    more: { article: 'library-tool', anchor: 'corner-rounding-end-mill' },
  },
  angle: {
    what: 'Full angle between the two cutting edges ([[v-angle|V angle]]); it must match a chamfer’s angle.',
    why: 'A 90° V-bit is a 90° chamfer mill.',
    typical: '90° or 60° (chamfers, signs) · 10–30° (fine engraving)',
    more: { article: 'v-angle' },
  },
  tipDiameter: {
    what: 'Width of the flat at the V-bit’s point; it cannot cut narrower than this.',
    typical: '0 mm (pointed) · 0.1–0.5 mm (engraving bits)',
    unset: 'pointed (0 mm)',
    more: { article: 'v-angle', anchor: 'tip-diameter' },
  },
  fluteLength: {
    what: 'Length of the cutting edges ([[flute-length|LCF]]); plans flag a cut deeper than it.',
    typical: '2–4 × the diameter: 12–22 mm on a 6 mm cutter',
    more: { article: 'flute-length' },
  },
  maxStickout: {
    what: 'The farthest the tool may hang out of the [[er-collet|collet]]; a plan may set its own [[stickout]].',
    why: 'The rest of the shank is what the collet grips.',
    typical: 'OAL − 3 × shank Ø: 42 mm on a 60 mm long 6 mm cutter',
    unset: 'computed; plans still use the flute length',
    more: { article: 'stickout', anchor: 'max-and-min' },
  },
  minStickout: {
    what: 'The farthest in the tool goes: its shank at the end of the bore ([[collet-depth|collet depth]]) or its flutes at the nut.',
    typical: 'The larger of flute length + 1 mm and OAL − collet depth',
    unset: 'computed from the collet depth',
    more: { article: 'stickout', anchor: 'max-and-min' },
  },
  shankDiameter: {
    what: 'The plain part held in the [[er-collet|collet]] ([[shank-diameter|DMM]]); plans check it fits the holder.',
    typical: '3.175 mm (1/8″) · 6 mm · 6.35 mm (1/4″)',
    unset: 'the cutting diameter',
    more: { article: 'shank-diameter' },
  },
  bristleLength: {
    what: 'The free length of the bristles, from the ferrule to their tips: how far the brush may be pressed counts from it.',
    typical: '10–25 mm on a 12 mm end brush',
    more: { article: 'library-tool', anchor: 'brush' },
  },
  wire: {
    what: 'What the bristles are: carbon steel leaves specks in aluminium and stainless that rust.',
    typical: 'Stainless (aluminium) · brass (soft metal)',
    unset: 'no material warning',
    more: { article: 'library-tool', anchor: 'brush' },
  },
  wireDiameter: {
    what: 'The thickness of one wire: twice as thick is sixteen times as stiff, so it sets the estimated force.',
    typical: '0.1–0.3 mm',
    unset: 'the force is estimated for 0.15 mm',
    more: { article: 'library-tool', anchor: 'brush' },
  },
  maxSpeed: {
    what: 'The fastest the maker lets it turn: past it wires fly off. A finish never turns it faster.',
    unset: 'the brush runs with the spindle off only',
    more: { article: 'library-tool', anchor: 'brush' },
  },
  fluteCount: {
    what: 'Number of cutting edges: feed = [[chip-load|chip load]] × flutes × rpm.',
    why: 'More flutes need a faster feed, or the chips get thinner.',
    typical: '2 (wood, sheet goods) · 1 (plastics, aluminium on a router) · 3–4 (metal)',
    more: { article: 'flute-count' },
  },
  pointAngle: {
    what: 'Included angle of the drill’s conical tip ([[point-angle|SIG]]); through holes go deeper by the cone.',
    typical: '118° (general) · 135° (hard metal)',
    more: { article: 'point-angle' },
  },
  overallLength: {
    what: 'The whole tool, shank included ([[overall-length|OAL]]); the max and min [[stickout]] count from it.',
    typical: '38–75 mm on 3–6 mm cutters',
    more: { article: 'overall-length' },
  },
  toolMaterial: {
    what: '[[tool-material|Carbide]], HSS or other; the [[feed-rate|feeds]] calculator has data for carbide end mills.',
    typical: 'Carbide for wood, plastics and aluminium',
    more: { article: 'tool-material' },
  },
  coating: {
    what: 'Shown in lists only; the feeds calculator does not use it.',
    typical: 'Uncoated (wood) · ZrN or DLC (aluminium) · TiAlN (steel)',
    more: { article: 'tool-material', anchor: 'coating' },
  },
  taperAngle: {
    what: 'Angle of one side to the axis, as vendors quote it: half the [[v-angle|included angle]].',
    typical: '1–10° per side (3.6° per side = 7.2° included)',
    more: { article: 'tapered-ball-end-mill', anchor: 'taper-angle' },
  },
  ballTip: {
    what: 'Diameter of the ball at the point: the finest detail it carves.',
    typical: '0.25–1 mm (R 0.125–0.5 mm)',
    more: { article: 'tapered-ball-end-mill', anchor: 'tip-diameter' },
  },
  largeEnd: {
    what: 'Where the cone ends: the largest cutting diameter; it follows the shank while both are equal.',
    typical: '3.175 mm or 6.35 mm, usually the shank',
    more: { article: 'tapered-ball-end-mill', anchor: 'large-end' },
  },
  // DF860: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860
  maxFeedRate: {
    what: 'The fastest [[feed-rate|feed]] this tool ever runs: presets, entered feeds and faster stretches stop here.',
    why: 'For a long or fragile cutter.',
    typical: '500 mm/min (an extra-long 1/4″)',
    unset: 'no cap: the machine’s max feed',
    more: { article: 'feed-rate' },
  },
  maxPlungeRate: {
    what: 'The fastest plunge and drilling feed of this tool, whatever a preset or plan says.',
    typical: '200 mm/min (an extra-long 1/4″)',
    unset: 'no cap: the max feed, then the machine’s Z max',
    more: { article: 'plunge-rate' },
  },
} satisfies Record<string, HelpTip>

/** DF229 HL3: a cutting preset's cells and group (`PresetTable`), by column. */
const presetTips = {
  group: {
    what: 'Feeds and speeds per [[material-class|material class]]; a plan picks the one for its stock.',
    unset: 'the feeds calculator',
    more: { article: 'cutting-presets' },
  },
  materialClass: {
    what: 'The stock class this preset is for; a plan uses it when its stock has this class.',
    typical: 'One preset per class you cut',
    unset: 'Any material',
    more: { article: 'material-class' },
  },
  chipLoad: {
    what: 'Feed per tooth, worked out: feed ÷ (rpm × flutes); too low rubs and burns, too high breaks tools.',
    typical: '0.08–0.18 mm (wood, 3–6 mm) · up to 0.025 mm (aluminium)',
    more: { article: 'chip-load' },
  },
  spindleSpeed: {
    what: '[[spindle-speed|Spindle speed]] in rpm, the S word; a plan keeps it in the machine’s range.',
    typical: '16,000–24,000 rpm on a router spindle',
    more: { article: 'spindle-speed' },
  },
  feedRate: {
    what: 'Cutting [[feed-rate|feed]] along the toolpath, the F word; with rpm and flutes it sets the chip load.',
    typical: '800–2000 mm/min (wood, 6 mm) · 300–800 mm/min (aluminium)',
    more: { article: 'feed-rate' },
  },
  plungeRate: {
    what: 'Feed straight down into the stock; slower than the feed, as a drill-like cut clears chips poorly.',
    typical: '30–50 % of the feed rate',
    more: { article: 'plunge-rate' },
  },
  stepdown: {
    what: 'Depth per pass ([[stepdown|DOC]]); a deeper cut takes several passes of this depth.',
    typical: '0.5–1 × D (wood) · 0.1–0.25 × D (aluminium): 1–3 mm on 6 mm',
    unset: 'the feeds calculator’s',
    more: { article: 'stepdown' },
  },
  stepover: {
    what: 'Width of each pass ([[stepover|WOC]]) when pockets and facings clear an area.',
    typical: '40–50 % of the diameter (roughing) · 10–20 % (finishing)',
    unset: 'the feeds calculator’s',
    more: { article: 'stepover' },
  },
  recommended: {
    what: 'Follows the feeds calculator for this tool and material, for no particular machine.',
    why: 'In a plan, adapted down to its machine; editing a value unticks it.',
    more: { article: 'cutting-presets', anchor: 'recommended' },
  },
} satisfies Record<string, HelpTip>

/** DF229 HL3: the collet nut group (machine Spindle tab and a tool's own holder), by field. */
const holderTips = {
  preset: {
    what: 'The [[er-collet|collet]] nut and spindle body above it; plans check both against clamps.',
    why: 'Pick your collet system, then measure yours.',
    typical: 'ER11 (300–500 W) · ER20 (1.5–2.2 kW) · 1/4″ trim router',
    unset: 'None: not checked',
    more: { article: 'tool-holder' },
  },
  toolPreset: {
    what: 'Only for a tool in its own holder (an extension, a reducing collet): replaces the machine’s nut and body.',
    unset: 'the machine’s holder',
    more: { article: 'tool-holder', anchor: 'a-tool-in-its-own-holder' },
  },
  nutDiameter: {
    what: 'Across the hex or round nut at its widest point.',
    typical: '16–19 mm (ER11) · 22–32 mm (ER16) · 28–35 mm (ER20)',
    more: { article: 'tool-holder', anchor: 'sizes' },
  },
  nutLength: {
    what: 'From the nut face, where [[stickout]] is measured, up to the spindle body.',
    typical: '11–12 mm (ER11) · 17–18 mm (ER16) · 19–20 mm (ER20)',
    more: { article: 'tool-holder', anchor: 'sizes' },
  },
  bodyDiameter: {
    what: 'The spindle or router body above the nut; at least the nut diameter.',
    typical: '52 mm (300–500 W) · 65 mm (trim router) · 80 mm (2.2 kW)',
    more: { article: 'tool-holder', anchor: 'sizes' },
  },
  maxShank: {
    what: 'The largest [[shank-diameter|shank]] the collet takes; plans flag a tool with a thicker one.',
    typical: '7 mm (ER11) · 10 mm (ER16) · 13 mm (ER20) · 6.35 mm (1/4″ router)',
    unset: 'not checked',
    more: { article: 'tool-holder', anchor: 'sizes' },
  },
  colletDepth: {
    what: 'How far a shank goes in from the nut face before it stops; gives a tool’s min [[stickout]].',
    why: 'Nut loose, push a long shank in, mark it at the nut and measure.',
    unset: 'no min stickout is computed from it',
    more: { article: 'collet-depth' },
  },
} satisfies Record<string, HelpTip>

/** DF229 HL3: the Bed holes group (machine tab), by field. */
const bedTips = {
  group: {
    what: 'The bolt holes in the bed or [[spoilboard]], from the travel’s left and front ends to each centre.',
    why: 'Plan places stock, bolts and tiles by them.',
    more: { article: 'bed-holes' },
  },
  firstX: {
    what: 'The grid’s front-left hole centre along X, from the X travel’s left end.',
    typical: 'Measured in Run with a pointer (Grid 1)',
    more: { article: 'bed-holes', anchor: 'first-hole' },
  },
  firstY: {
    what: 'The grid’s front-left hole centre along Y, from the Y travel’s front end.',
    typical: 'Measured in Run with a pointer (Grid 1)',
    more: { article: 'bed-holes', anchor: 'first-hole' },
  },
  pitchX: {
    what: 'Centre to centre between neighbouring holes along X; a staggered pattern is a second grid.',
    typical: '40–100 mm',
    more: { article: 'bed-holes', anchor: 'pitch' },
  },
  pitchY: {
    what: 'Centre to centre between neighbouring holes along Y.',
    typical: '40–100 mm',
    more: { article: 'bed-holes', anchor: 'pitch' },
  },
  columns: {
    what: 'Number of holes along X in this grid.',
    typical: '3–10 on a 300 mm bed',
    more: { article: 'bed-holes', anchor: 'columns-and-rows' },
  },
  rows: {
    what: 'Number of holes along Y in this grid.',
    typical: '2–6 on a 200 mm bed',
    more: { article: 'bed-holes', anchor: 'columns-and-rows' },
  },
  extra: {
    what: 'Holes outside any grid, pasted as X, Y lines or read from a CSV file.',
    more: { article: 'bed-holes', anchor: 'extra-holes' },
  },
  omit: {
    what: 'Grid holes that do not exist (under a rail, a broken insert): their labels, or click them in the preview.',
    typical: 'A3, B3',
    unset: 'every grid hole exists',
    more: { article: 'bed-holes', anchor: 'left-out-holes' },
  },
  holeDiameter: {
    what: 'The holes’ diameter, drawn in the preview and in Plan; with flush inserts, their outside.',
    typical: '6–8 mm (M6, M8) · 10–12 mm (inserts)',
    more: { article: 'bed-holes', anchor: 'hole-diameter-and-thread' },
  },
  thread: {
    what: 'The holes’ thread, shown in Plan’s setup summary only.',
    typical: 'M6 · M8 · 1/4-20',
    more: { article: 'bed-holes', anchor: 'hole-diameter-and-thread' },
  },
  inserts: {
    what: 'Metal [[threaded-insert|threaded inserts]] flush with the spoilboard top: a breakthrough over one warns in Plan.',
    typical: 'On for M6 or M8 inserts in MDF',
    more: { article: 'threaded-insert' },
  },
  boltHead: {
    what: 'The bolt you use in the holes, washer included; a bed bolt is an obstacle this wide.',
    typical: '12–18 mm (M6, M8 with washer)',
    more: { article: 'bed-holes', anchor: 'bolt' },
  },
  boltHeight: {
    what: 'Head height above the bed, washer included; toolpaths and lifts keep clear of it.',
    typical: '4–8 mm',
    more: { article: 'bed-holes', anchor: 'bolt' },
  },
} satisfies Record<string, HelpTip>

/**
 * DF96, DF1530: a block's automatic name, its material class (not Other) and material, then its
 * size: "Aluminium 6061-T6 100 × 60 × 20"; the class is left out when the material starts with it
 * ("Hardwood" class, "Hardwood oak"), "Block" when both say nothing.
 */
function stockName(classLabel: string, cls: string, material: string, summary: string): string {
  const name = material.trim()
  const withClass =
    cls === 'other' || name.toLowerCase().startsWith(classLabel.toLowerCase())
      ? name
      : `${classLabel} ${name}`.trim()
  return `${withClass === '' ? 'Block' : withClass} ${summary}`
}

/** DF229 HL3: the stock form's help tips, by field. */
const stockTips = {
  shape: {
    what: 'The blank’s geometry: a rectangular block, or a round bar lying along X.',
    why: 'A round bar can be designed and simulated, not exported or run yet.',
    typical: 'Block',
    more: { article: 'stock', anchor: 'shape' },
  },
  form: {
    what: 'What the piece is called: a label to find, group and name stock by.',
    why: 'It cuts nothing differently and is kept in the library only.',
    unset: 'Suggested: follows the sizes and the material',
    more: { article: 'stock', anchor: 'form' },
  },
  length: {
    what: 'Size along X; facing covers it, and profiles and holes must lie inside it.',
    typical: 'Up to 300 mm on a 3020-class bed',
    more: { article: 'stock', anchor: 'size' },
  },
  width: {
    what: 'Size along Y, measured across the blank.',
    typical: 'Up to 200 mm on a 3020-class bed',
    more: { article: 'stock', anchor: 'size' },
  },
  thickness: {
    what: 'Height along Z: the facing amount and the depth of through cuts.',
    why: 'Its tolerance is the real variation (18 ±0.3 mm plywood).',
    typical: '3–19 mm sheet · 6 mm (1/4″) plastic',
    more: { article: 'stock', anchor: 'thickness-and-tolerance' },
  },
  diameter: {
    what: 'The bar’s diameter, across Y and Z; its axis lies along X.',
    more: { article: 'stock', anchor: 'shape' },
  },
  materialName: {
    what: 'The name shown in plans and setup sheets, as you buy it.',
    typical: 'Birch plywood · 6061-T6 · cast acrylic',
    more: { article: 'stock', anchor: 'material' },
  },
  materialClass: {
    what: 'The group the [[feed-rate|feeds]] calculator and [[cutting-presets|presets]] key on.',
    typical: 'Plywood and MDF: Sheet good · Acrylic: Plastic',
    more: { article: 'material-class' },
  },
  flatness: {
    what: 'How flat the raw top and bottom are, measured on the piece.',
    why: 'From 0.2 mm (0.008″) on, tools after a facing touch off Z on its floor, not the raw top.',
    unset: 'Not known: Plan and Run say nothing of it',
    more: { article: 'stock', anchor: 'flatness' },
  },
} satisfies Record<string, HelpTip>

/** DF1132: a flatness in the project's units: "0.2 mm", `0.008"` (three decimals of an inch). */
export const flatnessLength = (mm: number, units: UnitSystem): string =>
  units === 'inch' ? `${Number((mm / 25.4).toFixed(3))}"` : `${mm} mm`

/** DF229 HL3: the workholding form's help tips, by field (`blockLength` for a block's length). */
const workholdingTips = {
  type: {
    what: 'The kind of device, fixed per item: it picks the sizes and how Plan places it.',
    more: { article: 'library-workholding' },
  },
  width: {
    what: 'Width of the [[toe-clamp|toe clamp]]’s strap, across the stock edge it holds.',
    typical: '20–30 mm',
    more: { article: 'toe-clamp' },
  },
  length: {
    what: 'From the stud to the toe; the reach onto the stock is this less the grip.',
    typical: '50–100 mm',
    more: { article: 'toe-clamp' },
  },
  top: {
    what: 'The clamp’s highest point above the stock top; toolpaths and lifts keep clear of it.',
    typical: '15–30 mm',
    more: { article: 'toe-clamp', anchor: 'top-and-grip' },
  },
  gripMin: {
    what: 'Least distance the toe reaches onto the stock; Plan warns outside the grip range.',
    typical: '5–10 mm',
    unset: 'any grip',
    more: { article: 'toe-clamp', anchor: 'top-and-grip' },
  },
  gripMax: {
    what: 'Most distance the toe reaches onto the stock.',
    typical: '15–25 mm',
    unset: 'any grip',
    more: { article: 'toe-clamp', anchor: 'top-and-grip' },
  },
  stud: {
    what: 'The clamp’s stud thread, shown in Plan’s setup summary only.',
    typical: 'M6 · M8',
    more: { article: 'toe-clamp' },
  },
  jawWidth: {
    what: 'Width of the [[vise]] jaws along the stock edge they grip.',
    typical: '50–100 mm',
    more: { article: 'vise' },
  },
  jawThickness: {
    what: 'How thick each jaw is, away from the stock; the tool keeps clear of it.',
    typical: '10–20 mm',
    more: { article: 'vise' },
  },
  jawHeight: {
    what: 'How tall the jaws are: drawn, and the gripped depth in Plan’s setup summary.',
    typical: '20–40 mm',
    unset: 'not drawn',
    more: { article: 'vise' },
  },
  maxOpening: {
    what: 'The widest stock the jaws take; Plan warns about wider stock.',
    typical: '50–125 mm',
    unset: 'not checked',
    more: { article: 'vise', anchor: 'max-opening' },
  },
  soft: {
    what: 'Jaws of aluminium, wood or plastic that may be cut into to hold a part.',
    typical: 'Off for steel jaws',
    more: { article: 'vise', anchor: 'soft-jaws' },
  },
  headDiameter: {
    what: 'Diameter of the screw head holding the stock; the tool keeps clear of it.',
    typical: '7–10 mm (4–5 mm wood screws)',
    more: { article: 'library-workholding', anchor: 'screw' },
  },
  headHeight: {
    what: 'How far the head stands above the stock top; 0 for a flush or countersunk head.',
    typical: '0 mm (countersunk) · 3–4 mm (pan head)',
    more: { article: 'library-workholding', anchor: 'screw' },
  },
  thread: {
    what: 'The screw’s size, shown in Plan’s setup summary only.',
    typical: '4 × 40 wood · M5',
    more: { article: 'library-workholding', anchor: 'screw' },
  },
  blockLength: {
    what: 'Size along X of a spacer, stop or fixture block.',
    typical: '50 mm',
    more: { article: 'library-workholding', anchor: 'block' },
  },
  blockWidth: {
    what: 'Size along Y of the block.',
    typical: '20 mm',
    more: { article: 'library-workholding', anchor: 'block' },
  },
  blockHeight: {
    what: 'How tall the block stands; toolpaths keep clear of its top.',
    typical: '20 mm',
    more: { article: 'library-workholding', anchor: 'block' },
  },
  baseType: {
    what: 'What the stock sits on: a [[spoilboard]] or a metal fixture plate.',
    typical: 'Spoilboard (MDF)',
    more: { article: 'library-workholding', anchor: 'base' },
  },
  sacrificial: {
    what: 'Through cuts may go into it.',
    typical: 'On for a spoilboard · off for a fixture plate',
    more: { article: 'library-workholding', anchor: 'base' },
  },
  thickness: {
    what: 'Shown only; the machine’s spoilboard thickness sets the Z headroom.',
    typical: '6–19 mm MDF',
    more: { article: 'library-workholding', anchor: 'base' },
  },
  surfaceType: {
    what: 'How the stock is held by its face: tape, a vacuum table or glue.',
    typical: 'Double-sided tape for thin sheet',
    more: { article: 'surface-hold' },
  },
} satisfies Record<string, HelpTip>

/** The Default switch's tip, per type (RL10: its (i) and description). */
const workholdingDefaultTip = (type: WorkholdingType): HelpTip => ({
  what:
    type === 'block'
      ? 'Add uses the default block; without one, Add makes an own block (blocks have no built-in).'
      : type === 'toeClamp'
        ? 'Add and Arrange automatically use the default; without one of yours, the built-in is.'
        : 'Add uses the default; without one of yours, the built-in is the default.',
  more: { article: 'library-workholding', anchor: 'default-device' },
})

const kindWord: Record<LibraryTabKind, string> = {
  tool: 'tool',
  machine: 'machine',
  stock: 'stock',
  workholding: 'workholding device',
}

const workholdingPlural: Record<WorkholdingType, string> = {
  toeClamp: 'Toe clamps',
  vise: 'Vises',
  screw: 'Screws',
  block: 'Blocks',
  base: 'Bases',
  surface: 'Surface holds',
}

export const libraryMessages = {
  cancel: 'Cancel',
  name: 'Name',
  notes: 'Notes',
  notesHint: 'Vendor, product number, where it is stored.',
  failed: 'The item was not added to the library.',
  saveFailed: 'The item was not saved.',
  copySuffix: 'copy',
  /** A typed name that repeats another item's (DF47): allowed, with this soft warning. */
  nameTaken: (kind: LibraryTabKind, name: string) =>
    `Another ${kind === 'stock' ? 'stock block' : kindWord[kind]} is already named ${name}: a different name tells them apart in lists.`,
  /** Context links that open the Library window (L2). */
  links: { edit: 'Edit in library', open: 'Open library' },
  /**
   * DF229 HL7 (HLQ3 (a)): control tooltip lines, under the control's name; no full stop, at most
   * 60 characters (help-shell.test.ts). A disabled control's line is its short reason.
   */
  controlTips: {
    maxGrids: 'At most 4 grids',
    bedUse: 'Spindle X and Y now become the first hole · homed, Idle',
    bedCheck: 'Compares the spindle position with the typed pitch',
    grblImport: 'Paste the controller’s $$ list to compare and take it',
    grblSaveFirst: 'Save the machine first',
    removeVariants: 'Remove its variants first',
    toolSetterUse: 'Spindle X and Y now · homed, Idle',
    toolSetterWaitHere: 'Tool-change X and Y become the setter spot',
  },
  classes,

  // ── the Library window ──────────────────────────────────────────────────────────────────
  window: {
    title: 'Library',
    toolbar: 'Library',
    tabsLabel: 'Library items',
    tabs: {
      machine: 'Machines',
      tool: 'Tools',
      stock: 'Stock',
      workholding: 'Workholding',
    } satisfies Record<LibraryTabKind, string>,
    search: 'Search',
    searchPlaceholder: (kind: LibraryTabKind) =>
      `Search ${kind === 'stock' ? 'stock' : kind === 'workholding' ? 'workholding' : `${kindWord[kind]}s`} by name or notes`,
    units: 'Units',
    unitOptions: { mm: 'mm', inch: 'in' },
    newItem: {
      tool: 'New tool',
      machine: 'New machine',
      stock: 'New stock',
      workholding: 'New workholding',
    } satisfies Record<LibraryTabKind, string>,
    newShortcut: 'New',
    list: (kind: LibraryTabKind) =>
      kind === 'tool'
        ? 'Tools'
        : kind === 'machine'
          ? 'Machines'
          : kind === 'stock'
            ? 'Stock'
            : 'Workholding',
    editor: 'Item editor',
    used: 'Used in this project',
    /** the item grid's short form of `used` (its tooltip is `used`) */
    usedShort: 'Used',
    usedHint: (project: string) => `“${project}” has a copy of this item.`,
    unsaved: 'Unsaved',
    unreadable: 'Does not load',
    /** RL10: the unreadable row's (i) beside its "Does not load" chip, named "About {file}". */
    unreadableHint: (message: string) =>
      `This file does not load, so it cannot be edited: ${message} The app never changes or deletes it.`,
    /** alpha A1: an item file of a newer app (docs/architecture/file-versions.md). */
    newer: 'Newer DFYOM',
    newerHint:
      'This item was made by a newer version of DFYOM. Edit or delete it there; nothing in it was changed.',
    newRow: (kind: LibraryTabKind) => `New ${kindWord[kind]}`,
    count: (kind: LibraryTabKind, n: number) =>
      kind === 'stock'
        ? `${n} stock ${n === 1 ? 'item' : 'items'}`
        : kind === 'workholding'
          ? `${n} ${n === 1 ? 'device' : 'devices'}`
          : `${n} ${kindWord[kind]}${n === 1 ? '' : 's'}`,
    unreadableCount: (n: number) => `${n} unreadable ${n === 1 ? 'file' : 'files'}`,
    shown: (n: number) => `${n} shown`,
    noProject: 'No project',
    /** Hardening DF228 RL10: the empty list's label; `emptyHint` is its (i). */
    empty: (kind: LibraryTabKind) =>
      kind === 'stock' ? 'No stock yet' : `No ${kindWord[kind]}s yet`,
    emptyHint: (kind: LibraryTabKind) =>
      kind === 'tool'
        ? 'Create one with “New tool”, or add the starter tools: a 6 mm and a 3 mm flat end mill, a 6 mm drill and a 90° V-bit (inch: ¼″, ⅛″, ¼″, ½″).'
        : `Create one with “New ${kindWord[kind]}”.`,
    /** DF358: the empty Tools list's button (DF310's starter set). */
    addStarterTools: 'Add starter tools',
    noMatch: (query: string) => `No match for “${query}”`,
    /** RL10: the empty editor's label; `noSelectionHint` is its (i). */
    noSelection: 'No item selected',
    noSelectionHint: 'Select an item in the list to edit it.',
    columns: {
      type: 'Type',
      name: 'Name',
      diameter: 'Ø',
      shankDiameter: 'Shank Ø',
      flutes: 'Flutes',
      fluteLength: 'Flute length',
      presets: 'Presets',
      controller: 'Controller',
      travel: 'Travel X × Y × Z',
      spindle: 'Spindle',
      form: 'Form',
      size: 'L × W × T',
      material: 'Material',
      deviceSize: 'Size',
      deviceDetails: 'Details',
    },
    /** UI audit #9 (DF387): the visible header first, so speech control can say what it sees. */
    sortBy: (label: string, full?: string) =>
      full === undefined || full === label ? `Sort by ${label}` : `${label}, sort by ${full}`,
    /** Header tooltips where the header is short (DF48). */
    columnTips: { shankDiameter: 'Shank diameter (DMM)', diameter: 'Diameter (DC)' } as Record<
      string,
      string
    >,
    allTypes: 'All types',
    typeFilter: 'Tool type',
    /** DF1529: the list's grouping (docs/conventions/ui-library-window.md#grouping). */
    groupBy: 'Group by',
    groupings: {
      none: 'None',
      type: 'Type',
      shankDiameter: 'Shank diameter',
      form: 'Form',
      materialClass: 'Material class',
    },
    shankGroup: (texts: readonly string[]) => `Shank ${texts.join(' · ')}`,
    noShankGroup: 'Shank not entered',
    duplicate: 'Duplicate',
    /** Stock variants (DF13, ui-library-window.md#stock-variants-df13). */
    newVariant: 'New variant',
    variantName: (parent: string) => `${parent} variant`,
    variantOf: (parent: string) => `Variant of ${parent}`,
    variantRow: (name: string, parent: string) => `${name}, variant of ${parent}`,
    hasVariants: 'Remove its variants first.',
    remove: 'Remove…',
    revert: 'Revert',
    save: 'Save',
    saved: 'Saved',
    actions: 'Item actions',
    removeTitle: (name: string) => `Remove ${name} from the library?`,
    removeDescription: 'Projects keep their copies. Library changes are not undoable.',
    removeConfirm: (kind: LibraryTabKind) => `Remove ${kindWord[kind]}`,
    leaveTitle: (name: string) => `Save changes to ${name}?`,
    leaveDescription:
      'Your changes are not saved yet. Library changes apply to every project and are not undoable.',
    leaveSave: 'Save',
    leaveDiscard: 'Discard',
    /** RL10: the conflict alert's titles; the sentences below are their (i) and hidden alert text. */
    conflictStaleShort: 'Changed elsewhere',
    conflictRemovedShort: 'Removed elsewhere',
    conflictStale:
      'This item was changed elsewhere since you opened it. Reload it, or overwrite it with your changes.',
    conflictRemoved: 'This item was removed from the library elsewhere.',
    reload: 'Reload',
    overwrite: 'Overwrite',
    discard: 'Discard changes',
    controllers: { grbl: 'GRBL' },
    spindleSummary: (max: string, control: 'manual' | 'gcode') =>
      `${max}${control === 'manual' ? ' · dial' : ''}`,
    shapes: { block: 'Block', roundBar: 'Round bar' } satisfies Record<StockShape, string>,
    groups: {
      geometry: 'Geometry',
      presets: 'Presets',
      notes: 'Notes',
      /** The tool form's collapsed group of secondary fields (DF1): material, coating, notes. */
      details: 'Details',
      travel: 'Travel',
      feedRates: 'Feed rates',
      spindle: 'Spindle',
      controller: 'Controller',
      size: 'Size',
      material: 'Material',
      device: 'Device',
      range: 'Range',
    },
    /** The full machine form's tabs (DF110, inspector-layout.md § Per-inspector target layout). */
    machineTabs: {
      label: 'Machine sections',
      machine: 'Machine',
      motion: 'Motion',
      spindle: 'Spindle',
      /** Hardening DF231: the `$$` the machine keeps (read-only). */
      controller: 'Controller',
    },
    /**
     * Hardening DF231: the Controller tab, the `$$` the machine keeps
     * (docs/conventions/ui-library-window.md#controller-settings-df231). Labels on screen, the
     * sentences behind the (i).
     */
    keptSettings: {
      none: 'Not captured',
      noneHint:
        'Saved when DFYOM connects to this machine over a serial port, or when you import $$ into it (Import $$…).',
      hint: 'The controller’s $$ as last read, viewable offline. Saved on a serial connect when it changed, after a settings write in Run, and on Import $$…. Marked rows differ from this machine’s saved values. Settings are written to the controller in Run › Machine settings; the 10 latest earlier $$ are kept on this machine as backups (Restore… in Run).',
      read: (date: string, port: string | undefined) =>
        port === undefined ? `Read ${date}` : `Read ${date} · ${port}`,
      imported: (date: string) => `Imported ${date}`,
      /** DF233: read back after a settings write in Run. */
      written: (date: string, port: string | undefined) =>
        port === undefined ? `Written ${date}` : `Written ${date} · ${port}`,
    },
    /** A closed Notes accordion's summary: the first line, shortened. */
    notesSummary: (notes: string | undefined): string | undefined => {
      const line = notes?.trim().split('\n')[0]?.trim()
      if (line === undefined || line === '') return undefined
      return line.length > 32 ? `${line.slice(0, 31)}…` : line
    },
    machineRegion: 'Machine',
  },

  tool: {
    open: 'New tool…',
    title: 'New tool',
    /** DF585: the (i) beside the title holding the description (DF308). */
    about: 'About new tools',
    description:
      'Adds a tool to the library and assigns it to this operation. Feeds and speeds come from the calculator, or type them in the inspector.',
    designDescription:
      'Adds a tool to the library and picks it for this operation (the tool field locks). Feeds and speeds come from the calculator.',
    add: 'Add tool',
    type: 'Type',
    types: {
      flatEndMill: 'Flat end mill',
      bullNoseEndMill: 'Bull nose end mill',
      ballEndMill: 'Ball end mill',
      drill: 'Drill',
      chamferMill: 'Chamfer mill',
      taperedBallEndMill: 'Tapered ball end mill',
      cornerRoundingMill: 'Corner rounding end mill',
      brush: 'Brush',
    } satisfies Record<ToolType, string>,
    /** The chamfer mill type's hint: one type for chamfer mills and V-bits (H-F, task U4). */
    chamferHint: 'Also V-bits: a 90° V-bit is a 90° chamfer mill.',
    /** DF1360: what a brush is for. */
    brushHint: 'For a brushed surface finish only: it cuts nothing.',
    /** Search aliases per type (the item list's search, task U4). */
    typeAliases: {
      chamferMill: ['v-bit', 'vbit', 'v bit', 'chamfer'],
      taperedBallEndMill: ['tapered', 'taper', 'carving'],
      cornerRoundingMill: ['round-over', 'roundover', 'fillet', 'corner rounding'],
      brush: ['wire brush', 'end brush', 'bristle'],
    } as Partial<Record<ToolType, readonly string[]>>,
    tipPointed: '0: pointed',
    /** EB7: a corner rounding end mill's fields (proposal-edge-finishes.md § Toolpaths and tools). */
    roundingRadius: 'Radius',
    pilot: 'Pilot diameter',
    pilotNone: '0: none',
    /** Short type word of the suggested name ("Flat 6"). */
    shortTypes: {
      flatEndMill: 'Flat',
      bullNoseEndMill: 'Bull',
      ballEndMill: 'Ball',
      drill: 'Drill',
      chamferMill: 'Chamfer',
      taperedBallEndMill: 'Tapered ball',
      cornerRoundingMill: 'Corner rounding',
      brush: 'Brush',
    } satisfies Record<ToolType, string>,
    diameter: 'Diameter',
    cornerRadius: 'Corner radius',
    fluteLength: 'Flute length',
    overallLength: 'Overall length',
    maxStickout: 'Max stickout',
    minStickout: 'Min stickout',
    /** An empty stickout's computed value, marked as a default (DF48: a bare one read as entered). */
    computed: (value: string | undefined) =>
      value === undefined ? 'Default' : `Default: ${value}`,
    /** The empty min stickout: the machines' collet depths differ; none is entered (DF945). */
    minPerMachine: 'Per machine',
    minNoDepth: 'No collet depth',
    shankDiameter: 'Shank diameter',
    /** The tool's own holder in Details (tool-holder.md § Implementation (H6), DF132). */
    holder: {
      choice: 'Holder',
      none: "Machine's holder",
      noneDescription: 'The collet nut set on the machine',
      /** The Details summary: "ER16 nut holder", "Measured holder". */
      summary: (label: string) => `${label} holder`,
    },
    /** A brush's fields (docs/architecture/library.md#brush). */
    bristleLength: 'Bristle length',
    wire: 'Bristles',
    wires: {
      stainless: 'Stainless steel',
      brass: 'Brass',
      carbonSteel: 'Carbon steel',
      nylon: 'Nylon',
    } satisfies Record<BrushWire, string>,
    wireDiameter: 'Wire diameter',
    maxSpeed: 'Max speed',
    maxSpeedNone: 'Unknown',
    fluteCount: 'Flutes',
    pointAngle: 'Point angle',
    angle: 'Included angle',
    tipDiameter: 'Tip diameter',
    /** A tapered ball end mill's fields (tapered-ball-nose.md § Library window, DF124 T3). */
    taperAngle: 'Taper angle (per side)',
    ballTip: 'Tip diameter (ball)',
    largeEnd: 'Large end diameter',
    /** The ball's radius beside its diameter: "R 0.25 mm". */
    ballRadius: (r: string) => `R ${r}`,
    /** The included angle beside the per-side one: "7.2° included". */
    included: (deg: string) => `${deg}° included`,
    /** The cone read-out (`taperHeights`): "Cone reaches Ø 3.175 mm at 21.5 mm" (a value, RL10). */
    coneReaches: (dc: string, h: string) => `Cone reaches Ø ${dc} at ${h}`,
    /** DF124 T3 follow-up (`taperedGrooveWidth`): "Cuts a groove 0.6 mm wide at 1 mm deep". */
    grooveWidth: (w: string, d: string) => `Cuts a groove ${w} wide at ${d} deep`,
    /** Q153: the cone does not fit the flutes, the usual sign of an included angle typed per side. */
    coneMismatch: (h: string, lcf: string, deg: string) =>
      `The cone reaches the large end at ${h}, the flutes end at ${lcf}: is ${deg}° the angle per side?`,
    toolMaterial: 'Tool material',
    materials: { carbide: 'Carbide', hss: 'HSS', other: 'Other' } satisfies Record<
      ToolMaterial,
      string
    >,
    noMaterial: 'Not set',
    coating: 'Coating',
    /** DF860: the tool's caps, under the Presets table. */
    maxFeedRate: 'Max feed',
    maxPlungeRate: 'Max plunge',
    noCap: 'No cap',
    /** DF229 HL3: the tool form's help tips, by field (`toolTips`). */
    tips: toolTips,
    drawing: (focused: string | undefined) =>
      focused === undefined ? 'Tool drawing' : `Tool drawing: ${focused} highlighted`,
    /** The drawing label's name of a highlighted dimension (the symbol, unless a word reads better). */
    drawingNames: {
      angle: 'included angle',
      tipDiameter: 'tip diameter',
      taperAngle: 'taper angle',
    } as Record<string, string>,
    /** The legend under the drawing (DF48): each symbol it shows with its field's name. */
    legend: 'Dimensions in the drawing',
    /** ISO 13399 symbols of the drawing's dimensions. */
    symbols: {
      diameter: 'DC',
      cornerRadius: 'RE',
      fluteLength: 'LCF',
      overallLength: 'OAL',
      maxStickout: 'OHX',
      minStickout: 'OHN',
      shankDiameter: 'DMM',
      pointAngle: 'SIG',
      angle: 'SIG',
      tipDiameter: 'DCN',
      // no ISO 13399 letter; vendors write "TA" (tapered-ball-nose.md § The tool)
      taperAngle: 'TA',
    },
    /** The legend's names that differ for a tapered ball end mill (its DC is the cone's large end). */
    taperedLegend: {
      diameter: 'Large end diameter',
      tipDiameter: 'Tip diameter (ball)',
    } as Record<string, string>,
    /** EB7: the legend's names that differ for a corner rounding end mill. */
    roundingLegend: {
      cornerRadius: 'Radius',
      tipDiameter: 'Pilot diameter',
    } as Record<string, string>,
    presets: {
      caption: 'Cutting presets',
      /** RL10: the empty list's label; `emptyHint` is its (i). */
      empty: 'No presets',
      emptyHint: 'Without presets, plans use the feeds-and-speeds calculator.',
      add: 'Add preset',
      remove: (name: string) => `Remove preset ${name}`,
      defaultName: (n: number) => `Preset ${n}`,
      anyMaterial: 'Any material',
      columns: {
        name: 'Name',
        materialClass: 'Material',
        spindleSpeed: 'Spindle speed',
        feedRate: 'Feed rate',
        plungeRate: 'Plunge rate',
        stepdown: 'Stepdown',
        stepover: 'Stepover',
        chipLoad: 'Chip load',
      },
      /** Compact visible labels for the quantity cells; `columns` holds the full names. */
      short: {
        spindleSpeed: 'Speed',
        feedRate: 'Feed',
        plungeRate: 'Plunge',
        stepdown: 'Stepdown',
        stepover: 'Stepover',
      },
      field: (preset: string, column: string) => `${column} of ${preset}`,
      chipLoad: (value: string) => value,
      chipLoadNone: '–',
      /** library.md#recommended-presets */
      recommended: 'Recommended',
      /** RL10: the checkbox's (i), named "About recommended presets" (and its description). */
      recommendedAbout: 'recommended presets',
      /** DF229 HL3: the group's (i), each cell's (i) and the Recommended checkbox's (`presetTips`). */
      tips: presetTips,
      /**
       * RL10: why a preset cannot follow, as a reason chip (`…Short`) with the sentence in its (i)
       * and the checkbox's description; the calculator's own reason (no data) reads "No data".
       */
      recommendedNoClassShort: 'No material',
      recommendedBadToolShort: 'Tool values invalid',
      recommendedNoDataShort: 'No data',
      recommendedNoClass: 'Choose a material to follow the calculator.',
      recommendedBadTool: 'Fix the tool’s values to follow the calculator.',
    },
  },

  machine: {
    open: 'New machine…',
    title: 'New machine',
    description:
      'Adds a 3-axis GRBL machine to the library. Its limits are checked by the plan and used for feeds and speeds.',
    /** DF585: the (i) beside the title holding `description` (DF308). */
    aboutNew: 'About new machines',
    add: 'Add machine',
    defaultName: 'My machine',
    travel: 'Travel',
    travelAxis: (axis: string) => `Travel ${axis}`,
    maxFeed: 'Max rate',
    maxFeedAxis: (axis: string) => `Max rate ${axis}`,
    acceleration: 'Acceleration (mm/s²)',
    accelerationAxis: (axis: string) => `Acceleration ${axis}`,
    accelerationAll: 'Set the acceleration of all three axes, or of none.',
    /** DF562: an empty acceleration field shows what is assumed (DF570's `ASSUMED_ACCELERATION`). */
    accelerationAssumed: (value: number) => `Assumed: ${value}`,
    motion: 'Motion planning',
    junctionDeviation: 'Junction deviation',
    arcTolerance: 'Arc tolerance',
    stepsPerMm: 'Steps per mm',
    stepsPerMmAxis: (axis: string) => `Steps per mm ${axis}`,
    stepsPerMmAll: 'Set the steps per mm of all three axes, or of none.',
    /** "Import $$…": GRBL settings pasted into a machine (library.md#grbl--import). */
    grblImport: {
      open: 'Import $$…',
      saveFirst: 'Save the machine first; the import changes the saved machine.',
      title: 'Import GRBL settings',
      description:
        'Paste what your controller answers to $$. Only the changes you tick are saved to this machine; nothing is sent to GRBL.',
      text: 'GRBL $$ output',
      textNote: 'From any sender or terminal; other lines are ignored.',
      compare: 'Compare',
      /** DF265: the connected real machine's $$ instead of a paste. */
      readMachine: 'Read from machine',
      readMachineTip: (port: string) =>
        port === '' ? 'Read $$ from the connected machine' : `Read $$ from the machine on ${port}`,
      readHeader: (port: string) => `$$ read from ${port === '' ? 'the connected machine' : port}`,
      readFailed: 'No machine is connected; connect in Run mode, or paste $$.',
      back: 'Back',
      apply: (n: number) => (n === 1 ? 'Apply 1 change' : `Apply ${n} changes`),
      /** DF231: nothing accepted: the pasted $$ is kept as the machine's controller settings. */
      keepOnly: 'Save $$ only',
      changes: 'Changes',
      notSet: 'not set',
      notSetDefault: (v: string) => `not set (${v})`,
      noChanges: 'This machine already matches these settings.',
      skipped: 'Not imported',
      skipReasons: {
        manualSpindle: 'The spindle is set by hand; a dial router ignores spindle speeds.',
        notPositive: 'Zero or less is not a usable value.',
        allAxes: 'All three axes are needed, and the paste does not give all of them.',
        zHomesDown: 'Z homes down on this controller ($23); DFYOM machines home Z up.',
        laserMode:
          'The controller is in laser mode ($32=1): this belongs to a laser head, not to the spindle.',
        spindleRange:
          'This is the spindle’s range: the controller is in laser mode ($32=1) without the laser’s.',
      } satisfies Record<SkipRule, string>,
      onOff: { on: 'on', off: 'off' } as Record<string, string>,
      summary: (read: number, unchanged: number) =>
        `${read} ${read === 1 ? 'setting' : 'settings'} read, ${unchanged} unchanged.`,
      ignored: (list: string) => `Not used by DFYOM: ${list}.`,
      together: 'Applied together: all three axes or none.',
      compareFailed: 'The settings could not be compared.',
      noSettings: 'No GRBL settings found. Paste lines like $110=5000.000.',
      failed: 'The settings were not imported.',
    },
    spindle: 'Spindle',
    control: 'Spindle control',
    controls: { manual: 'Manual dial', gcode: 'By gCode' },
    maxSpeed: 'Max spindle speed',
    minSpeed: 'Min spindle speed',
    power: 'Spindle power',
    controllerMinSpeed: 'PWM min',
    controllerMaxSpeed: 'PWM max',
    homing: 'Homing',
    /** v0.5 RV2: the homing group in Run's "Machine settings". */
    homingLimits: 'Homing and limits',
    homingCorner: 'Homing corner',
    homingCorners: {
      backRight: 'Back right (GRBL default)',
      backLeft: 'Back left',
      frontRight: 'Front right',
      frontLeft: 'Front left',
    } satisfies Record<HomingCorner, string>,
    pullOff: 'Pull-off',
    /** Hardening DF169: where tool changes wait (docs/architecture/grbl.md#tool-change-position-hardening-df166). */
    toolChange: 'Tool change',
    toolChangeZ: 'Tool-change Z (machine)',
    toolChangeX: 'Tool-change X (machine)',
    toolChangeY: 'Tool-change Y (machine)',
    /** Hardening DF172 TS2: the tool setter spot (docs/modes/run-tool-setter-outline.md#ui-sketch). */
    toolSetter: 'Tool setter',
    toolSetterX: 'Setter X (machine)',
    toolSetterY: 'Setter Y (machine)',
    toolSetterUse: 'Use current position',
    toolSetterUseHint: 'Takes the machine X and Y of the spindle now (homed, Idle).',
    toolSetterClear: 'Clear',
    toolSetterWaitHere: 'Wait for tool changes here too',
    toolSetterWaitHereHint:
      'Sets the tool-change X and Y to the setter spot: the wait then sits right above the setter.',
    /** DF228 copy sweep: a chip on screen, the sentence (`toolSetterCalibrateZHint`) its (i). */
    toolSetterCalibrateZShort: 'Z work area not marked',
    toolSetterCalibrateZHint:
      'Calibrate the Z work area first: a missed probe would otherwise run into the Z bottom switch.',
    /** A plain (i)'s accessible name in Run (docs/conventions/info-tips.md#plain-i). */
    about: (what: string) => `About ${what}`,
    /** A blocked action's chip when no shorter reason is known. */
    blocked: 'Blocked',
    softLimits: 'Soft limits',
    laserHead: 'Laser head',
    laserMaxS: 'Laser max S',
    laserMinS: 'Laser min S',
    zHeight: 'Z height',
    /** v0.5 RV2: the Run inspector's probe fields (variant `run`). */
    probe: 'Probe',
    noseToTable: 'Spindle nose to table',
    spoilboardThickness: 'Spoilboard thickness',
    probePlateSize: 'Touch plate size',
    probePlateThickness: 'Touch plate thickness',
    /** v0.5 RV4: the probe for X/Y probing (run-probing.md#probe-settings-rv4). */
    probeKind: 'Probe kind',
    probeKinds: {
      zPlate: 'Z touch plate',
      xyzPlate: 'XYZ corner plate',
      tool: 'The bit on the stock',
      '3d': '3D probe',
    } satisfies Record<ProbeKind, string>,
    probeWallOffsetX: 'Plate wall X',
    probeWallOffsetY: 'Plate wall Y',
    probeTipDiameter: 'Ball diameter',
    probeFastFeed: 'Probe seek feed',
    probeSlowFeed: 'Probe slow feed',
    probeRetract: 'Probe back-off',
    probeCarriage3d: '3D probe on the Z carriage',
    /** The Spindle tab's "Holder" group (tool-holder.md § Implementation (H1), DF132). */
    holder: {
      title: 'Holder',
      summaryNone: 'None',
      choice: 'Collet nut',
      none: 'None (not checked)',
      custom: 'Measured',
      customDescription: 'Sizes you measured',
      edited: (label: string) => `${label}, edited`,
      presets: {
        er11: 'ER11 nut (300–500 W spindle)',
        er11Mini: 'ER11 mini nut',
        er16: 'ER16 nut',
        er16Mini: 'ER16 mini nut',
        er20: 'ER20 nut (1.5–2.2 kW)',
        er20Mini: 'ER20 mini nut',
        trimRouter: 'Trim router, 1/4″ collet',
        plungeRouter: 'Full-size router, 1/2″ collet',
      } satisfies Record<HolderPresetId, string>,
      /** A preset option's sizes: "Nut Ø19 × 12 · body Ø52 · shank ≤ 7 mm". */
      presetSizes: (nut: string, length: string, body: string, shank: string) =>
        `Nut Ø${nut} × ${length} · body Ø${body} · shank ≤ ${shank}`,
      labels: {
        nutDiameter: 'Nut diameter',
        nutLength: 'Nut length',
        bodyDiameter: 'Body diameter',
        maxShank: 'Max shank',
        colletDepth: 'Collet depth',
      } satisfies Record<HolderLength, string>,
      /** DF229 HL3: the group's help tips, by field (`holderTips`). */
      tips: holderTips,
      /** The drawing's short labels, named in its legend. */
      symbols: {
        nutDiameter: 'ØN',
        nutLength: 'LN',
        bodyDiameter: 'ØB',
        maxShank: 'ØS',
        colletDepth: 'LC',
      } satisfies Record<HolderLength, string>,
      nose: 'nose',
      legend: 'Dimensions in the holder drawing',
      drawing: (focused: string | undefined) =>
        focused === undefined ? 'Holder drawing' : `Holder drawing: ${focused} highlighted`,
    },
    /** The Machine tab's "Bed holes" accordion (bed-hole-pattern.md § UI sketch, DF198 BH1). */
    bed: {
      title: 'Bed holes',
      /** DF229 HL3: the group's and fields' help tips (`bedTips`). */
      tips: bedTips,
      none: 'No hole pattern: the stock is placed by its numbers only.',
      add: 'Add a hole pattern',
      remove: 'Remove the hole pattern',
      summaryNone: 'None',
      summary: (n: number) => (n === 1 ? '1 hole' : `${n} holes`),
      grid: (n: number) => `Grid ${n}`,
      removeGrid: (n: number) => `Remove grid ${n}`,
      addGrid: 'Add a grid',
      maxGrids: 'At most 4 grids',
      firstX: 'First hole X',
      firstY: 'First hole Y',
      pitchX: 'Pitch X',
      pitchY: 'Pitch Y',
      columns: 'Columns',
      rows: 'Rows',
      countError: 'Enter a whole number from 1 to 100.',
      extra: 'Extra holes',
      extraNone: 'None',
      extraCount: (n: number) => (n === 1 ? '1 hole' : `${n} holes`),
      paste: 'Paste…',
      pasteTitle: 'Extra holes',
      pasteDescription: (unit: string) =>
        `One hole centre per line as X, Y (or X; Y) in ${unit}, from the travel's left and front ends. A CSV file reads the same way. Replaces the extra holes.`,
      pasteLabel: 'Hole centres',
      pastePlaceholder: '12.5, 40\n292.5, 40',
      pasteFile: 'Read a CSV file…',
      pasteApply: (n: number) =>
        n === 0 ? 'Clear extra holes' : n === 1 ? 'Use 1 hole' : `Use ${n} holes`,
      pasteBadLines: (lines: readonly number[]) =>
        `${lines.length === 1 ? 'Line' : 'Lines'} ${lines.slice(0, 8).join(', ')}${lines.length > 8 ? ', …' : ''}: not two lengths (X, Y).`,
      pasteTooMany: (max: number) => `At most ${max} extra holes.`,
      cancel: 'Cancel',
      omit: 'Left out',
      omitPlaceholder: 'None',
      holeDiameter: 'Hole diameter',
      thread: 'Thread',
      threadPlaceholder: 'M6',
      /** Hardening DF198 BH8: a label and its (i); the warning's sentence is the plan finding. */
      inserts: 'Flush inserts',
      boltHead: 'Bolt head Ø',
      boltHeight: 'Bolt head height',
      previewLabel: (n: number, x: string, y: string) =>
        `Bed preview: ${n === 1 ? '1 hole' : `${n} holes`} on the ${x} × ${y} travel`,
      /** RL10: the preview caption at rest; `previewHint` is its (i), named `previewAbout`. */
      previewShort: 'Point for labels · click to leave out',
      previewAbout: 'About the bed preview',
      previewHint: 'Point at a hole for its label; click a grid hole to leave it out.',
      previewHole: (label: string, x: string, y: string, omitted: boolean) =>
        `${label} · X ${x} · Y ${y}${omitted ? ' · left out' : ''}`,
      /** DF228: the empty group's label; `none` is its (i). */
      noneShort: 'No pattern',
      /**
       * Hardening DF198 BH7: measuring with the spindle, in Run's Machine settings only (labels,
       * values and chips; the sentences are the `…Hint`/`…Tip` keys: copy.test.ts checks them).
       */
      measure: {
        title: 'Measure',
        titleHint:
          "Home, jog a V-bit or a pointer over the centre of Grid 1's front-left hole and Use current position: it becomes the first hole. Then jog over the last hole of the first row (or of the first column) and Check a far hole: it is compared with the typed pitch, the pitch that fits is offered, and a pattern turned against the axes by more than 0.2 mm warns (holes are modelled axis-aligned). Save keeps the values.",
        use: 'Use current position',
        useName: 'Use current position as the first hole',
        useTip: "Takes the spindle's X and Y now as Grid 1's first hole (homed, Idle).",
        check: 'Check a far hole',
        checkTip:
          "Compares the spindle's position now with the typed pitch: jog over the last hole of the first row or column first.",
        farHole: 'Far hole',
        farHoleValue: (label: string | undefined, n: number) =>
          `${label === undefined ? '' : `${label} · `}${n === 1 ? '1 pitch' : `${n} pitches`}`,
        off: 'Off by',
        offValue: (x: string, y: string, unit: string) => `X ${x} · Y ${y} ${unit}`,
        pitchFit: 'Pitch that fits',
        pitchFitValue: (axis: string, v: string, unit: string) => `${axis} ${v} ${unit}`,
        applyFit: 'Use',
        applyFitName: (axis: string, v: string, unit: string) => `Use pitch ${axis} ${v} ${unit}`,
        applyCount: (n: number, axis: 'x' | 'y') => `Use ${n} ${axis === 'x' ? 'columns' : 'rows'}`,
        square: 'Square',
        skewed: (v: string, unit: string) => `Skewed ${v} ${unit}`,
        skewHint: (v: string, unit: string, line: 'row' | 'column', span: string) =>
          `The far hole lies ${v} ${unit} across the first ${line} over its ${span} ${unit}: the pattern is turned against the axes. Holes are modelled axis-aligned: square the spoilboard, or accept the error.`,
        squareHint: (v: string, unit: string) =>
          `Across the line the far hole is off by ${v} ${unit}, within 0.2 mm.`,
        firstShort: 'On the first hole',
        firstHint:
          'The spindle is over the first hole: jog over the last hole of the first row or column, then Check a far hole.',
        offLineShort: 'Off the first row and column',
        offLineHint:
          'The spindle is not over a hole of the first row or column: the check measures along them.',
      },
    },
    rigidity: 'Rigidity',
    rigidities: {
      extrusion: 'Aluminium extrusion',
      hobby: 'Hobby router',
      prosumer: 'Prosumer router',
      fixedGantry: 'Fixed gantry, solid frame',
      benchMill: 'Bench mill',
      rigidMill: 'Rigid mill',
    } satisfies Record<Rigidity, string>,
    feedsLevel: 'Feeds level',
    feedsLevels: {
      conservative: 'Conservative',
      semiConservative: 'Semi-conservative',
      normal: 'Normal',
      slightlyAggressive: 'Slightly aggressive',
    } satisfies Record<FeedsLevel, string>,
    programUnits: 'gCode units',
    units: { mm: 'mm (G21)', in: 'inch (G20)' },
    controller: 'Controller',
    controllerValue: 'GRBL (also grblHAL, FluidNC)',
    toolChanger: 'Tool change',
    /** RL10: a value; its (i) is `tips.toolChanger`. */
    toolChangerValue: 'Manual (M0)',
    /** DF229 HL2: the fields' help tips, by field path (`machineTips`). */
    tips: machineTips,
  },

  stock: {
    defaultName: stockName,
    /** DF1530: the Name field's button and menu with names from the sizes and the material. */
    suggestNames: 'Suggested names',
    byThickness: (material: string, thickness: string) => `${material} ${thickness}`,
    /** DF1532: a round bar's size and shortest name. */
    barSize: (diameter: string, length: string) => `Ø ${diameter} × ${length}`,
    byDiameter: (material: string, diameter: string) => `${material} Ø ${diameter}`,
    withForm: (material: string, form: string, size: string) =>
      `${material} ${form.toLowerCase()} ${size}`,
    shape: 'Shape',
    form: 'Form',
    /** DF1531: what a piece of stock is called (docs/architecture/library.md#form-df1531). */
    forms: {
      sheet: 'Sheet',
      plate: 'Plate',
      flatBar: 'Flat bar',
      strip: 'Strip',
      block: 'Block',
      offcut: 'Offcut',
      roundBar: 'Round bar',
    } satisfies Record<StockForm, string>,
    suggestedForm: (form: string) => `Suggested: ${form}`,
    length: 'Length (X)',
    width: 'Width (Y)',
    thickness: 'Thickness (Z)',
    diameter: 'Diameter',
    materialName: 'Material name',
    materialClass: 'Material class',
    flatness: 'Flatness',
    /** DF1132: the choices, "Not known" first (docs/architecture/library.md#flatness-df1132). */
    flatnessOption: (f: StockFlatness | typeof FLATNESS_UNKNOWN, units: UnitSystem): string =>
      f === FLATNESS_UNKNOWN
        ? 'Not known'
        : f === 'uneven'
          ? `Uneven, over ${flatnessLength(0.5, units)}`
          : `Within ${flatnessLength(Number(f), units)}`,
    /** DF229 HL3: the stock form's help tips, by field (`stockTips`). */
    tips: stockTips,
  },

  // ── workholding devices (workholding-library.md § Library window tab, WL3) ─────────────────
  workholding: {
    types: {
      toeClamp: 'Toe clamp',
      vise: 'Vise',
      screw: 'Screw',
      block: 'Block',
      base: 'Base',
      surface: 'Surface hold',
    } satisfies Record<WorkholdingType, string>,
    /** List group headings (plural). */
    groups: workholdingPlural,
    /** A new device's suggested name (made unique among the library's and built-in names). */
    defaultNames: {
      toeClamp: 'Toe clamp',
      vise: 'Machine vise',
      screw: 'Screw',
      block: 'Block',
      base: 'Spoilboard',
      surface: 'Double-sided tape',
    } satisfies Record<WorkholdingType, string>,
    baseTypes: { spoilboard: 'Spoilboard', fixturePlate: 'Fixture plate' } satisfies Record<
      BaseType,
      string
    >,
    surfaceTypes: {
      tape: 'Double-sided tape',
      vacuum: 'Vacuum table',
      glue: 'Glue',
    } satisfies Record<SurfaceType, string>,
    newMenu: 'New workholding device',
    typeFilter: 'Device type',
    type: 'Type',
    width: 'Strap width',
    length: 'Strap length',
    top: 'Top above the stock',
    gripMin: 'Grip from',
    gripMax: 'Grip to',
    gripRange: 'Grip range',
    stud: 'Stud',
    jawWidth: 'Jaw width',
    jawThickness: 'Jaw thickness',
    jawHeight: 'Jaw height',
    maxOpening: 'Max opening',
    soft: 'Soft jaws',
    headDiameter: 'Head diameter',
    headHeight: 'Head height',
    thread: 'Thread',
    blockLength: 'Length',
    blockWidth: 'Width',
    blockHeight: 'Height',
    baseType: 'Base',
    sacrificial: 'Sacrificial',
    thickness: 'Thickness',
    surfaceType: 'Hold',
    rangeEmpty: 'None',
    defaultFor: (type: WorkholdingType) =>
      `Default for ${workholdingPlural[type].toLocaleLowerCase()}`,
    /** RL10: the switch's (i) ("About the default") and description. */
    defaultAbout: 'About the default',
    /** RL10: the switch's (i) and description; DF229 HL3: a help tip. */
    defaultTip: workholdingDefaultTip,
    /** DF229 HL3: the form's help tips, by field (`workholdingTips`). */
    tips: workholdingTips,
    builtIn: 'Built-in',
    /** RL10: the "Built-in" chip's (i) in the editor head (it was a line under it). */
    builtInHint: 'A built-in device: duplicate it to change the sizes.',
    defaultChip: 'Default',
    drawing: (name: string | undefined) =>
      name === undefined ? 'Device drawing' : `Device drawing: ${name} highlighted`,
    legend: 'Dimensions in the drawing',
    plan: 'Plan',
    side: 'Side',
    stock: 'Stock',
    /** The list's size cell ("30 × 60, top 25 mm"). */
    size: {
      toeClamp: (w: string, l: string, top: string, unit: string) =>
        `${w} × ${l}, top ${top} ${unit}`,
      vise: (jaws: string, unit: string) => `jaws ${jaws} ${unit}`,
      screw: (d: string, unit: string) => `head Ø ${d} ${unit}`,
      block: (l: string, w: string, h: string, unit: string) => `${l} × ${w} × ${h} ${unit}`,
    },
    details: {
      grip: (min: string, max: string, unit: string) => `grip ${min}–${max} ${unit}`,
      soft: 'soft jaws',
      opening: (max: string, unit: string) => `opens ${max} ${unit}`,
      sacrificial: 'sacrificial',
    },
  },
}
