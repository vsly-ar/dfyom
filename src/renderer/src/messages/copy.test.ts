// Copy rules that hold for every user-facing string: an ellipsis is the one character "…"
// (U+2026), never three dots. Scans the string and template literals of the message catalogue and
// the native menu. Doc: docs/conventions/ui.md#copy-and-terminology
// Runs in the node test project and is typechecked by tsconfig.node.json (it reads files).
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const MESSAGES = dirname(fileURLToPath(import.meta.url))
const FILES = [
  ...readdirSync(MESSAGES)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => join(MESSAGES, f)),
  join(MESSAGES, '../../../main/menu.ts'),
  join(MESSAGES, '../../../main/quit.ts'),
]

/** Text of every string and template literal piece in a file. */
function literals(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
  const out: string[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    )
      out.push(node.text)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return out
}

// Hardening DF228 RL4: labels, not sentences (docs/conventions/ui.md#labels-not-sentences-df228,
// docs/modes/run-layout.md#44-copy-catalogue). Outside dialogs a panel shows labels, values and
// short status words; explanations live under `info` keys or in hidden text (`…Hint`, `…Tip`,
// descriptions, announcements), which may be sentences. Dialogs keep sentences.
//
// The split (DF228 copy sweep): every group of `runMessages` is a panel group and is checked,
// except the dialog groups below; within a panel group, the keys of `RUN_EXEMPT` render only in a
// dialog or only as hidden text, and say where. Each entry was read off the components, not the
// names: a new group or key is checked until it is listed here with a reason.
/** Groups whose strings render only in modal dialogs (sentences allowed), with the dialog. */
const RUN_DIALOG_GROUPS: Readonly<Record<string, string>> = {
  homeConfirm: 'the Home confirmation',
  xyZero: 'the Set X/Y zero dialog (its gates also feed the Probing tab’s reason chip)',
  calibration: 'the Calibration cuts dialog',
  surface: 'the Map surface and Map bed dialogs (the heat map is in them only)',
  repeat: 'the Homing repeatability dialog',
  workArea: 'the Work area dialog and its calibration',
  outlineTrace: 'the Trace outline dialog',
  checkAlign: 'the Check alignment dialog',
  touchOff: 'the touch-off confirmation',
  goTo: 'the Go to dialog (its gates feed reason chips and descriptions)',
  startAt: 'the pre-flight’s Start at section',
  preflight: 'the pre-flight dialogs (plan and file) and the all-cut offer in them',
  toolChange: 'the tool-change dialog',
  pause: 'the program pause dialog',
  failure: 'the run failure dialog',
  skip: 'the Skip dialog; its reasons are the Skip button’s (i) and description',
}
/**
 * Keys of panel groups (path prefixes) that render only in a dialog or only as hidden text: an
 * (i), a tooltip, a description, an announcement, a reason chip's (i). RL10's app-wide part
 * converted the recovery panel and the refusal banner, so no `pending:` entry is left.
 */
const RUN_EXEMPT: Readonly<Record<string, string>> = {
  why: 'gate sentences: the reason chip’s (i) and the disabled controls’ descriptions (shortReason)',
  'alarm.codes': 'the alarm panel’s (i) and the assertive announcement',
  'alarm.afterReset.choice': 'the alarm panel’s (i)',
  'alarm.afterReset.limitPressed': 'the alarm panel’s (i); also a gate sentence',
  'alarm.afterReset.homeEndPressed': 'the alarm panel’s (i)',
  'alarm.backOff.what': 'Unlock and back off’s (i) and description',
  'alarm.backOff.unknown': 'the “Way off unknown” label’s (i); also a gate sentence',
  'alarm.backOff.zHome': 'the “Z home may be off” chip’s (i)',
  'alarm.backOff.after': 'Unlock and back off’s (i); the recovery panel',
  'alarm.door.openWhat': 'the door panel’s (i)',
  'alarm.door.openNext': 'the door panel’s (i)',
  'alarm.door.closedWhat': 'the door panel’s (i)',
  'alarm.door.closedNext': 'the door panel’s (i)',
  'serial.noPorts': 'the port row’s (i) beside “No serial ports”',
  'machineSettings.write.confirmBody': 'the Write settings confirmation dialog (DF233)',
  'machineSettings.write.confirmBackup': 'the Write settings confirmation dialog (DF233)',
  'machineSettings.write.confirmVirtual': 'the Write settings confirmation dialog (DF233)',
  'machineSettings.write.warnings': 'the Write settings confirmation dialog’s warnings (DF233)',
  'serial.homingOff': 'the settings warning’s (i) and alert text',
  'probe.input': 'the Set X/Y zero dialog',
  'probe.check': 'the probe input’s (i), its description and the dialogs’ probe group',
  'probe.fresh': 'the Probe Z confirmation and the run dialogs’ touch group',
  'probe.retract': 'the Probe Z confirmation and the run dialogs’ touch group',
  'toolSetter.stale': 'the “Measure again” chip’s (i)',
  'toolSetter.kept': 'the “Kept” chip’s (i)',
  'toolSetter.measureNote': 'the Measure confirmation and the tool-change dialog’s setter block',
  'toolSetter.checkNote': 'the tool-change dialog’s setter block',
  'toolSetter.plate': 'the tool-change dialog’s setter block',
  'toolSetter.bound': 'the Measure confirmation and the tool-change dialog’s setter block',
  'toolSetter.boundFirst': 'the Measure confirmation and the tool-change dialog’s setter block',
  'toolSetter.calibrateZ': 'the Measure confirmation and the tool-change dialog’s setter block',
  'toolSetter.notHomed':
    'a gate: the Probing tab chip’s (i); Machine settings › Tool setter’s chip (i) and tooltip',
  'toolSetter.notIdle': 'a gate: Machine settings › Tool setter’s chip (i) and tooltip',
  'toolSetter.spindleOn': 'a gate: the Probing tab chip’s (i)',
  'toolSetter.busy': 'a gate: the Probing tab chip’s (i)',
  'toolSetter.noReference': 'the tool-change dialog’s setter block',
  'toolSetter.onStock': 'the Measure confirmation and the tool-change dialog’s setter block',
  'toolSetter.stopped': 'the Probing tab chip’s (i); the tool-change dialog’s setter block',
  'toolSetter.measured': 'the Probing tab chip’s (i); the tool-change dialog’s setter block',
  'toolSetter.checked': 'the Probing tab chip’s (i); the tool-change dialog’s setter block',
  'toolSetter.drift': 'the Probing tab chip’s (i); the tool-change dialog’s setter block',
  'toolSetter.rezeroed': 'the Probing tab chip’s (i); the tool-change dialog’s setter block',
  'toolSetter.missed': 'the Probing tab chip’s (i) and alert; the tool-change dialog’s block',
  'spindle.notIdle': 'a gate: the Spindle tab chip’s (i)',
  'spindle.runOwns': 'a gate: the Spindle tab chip’s (i)',
  'spindle.manual': 'the “Speed set by hand” label’s (i)',
  'spindle.laser': 'the “Laser mode” label’s (i)',
  'spindle.refused':
    'the refusal banner’s (i) and alert text (ErrorMessage, RL10: its title is `refusedTitle`)',
  'machineSettings.noMachine': 'the “No machine” label’s (i)',
  'machineSettings.planCopy': 'the “Library machine” label’s (i)',
  'machineSettings.bedGate.notHomed': 'a gate: Bed holes › Measure’s chip (i) and tooltips',
  'machineSettings.bedGate.notIdle': 'a gate: Bed holes › Measure’s chip (i) and tooltips',
  'machineSettings.bedGate.noTravel': 'a gate: Bed holes › Measure’s chip (i) and tooltips',
  'quickSlots.slotTip': 'the slot’s tooltip',
  'guard.noItems': 'the workholding label’s (i)',
  'guard.notHomed': 'the workholding label’s (i)',
  'guard.zeroUnset': 'the workholding label’s (i)',
  'guard.zeroStale': 'the workholding label’s (i)',
  'guard.setupChange': 'the setup-change dialog; the workholding label’s (i)',
  'guard.trusted': 'the workholding label’s (i)',
  'guard.unchecked': 'the workholding label’s (i)',
  'guard.zUnset': 'the workholding label’s (i); the tool-change dialog',
  'guard.moveHit': 'a Go to’s or touch-off’s finding, in their dialogs',
  'guard.moveDeeper': 'a Go to’s or touch-off’s finding, in their dialogs',
  'guard.anywayPastOnce': 'a Go to’s or touch-off’s finding, in their dialogs',
  'guard.clearanceSays': 'the clearance chip’s polite announcement',
  'guard.toolChangeChecks': 'the tool-change dialog',
  'setupChange.picture': 'the setup-change dialog',
  'setupChange.zeroText': 'the setup-change dialog',
  'setupChange.zeroCorner': 'the setup-change dialog',
  'setupChange.offsetCorner': 'the setup-change dialog',
  'setupChange.push': 'the setup-change dialog',
  'setupChange.align.pending': 'a gate: the reason chips’ (i) and descriptions',
  'setupChange.align.handover': 'the setup-change dialog',
  'setupChange.align.handoverDone': 'the setup-change dialog',
  'recovery.goTo': 'the Go to confirmation of the recovery panel (a dialog, RecoveryGoTo)',
}
/**
 * Hardening DF228 RL10 (Plan): every group of `planMessages` is a panel group and is checked, as
 * Run's, except the dialog groups below; `PLAN_EXEMPT` lists keys of panel groups that render only
 * in a dialog, as hidden text, or as a field's validation error, each read off the components
 * (docs/modes/run-layout.md#implementation-rl10-plan). Plan's dialogs (Export, Remove plan, the
 * discard confirmations, Pick from bed holes' Apply) share their groups with panel strings, so
 * none is a dialog group: their keys are listed one by one. Not checked here: `findingText` (a
 * finding's sentence is its content, ui.md#labels-not-sentences-df228).
 */
const PLAN_DIALOG_GROUPS: Readonly<Record<string, string>> = {}
const PLAN_EXEMPT: Readonly<Record<string, string>> = {
  'stale.rowOffInDesign': 'the off row’s tooltip and its visually hidden text (SetupList)',
  'machine.choose': 'the Plan the part card (a dialog, PlanStart): Create plan’s reason',
  'machine.empty':
    'the Plan the part card (a dialog, PlanStart); the Machine section’s (i) beside “No machines in the library”',
  'reorder.moved': 'the reorder announcement (polite live region)',
  'workholding.xyFromInfo': 'a position field’s (i) (Workholding, DF125 `fromInfo`)',
  'workholding.zFromInfo': 'a height field’s (i) (Workholding, DF125 `fromInfo`)',
  'export.softLimitChecked': 'the gCode exported dialog',
  'export.softLimitNotChecked': 'the gCode exported dialog',
  'export.zHeadroomChecked': 'the gCode exported dialog',
  'export.zHeadroomNotChecked': 'the gCode exported dialog',
  'export.zHeadroomPartly': 'the gCode exported dialog',
  'export.linksNote': 'the gCode exported dialog',
  'export.noWarnings': 'the gCode exported dialog’s warning list',
  'export.regenerated': 'the gCode exported dialog',
  'inspector.strategy.cutDepthTooShallow':
    'the Cut depth field’s validation error (field errors keep their sentence app-wide)',
}

/**
 * Hardening DF228 RL10 (Design): every Design catalogue is checked whole, as Run's and Plan's
 * panel groups (docs/modes/run-layout.md#implementation-rl10-design). Paths start with the
 * catalogue's name. `DESIGN_DIALOG_GROUPS` render only in a modal dialog; `DESIGN_EXEMPT` lists
 * keys that render only in a dialog, as hidden text (a field's or group's (i), a tooltip, a
 * description, an accessible name, a screen-reader summary, an announcement), or as a field's
 * validation error or a refusal (both keep their sentence app-wide), each read off the components.
 * RL10's app-wide part: toasts are labels, ErrorMessage shows a title with the catalogue's
 * sentence behind its (i), so no `pending:` entry is left.
 */
const DESIGN_CATALOGUES: Readonly<Record<string, string>> = {
  'design.ts': 'designMessages',
  'shape.ts': 'shapeMessages',
  'chamfer.ts': 'chamferMessages',
  'engraving.ts': 'engravingMessages',
  'line.ts': 'lineMessages',
  'snap.ts': 'snapMessages',
  'reference.ts': 'referenceMessages',
  'import.ts': 'importMessages',
  'dfm.ts': 'dfmMessages',
  'inspector.ts': 'inspectorMessages',
  'viewport.ts': 'viewportMessages',
}
const DESIGN_DIALOG_GROUPS: Readonly<Record<string, string>> = {
  'designMessages.features.pattern.presetDescriptions': 'the Pattern presets dialog',
  'designMessages.features.pattern.heatsinkDescriptions': 'the Pattern presets dialog (Heat sink)',
  'designMessages.features.pattern.slotCut': 'the Pattern presets dialog’s field notes',
  'designMessages.features.pattern.channelCut': 'the Pattern presets dialog’s field notes',
  'engravingMessages.presetDescriptions': 'the Engraved pattern presets dialog',
  'shapeMessages.importReport': 'the drawing import report and options dialogs',
  'shapeMessages.offset': 'the Offset dialog',
  'importMessages.unsupported': 'the unsupported-file dialog (ImportHost)',
  'importMessages.model': 'the model import dialog',
  'importMessages.recreate': 'the Recreate operations dialog',
}
const FIELD_TIP = 'a field’s or group’s (i) tip (`info`)'
const SR_SUMMARY = 'the viewport’s screen-reader summary (visually hidden)'
const REFUSAL = 'a refusal (ReorderStatus, an alert or a row’s reason): keeps its sentence'
const why = (paths: readonly string[], reason = FIELD_TIP): Record<string, string> =>
  Object.fromEntries(paths.map((k) => [k, reason]))
const DESIGN_EXEMPT: Readonly<Record<string, string>> = {
  'designMessages.describe':
    'the Add menu item’s tooltip (shown beside the highlighted item, DF18) and its description: hidden text, as a tooltip (RL10)',
  ...why(
    ['side', 'outline', 'inner', 'width', 'angle', 'flat', 'clearance'].map(
      (k) => `designMessages.features.joint.${k}Note`,
    ),
  ),
  ...why(
    ['radial', 'alternate', 'stacked', 'through', 'chamferSide', 'chamfer'].map(
      (k) => `designMessages.features.pattern.${k}Note`,
    ),
    'a field’s (i) tip (RL10: no longer a note in the support area)',
  ),
  ...why(
    [
      'fluteNote',
      'chipsNote',
      'noFit',
      'tallFins',
      'pinFluteNote',
      'pinChipsNote',
      'noPinFit',
      'tallPins',
      'countNote',
      'centreNote',
      'noRadialFit',
      'tallHub',
    ].map((k) => `designMessages.features.pattern.${k}`),
    'the Pattern presets dialog’s field notes',
  ),
  'designMessages.features.cloneReasons':
    'the Clones source rule’s reasons: the row menu leaves Make clones out instead (not shown)',
  'designMessages.features.referenced': REFUSAL,
  'designMessages.features.readOnly': 'the read-only reason’s visually hidden text',
  'designMessages.features.clones.overLimit':
    'the rows group’s error read-out (an error keeps its sentence)',
  ...why(
    ['flipInfo', 'aboutInfo', 'referenceInfo', 'atInfo'].map(
      (k) => `designMessages.features.clones.mirror.${k}`,
    ),
  ),
  'designMessages.features.clones.mirror.noReference': 'the Reference field’s validation error',
  ...why(
    ['last', 'refNotHere', 'refOwn', 'refSelf', 'refFacing', 'refGone', 'oneOf'].map(
      (k) => `designMessages.features.clones.mirror.${k}`,
    ),
    REFUSAL,
  ),
  'designMessages.features.clones.alongNoShape': 'a menu entry’s disabled reason (its tooltip)',
  'designMessages.features.clones.removeLast': 'a disabled button’s tooltip',
  'designMessages.features.clones.hints': 'the row fields’ (i) tips (CloneRowList `infoOf`)',
  'designMessages.features.clones.countError': 'the Count field’s validation error',
  'designMessages.features.clones.removeLastSource': 'a disabled button’s tooltip',
  'designMessages.features.clones.readOnly': 'the read-only reason’s visually hidden text',
  'designMessages.features.clones.summary': SR_SUMMARY,
  'designMessages.features.clones.selectedInstance': SR_SUMMARY,
  'designMessages.features.clones.draftSummary': SR_SUMMARY,
  ...why(
    [
      'slottedInfo',
      'slotLengthInfo',
      'overallInfo',
      'hexCornerRadiusInfo',
      'hexRoughingInfo',
      'tapDrillSimple',
    ].map((k) => `designMessages.features.hole.${k}`),
  ),
  'designMessages.stock.libraryEmpty': 'the Stock dialog',
  'designMessages.stock.materialLocked': 'the Stock dialog',
  'designMessages.stock.unchanged': 'the Stock dialog’s disabled button tooltip',
  'designMessages.stock.saveFailed': 'the Stock dialog',
  'designMessages.stock.editNote': 'the Stock dialog',
  'designMessages.setup.copyNote': 'the part-setup dialog',
  'designMessages.setup.noPart': 'the empty state’s (i) (EmptyState, RL10)',
  'designMessages.parts.inUse': 'a menu entry’s disabled reason',
  'designMessages.parts.noCut': 'a menu entry’s disabled reason',
  'designMessages.split.intro': 'the Split group’s (i)',
  'designMessages.split.readOnly': 'the “Read-only piece” (i) and a menu entry’s disabled reason',
  'designMessages.split.noStock': 'a menu entry’s disabled reason',
  'designMessages.split.viewportSummary': SR_SUMMARY,
  'designMessages.reorder.moved': 'the reorder announcement (polite live region)',
  'designMessages.reorder.surfaceFirst': REFUSAL,
  'designMessages.reorder.edgeFirst': REFUSAL,
  'designMessages.reorder.insideFeature': REFUSAL,
  'designMessages.navigator.offTitle': 'the Off marker’s tooltip',
  'designMessages.navigator.offFollows': 'the Off marker’s tooltip',
  'designMessages.navigator.cutTitle': 'the cut marker’s tooltip',
  'designMessages.navigator.cutByRunTitle': 'the cut marker’s tooltip; Already cut’s (i) (RL10)',
  'designMessages.navigator.cutChangedTitle': 'the cut marker’s tooltip; Already cut’s (i) (RL10)',
  'designMessages.navigator.cutFieldInfo': FIELD_TIP,
  'designMessages.navigator.multi.usedBy': REFUSAL,
  'designMessages.inspector.bandWidthInfo': FIELD_TIP,
  'designMessages.inspector.anchorFormula': 'the Anchor field’s (i) and description (RL10)',
  'designMessages.inspector.roundInfo': FIELD_TIP,
  'designMessages.inspector.throughInfo': FIELD_TIP,
  'designMessages.inspector.openNeedsOn':
    'the Side field’s error, or its (i) once the open path is cut On (RL10)',
  'designMessages.inspector.picker.importUsed': 'the drawing import’s report (a dialog)',
  'designMessages.inspector.picker.importNotUsed': 'the drawing import’s report (a dialog)',
  'designMessages.inspector.picker.sideSetOn':
    'the drawing import’s report (a dialog); the toast is `sideSetOnShort`',
  'designMessages.inspector.picker.placeAsDrawnOriented': 'the shape picker’s option description',
  'designMessages.inspector.picker.placeAsDrawnAlready': 'the shape picker’s option description',
  'designMessages.inspector.picker.roundFitSmaller': 'the shape picker’s option note',
  'designMessages.inspector.picker.roundAtLargest': 'the shape picker’s option note',
  'designMessages.inspector.picker.noRoundFix': 'the shape picker’s option description',
  'designMessages.inspector.picker.roundTooLarge': 'the Shape field’s validation error',
  'designMessages.tool.newToolNote': 'the Tool list’s option description (a popup)',
  'designMessages.tool.generalizedNote': 'the Tool list’s option description (a popup)',
  'designMessages.tool.currentUnfit': 'the Tool list’s option description (a popup)',
  'designMessages.face.summary': SR_SUMMARY,
  'designMessages.slotTravel': SR_SUMMARY,
  'designMessages.editedShapeUsers': SR_SUMMARY,
  'designMessages.lineMergeRings': SR_SUMMARY,
  'designMessages.chamferFindingRings': SR_SUMMARY,
  'designMessages.pickEdges': SR_SUMMARY,
  'designMessages.selectionSummary': SR_SUMMARY,
  'designMessages.construction.summary': SR_SUMMARY,
  ...why(
    ['groupInfo', 'patternGroupInfo', 'wallInfo', 'floorInfo', 'skinInfo'].map(
      (k) => `designMessages.roughing.${k}`,
    ),
  ),
  'shapeMessages.navigator.empty': 'the Shapes dialog and the Shape Editor window’s list',
  'shapeMessages.navigator.offsetOpen': 'a menu entry’s disabled reason',
  'shapeMessages.navigator.offsetFailed': 'a menu entry’s disabled reason',
  'shapeMessages.inspector.lastItem': 'a disabled button’s accessible name',
  'shapeMessages.segments.keys': 'the segment table’s description (visually hidden)',
  'shapeMessages.view.keys': 'the flat view’s description (visually hidden)',
  'shapeMessages.view.locked': 'a locked handle’s accessible name and tooltip',
  ...why(
    ['depthNote', 'diameterNote', 'edgeSideNote', 'cornerLiftNote', 'sideNote'].map(
      (k) => `chamferMessages.${k}`,
    ),
  ),
  'chamferMessages.noEdge': 'the Edge choice’s refusal reason',
  'chamferMessages.sectionLabel': 'the section sketch’s accessible name',
  'chamferMessages.wallSectionLabel': 'the section sketch’s accessible name',
  ...why(
    ['motif', 'fit', 'tileFit', 'layout', 'gap', 'radial', 'levels'].map(
      (k) => `engravingMessages.${k}Note`,
    ),
  ),
  ...why(
    ['points', 'through', 'parallel', 'wall', 'path', 'ramp', 'levels', 'blend'].map(
      (k) => `lineMessages.${k}Note`,
    ),
  ),
  'lineMessages.legend': 'the depth legend’s accessible name (role img)',
  'snapMessages.measure.summary': SR_SUMMARY,
  'referenceMessages.tools.belowFace': 'the “No floor yet” chip’s (i) and the button’s description',
  'referenceMessages.tools.viewportHoles': SR_SUMMARY,
  'referenceMessages.compare.legendText': 'the compare legend’s accessible name (role img)',
  'referenceMessages.compare.viewport': SR_SUMMARY,
  'referenceMessages.viewport': SR_SUMMARY,
  'viewportMessages.shownView': SR_SUMMARY,
  'viewportMessages.pickCancelled': 'a polite announcement (visually hidden)',
  'viewportMessages.restShaded': SR_SUMMARY,
  'viewportMessages.inProcessStock': SR_SUMMARY,
  'viewportMessages.simStock': SR_SUMMARY,
  'viewportMessages.keys': SR_SUMMARY,
}

/**
 * Hardening DF228 RL10 (app-wide): further catalogues checked whole, as Design's
 * (docs/modes/run-layout.md#implementation-rl10-app-wide). `APP_EXEMPT` lists keys that render
 * only as hidden text, each with where.
 */
const APP_CATALOGUES: Readonly<Record<string, string>> = {
  'deviation.ts': 'deviationMessages',
  'help.ts': 'helpMessages',
}
const APP_EXEMPT: Readonly<Record<string, string>> = {
  'deviationMessages.marked': SR_SUMMARY,
}

function designExempt(path: string): string | undefined {
  const all = { ...DESIGN_DIALOG_GROUPS, ...DESIGN_EXEMPT }
  const hit = Object.keys(all).find((k) => path === k || path.startsWith(`${k}.`))
  return hit === undefined ? undefined : all[hit]
}

/**
 * Hardening DF228 RL10 (Library window and status bar): `libraryMessages` is checked whole, as the
 * Design catalogues (the Library window, the quick New tool / New machine dialogs and Run's Machine
 * settings tab, which shares the machine form;
 * docs/modes/run-layout.md#implementation-rl10-library-window-and-status-bar).
 * `LIBRARY_DIALOG_GROUPS` render only in a modal dialog; `LIBRARY_EXEMPT` lists keys that render
 * only in a dialog, as hidden text (a field's (i) tip, a chip's (i), a tooltip, an alert's hidden
 * text) or as a validation error, each read off the components; `pending:` marks ErrorMessage text
 * (RL10's app-wide part).
 */
const LIBRARY_DIALOG_GROUPS: Readonly<Record<string, string>> = {
  'machine.grblImport':
    'the Import GRBL settings dialog (its trigger “Import $$…” is a label; `saveFirst` is the disabled trigger’s tooltip)',
}
const LIBRARY_EXEMPT: Readonly<Record<string, string>> = {
  failed: 'the New tool and New machine dialogs’ error (LibraryFormBody)',
  saveFailed: 'the save error banner’s (i) and alert text (ErrorMessage shows its code’s title)',
  nameTaken: 'the Name field’s soft warning (a validation message keeps its sentence)',
  'window.hasVariants': 'the disabled Remove…’s tooltip',
  'window.conflictStale': 'the “Changed elsewhere” (i) and the alert’s visually hidden text',
  'window.conflictRemoved': 'the “Removed elsewhere” (i) and the alert’s visually hidden text',
  ...why(
    [
      'overallLengthNote',
      'stickoutNote',
      'shankNote',
      'holder.choiceNote',
      'taperAngleNote',
      'largeEndNote',
    ].map((k) => `tool.${k}`),
  ),
  'tool.presets.recommendedNoClass':
    'the “No material” chip’s (i) and the Recommended checkbox’s description',
  'tool.presets.recommendedBadTool':
    'the “Tool values invalid” chip’s (i) and the Recommended checkbox’s description',
  ...why(
    [
      'accelerationNote',
      'junctionDeviationNote',
      'arcToleranceNote',
      'stepsPerMmNote',
      'controllerRangeNote',
      'minSpeedNote',
      'powerNote',
      'homingCornerNote',
      'pullOffNote',
      'toolChangeZNote',
      'toolChangeXNote',
      'noseToTableNote',
      'spoilboardThicknessNote',
      'probePlateSizeNote',
      'probePlateThicknessNote',
      'probeWallOffsetNote',
      'probeTipDiameterNote',
      'probeFastFeedNote',
      'probeSlowFeedNote',
      'probeRetractNote',
      'probeCarriage3dNote',
      'holder.choiceNote',
      'holder.notes',
      'bed.firstNote',
      'bed.pitchNote',
      'bed.omitNote',
      'bed.threadNote',
      'bed.insertsNote',
      'bed.boltNote',
    ].map((k) => `machine.${k}`),
  ),
  'machine.accelerationAll': 'the Acceleration fields’ validation error',
  'machine.stepsPerMmAll': 'the Steps per mm fields’ validation error',
  'machine.bed.none': 'the “No pattern” label’s (i)',
  'machine.bed.countError': 'the Columns or Rows field’s validation error',
  'machine.bed.pasteBadLines': 'the Extra holes paste dialog’s validation error',
  'machine.bed.pasteTooMany': 'the Extra holes paste dialog’s validation error',
  'stock.thicknessNote': FIELD_TIP,
  ...why(
    [
      'topInfo',
      'gripInfo',
      'studInfo',
      'jawHeightInfo',
      'maxOpeningInfo',
      'headHeightInfo',
      'threadInfo',
      'thicknessInfo',
    ].map((k) => `workholding.${k}`),
  ),
}

function libraryExempt(path: string): string | undefined {
  const all = { ...LIBRARY_DIALOG_GROUPS, ...LIBRARY_EXEMPT }
  const hit = Object.keys(all).find((k) => path === k || path.startsWith(`${k}.`))
  return hit === undefined ? undefined : all[hit]
}

/**
 * RL10 (status bar): the strings the status bar and its popovers show besides findings (which
 * have titles, `FINDING_TITLES`; Design's and Plan's counts and evaluation chips are checked with
 * their catalogues). Each entry: a catalogue and its groups checked whole.
 */
const STATUS_BAR: readonly { file: string; root: string; groups: readonly string[] }[] = [
  // save state, units, the agent indicator and its popover, the jobs' labels
  { file: 'shell.ts', root: 'shellMessages', groups: ['status', 'agents', 'jobs'] },
]
/** Single keys of other catalogues the status bar's popovers show. */
const STATUS_BAR_KEYS: Readonly<Record<string, readonly string[]>> = {
  // the warnings popover's note while Plan's checks wait for Apply
  'apply.ts': ['checksOutdated'],
}

function planExempt(path: string): string | undefined {
  const hit = Object.keys(PLAN_EXEMPT).find((k) => path === k || path.startsWith(`${k}.`))
  return hit === undefined ? undefined : PLAN_EXEMPT[hit]
}

/** Keys whose strings are hidden text (an (i), a tooltip, a description, an announcement). */
const HIDDEN_KEY = /^(info|hint|tips)$|Hint|Tip$|[dD]escription$|Region$|^announce/

/** The `RUN_EXEMPT` entry covering a key path, if any. */
function exempt(path: string): string | undefined {
  const hit = Object.keys(RUN_EXEMPT).find((k) => path === k || path.startsWith(`${k}.`))
  return hit === undefined ? undefined : RUN_EXEMPT[hit]
}

/** An expression without its `as const` / `satisfies` wrappers. */
function unwrap(e: ts.Expression): ts.Expression {
  while (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e))
    e = e.expression
  return e
}

/** The top-level group names of the messages object `root` (`runMessages`) in `text`. */
function runGroups(text: string, root = 'runMessages'): string[] {
  const source = ts.createSourceFile('messages.ts', text, ts.ScriptTarget.Latest)
  let out: string[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === root &&
      node.initializer !== undefined &&
      ts.isObjectLiteralExpression(unwrap(node.initializer))
    ) {
      out = (unwrap(node.initializer) as ts.ObjectLiteralExpression).properties
        .filter((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p))
        .filter((p) => ts.isObjectLiteralExpression(p.initializer))
        .map((p) => (ts.isIdentifier(p.name) ? p.name.text : '?'))
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return out
}

/** `group.key.key` paths of the panel strings of `root` (`runMessages`) in `text` that end in a full stop. */
function sentencesOnScreen(
  text: string,
  groups: readonly string[] | null,
  root = 'runMessages',
): string[] {
  const source = ts.createSourceFile('messages.ts', text, ts.ScriptTarget.Latest)
  const out: string[] = []
  const name = (p: ts.PropertyName): string =>
    ts.isIdentifier(p) || ts.isStringLiteral(p) || ts.isNumericLiteral(p) ? p.text : '?'
  /** The texts a value can end with: a string, a template's tail, a branch's or a body's. */
  const endings = (e: ts.Node): string[] => {
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text]
    if (ts.isTemplateExpression(e)) return [e.templateSpans.at(-1)?.literal.text ?? '']
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e))
      return endings(e.expression)
    if (ts.isConditionalExpression(e)) return [...endings(e.whenTrue), ...endings(e.whenFalse)]
    if (ts.isArrowFunction(e)) return ts.isBlock(e.body) ? [] : endings(e.body)
    return []
  }
  const walk = (obj: ts.ObjectLiteralExpression, path: readonly string[]) => {
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue
      const key = name(p.name)
      if (HIDDEN_KEY.test(key)) continue
      let v: ts.Expression = p.initializer
      while (ts.isAsExpression(v) || ts.isSatisfiesExpression(v)) v = v.expression
      if (ts.isObjectLiteralExpression(v)) walk(v, [...path, key])
      else if (endings(v).some((t) => /(^|[^.])\.$/.test(t))) out.push([...path, key].join('.'))
    }
  }
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === root &&
      node.initializer !== undefined &&
      ts.isObjectLiteralExpression(unwrap(node.initializer))
    ) {
      const obj = unwrap(node.initializer) as ts.ObjectLiteralExpression
      // `groups` null: the whole catalogue, top-level strings included (RL10 Design)
      if (groups === null) return walk(obj, [])
      for (const p of obj.properties)
        if (
          ts.isPropertyAssignment(p) &&
          groups.includes(name(p.name)) &&
          ts.isObjectLiteralExpression(unwrap(p.initializer))
        )
          walk(unwrap(p.initializer) as ts.ObjectLiteralExpression, [name(p.name)])
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return out
}

describe('labels, not sentences (DF228 RL4)', () => {
  const runText = readFileSync(join(MESSAGES, 'run.ts'), 'utf8')
  const groups = runGroups(runText)

  it('Run panel strings outside info, hint and description keys end without a full stop', () => {
    const panel = groups.filter((g) => RUN_DIALOG_GROUPS[g] === undefined)
    const found = sentencesOnScreen(runText, panel)
    expect(found.filter((k) => exempt(k) === undefined)).toEqual([])
  })

  it('every dialog group and exemption names a group of runMessages', () => {
    for (const g of Object.keys(RUN_DIALOG_GROUPS)) expect(groups).toContain(g)
    for (const k of Object.keys(RUN_EXEMPT)) expect(groups).toContain(k.split('.')[0])
  })

  // DF228, DF198 BH3 and RL10: every Plan panel group (navigator, inspectors, workholding, tiling)
  it('Plan panel strings outside info, hint and description keys end without a full stop', () => {
    const planText = readFileSync(join(MESSAGES, 'plan.ts'), 'utf8')
    const groups = runGroups(planText, 'planMessages')
    const panel = groups.filter((g) => PLAN_DIALOG_GROUPS[g] === undefined)
    for (const g of Object.keys(PLAN_DIALOG_GROUPS)) expect(groups).toContain(g)
    for (const k of Object.keys(PLAN_EXEMPT)) expect(panel).toContain(k.split('.')[0])
    const found = sentencesOnScreen(planText, panel, 'planMessages')
    expect(found.filter((k) => planExempt(k) === undefined)).toEqual([])
  })

  // DF228 RL10 (findings): a finding card shows its title; the sentence sits behind the (i)
  it('finding titles are labels: no full stop, short', () => {
    // read off the source (this node-side test does not import the renderer catalogue)
    const planText = readFileSync(join(MESSAGES, 'plan.ts'), 'utf8')
    const block = planText.slice(
      planText.indexOf('export const FINDING_TITLES'),
      planText.indexOf('export const UNKNOWN_FINDING_TITLE'),
    )
    const titles = [...block.matchAll(/:\s*'([^']*)'/g)].map((m) => m[1]!)
    expect(titles.length).toBeGreaterThan(60)
    expect(titles.filter((t) => /[.!?:;]$/.test(t))).toEqual([])
    expect(titles.filter((t) => t.length > 40)).toEqual([])
  })

  // RL10 (Library window): the whole library catalogue, Run's Machine settings tab included
  // (DF228 copy sweep: Tool setter; DF198 BH7: Bed holes' empty state and Measure)
  const libraryFound = sentencesOnScreen(
    readFileSync(join(MESSAGES, 'library.ts'), 'utf8'),
    null,
    'libraryMessages',
  )

  it('Library strings outside info, hint and description keys end without a full stop', () => {
    expect(libraryFound.filter((k) => libraryExempt(k) === undefined)).toEqual([])
  })

  it('every Library dialog group and exemption still names a sentence', () => {
    for (const k of [...Object.keys(LIBRARY_DIALOG_GROUPS), ...Object.keys(LIBRARY_EXEMPT)])
      expect(
        libraryFound.some((f) => f === k || f.startsWith(`${k}.`)),
        k,
      ).toBe(true)
  })

  it('status-bar strings end without a full stop', () => {
    for (const { file, root, groups } of STATUS_BAR) {
      const text = readFileSync(join(MESSAGES, file), 'utf8')
      for (const g of groups) expect(runGroups(text, root)).toContain(g)
      expect(sentencesOnScreen(text, groups, root)).toEqual([])
    }
    for (const [file, keys] of Object.entries(STATUS_BAR_KEYS)) {
      const text = readFileSync(join(MESSAGES, file), 'utf8')
      for (const k of keys) expect(text).toContain(`${k}:`)
      const root = text.match(/export const (\w+Messages)/)![1]!
      const found = sentencesOnScreen(text, null, root)
      expect(found.filter((f) => keys.includes(f))).toEqual([])
    }
  })

  it('every Plan exemption still names a sentence', () => {
    const planText = readFileSync(join(MESSAGES, 'plan.ts'), 'utf8')
    const found = sentencesOnScreen(planText, runGroups(planText, 'planMessages'), 'planMessages')
    for (const k of Object.keys(PLAN_EXEMPT))
      expect(found.some((f) => f === k || f.startsWith(`${k}.`))).toBe(true)
  })

  // RL10 (Design): every Design catalogue, whole
  const design = Object.entries(DESIGN_CATALOGUES).map(([file, root]) => {
    const text = readFileSync(join(MESSAGES, file), 'utf8')
    return { root, found: sentencesOnScreen(text, null, root).map((k) => `${root}.${k}`) }
  })

  it('Design panel strings outside info, hint and description keys end without a full stop', () => {
    for (const { found } of design)
      expect(found.filter((k) => designExempt(k) === undefined)).toEqual([])
  })

  it('every Design dialog group and exemption still names a sentence', () => {
    const all = design.flatMap((d) => d.found)
    for (const k of [...Object.keys(DESIGN_DIALOG_GROUPS), ...Object.keys(DESIGN_EXEMPT)])
      expect(
        all.some((f) => f === k || f.startsWith(`${k}.`)),
        k,
      ).toBe(true)
  })

  // RL10 (app-wide): the deviation panel's catalogue, whole
  const app = Object.entries(APP_CATALOGUES).map(([file, root]) => {
    const text = readFileSync(join(MESSAGES, file), 'utf8')
    return sentencesOnScreen(text, null, root).map((k) => `${root}.${k}`)
  })

  it('app-wide catalogues end their panel strings without a full stop', () => {
    const found = app.flat()
    expect(found.filter((k) => APP_EXEMPT[k] === undefined)).toEqual([])
    for (const k of Object.keys(APP_EXEMPT)) expect(found, k).toContain(k)
  })

  // RL10 (app-wide): ErrorMessage's titles (the error registry) and the DFM titles at a field
  it('error and DFM titles are labels: no full stop, short', () => {
    const registry = readFileSync(join(MESSAGES, '../../../shared/errors/codes.ts'), 'utf8')
    const errors = [...registry.matchAll(/^ {4}title: '([^']*)'/gm)].map((m) => m[1]!)
    expect(errors.length).toBe([...registry.matchAll(/^ {4}userMessage:/gm)].length)
    const dfmText = readFileSync(join(MESSAGES, 'dfm.ts'), 'utf8')
    const block = dfmText.slice(
      dfmText.indexOf('export const DFM_TITLES'),
      dfmText.indexOf('export const UNKNOWN_DFM_TITLE'),
    )
    const dfm = [...block.matchAll(/:\s*'([^']*)'/g)].map((m) => m[1]!)
    expect(dfm.length).toBeGreaterThan(50)
    // RL10 (DFM cards): `design.split` by its rule
    const splitBlock = dfmText.slice(
      dfmText.indexOf('export const SPLIT_TITLES'),
      dfmText.indexOf('function splitTitle'),
    )
    const split = [...splitBlock.matchAll(/:\s*'([^']*)'/g)].map((m) => m[1]!)
    expect(split.length).toBeGreaterThan(10)
    for (const titles of [errors, dfm, split]) {
      expect(titles.filter((t) => /[.!?:;]$/.test(t))).toEqual([])
      expect(titles.filter((t) => t.length > 40)).toEqual([])
    }
  })

  // RL10 (DFM cards): a warning card built in Design or Plan (a function returning a
  // `WarningView`, or any object whose `text` is `dfmMessages.text(…)`) carries a `title`, so the
  // card shows the title and its sentence sits behind the (i) (WarningList)
  it('every DFM and warning card has a title', () => {
    const modes = join(MESSAGES, '../modes')
    const files = readdirSync(modes, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .map((f) => join(modes, f))
    const untitled: string[] = []
    let cards = 0
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
      const check = (o: ts.ObjectLiteralExpression) => {
        cards++
        const names = o.properties.map((p) => p.name?.getText(source))
        if (!names.includes('title') && !o.properties.some(ts.isSpreadAssignment))
          untitled.push(
            `${file.split('/src/').pop()}:${source.getLineAndCharacterOfPosition(o.pos).line + 1}`,
          )
      }
      const visit = (node: ts.Node) => {
        // `(…): WarningView => ({ … })` and `function f(…): WarningView { return { … } }`
        if (ts.isFunctionLike(node) && node.type?.getText(source) === 'WarningView') {
          const body = (node as ts.FunctionLikeDeclarationBase).body
          const returned = (e: ts.Node | undefined) => {
            let x = e
            while (x !== undefined && ts.isParenthesizedExpression(x)) x = x.expression
            if (x !== undefined && ts.isObjectLiteralExpression(x)) check(x)
          }
          if (body !== undefined && !ts.isBlock(body)) returned(body)
          else
            body?.statements.forEach((st) => {
              if (ts.isReturnStatement(st)) returned(st.expression)
            })
        } else if (
          ts.isObjectLiteralExpression(node) &&
          node.properties.some(
            (p) =>
              ts.isPropertyAssignment(p) &&
              p.name.getText(source) === 'text' &&
              p.initializer.getText(source).startsWith('dfmMessages.text('),
          )
        )
          check(node)
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
    expect(cards).toBeGreaterThan(10)
    expect(untitled).toEqual([])
  })

  it('reads catalogues written `as const`', () => {
    const text = "export const designMessages = { a: { b: 'Ready.' }, c: 'Fine.' } as const"
    expect(runGroups(text, 'designMessages')).toEqual(['a'])
    expect(sentencesOnScreen(text, null, 'designMessages')).toEqual(['a.b', 'c'])
  })

  it('finds a sentence on screen, and lets hidden text and other groups be', () => {
    const text = [
      'export const runMessages = {',
      "  navigator: { a: 'Ready', b: 'Ready.', info: { c: 'Fine.' }, dHint: 'Fine.',",
      "    e: (x: string) => `Go ${x}.`, f: 'Wait…', g: { h: (n: number) => n > 1 ? 'A' : 'B.' } },",
      "  dialog: { title: 'Fine.' },",
      '}',
    ].join('\n')
    expect(sentencesOnScreen(text, ['navigator'])).toEqual([
      'navigator.b',
      'navigator.e',
      'navigator.g.h',
    ])
  })
})

describe('copy', () => {
  it.each(FILES.map((f) => [f.split('/src/')[1]!, f]))(
    '%s writes an ellipsis as “…”, never "..."',
    (_, file) => {
      expect(literals(file).filter((s) => s.includes('...'))).toEqual([])
    },
  )
})
