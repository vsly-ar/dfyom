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
 * (i), a tooltip, a description, an announcement, a reason chip's (i). `pending:` marks panel text
 * not converted yet (what the DF228 copy sweep left).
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
    'pending: the navigator’s refusal banner (ErrorMessage text; RL10 gives ErrorMessage a title and an (i) app-wide)',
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
  recovery:
    'pending: the inspector’s recovery panel (a guided checklist after an interruption) still explains in sentences; its sub-dialogs keep them',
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
 * The `libraryMessages` keys Run's Machine settings tab shows (the machine form, variant `run`),
 * checked like Run's panel groups (the Library window itself is RL10's app-wide sweep). DF228
 * copy sweep: Tool setter; hardening DF198 BH7: Bed holes' empty state and Measure.
 */
const LIBRARY_RUN_PANEL: readonly RegExp[] = [
  /^machine\.toolSetter/,
  /^machine\.bed\.noneShort$/,
  /^machine\.bed\.measure\./,
]

function planExempt(path: string): string | undefined {
  const hit = Object.keys(PLAN_EXEMPT).find((k) => path === k || path.startsWith(`${k}.`))
  return hit === undefined ? undefined : PLAN_EXEMPT[hit]
}

/** Keys whose strings are hidden text (an (i), a tooltip, a description, an announcement). */
const HIDDEN_KEY = /^(info|hint)$|Hint|Tip$|[dD]escription$|Region$|^announce/

/** The `RUN_EXEMPT` entry covering a key path, if any. */
function exempt(path: string): string | undefined {
  const hit = Object.keys(RUN_EXEMPT).find((k) => path === k || path.startsWith(`${k}.`))
  return hit === undefined ? undefined : RUN_EXEMPT[hit]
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
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      out = node.initializer.properties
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
  groups: readonly string[],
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
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const p of node.initializer.properties)
        if (
          ts.isPropertyAssignment(p) &&
          groups.includes(name(p.name)) &&
          ts.isObjectLiteralExpression(p.initializer)
        )
          walk(p.initializer, [name(p.name)])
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

  // DF228 copy sweep and DF198 BH7: the machine form's strings in Run's Machine settings tab
  it('Machine settings strings from the library catalogue end without a full stop', () => {
    const libraryText = readFileSync(join(MESSAGES, 'library.ts'), 'utf8')
    expect(runGroups(libraryText, 'libraryMessages')).toContain('machine')
    const found = sentencesOnScreen(libraryText, ['machine'], 'libraryMessages')
    const shown = found.filter((k) => LIBRARY_RUN_PANEL.some((r) => r.test(k)))
    expect(shown).toEqual([])
    // the patterns name keys that exist (a rename would empty the check)
    for (const key of ['toolSetterClear', 'toolSetterCalibrateZShort'])
      expect(libraryText).toContain(`${key}:`)
    expect(libraryText).toMatch(/measure: \{/)
  })

  it('every Plan exemption still names a sentence', () => {
    const planText = readFileSync(join(MESSAGES, 'plan.ts'), 'utf8')
    const found = sentencesOnScreen(planText, runGroups(planText, 'planMessages'), 'planMessages')
    for (const k of Object.keys(PLAN_EXEMPT))
      expect(found.some((f) => f === k || f.startsWith(`${k}.`))).toBe(true)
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
