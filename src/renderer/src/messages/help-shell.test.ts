// Help tips of HL7 (DF229): the Settings dialog, the start panel, the status bar, the toolpath
// legend and the Library's disabled reasons keep the copy rules, reach their articles, and every
// control tooltip line of the main toolbar, the viewport and the Library is short with no full stop.
// A separate file from help.test.ts, which the Plan slice (HL5) extends at the same time.
// Doc: docs/plans/proposal-help-tips.md#27-tests, docs/conventions/info-tips.md#copy-rules
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { helpLibrary } from '../../../core/help/bundled'
import { helpTipProblems, lineProblems, unresolvedLinks } from '../test/help-rules'
import type { HelpTip } from '../ui/info/help-tip'
import { libraryMessages } from './library'
import { projectMessages } from './project'
import { runMessages, runTip } from './run'
import { shellMessages } from './shell'
import { viewportMessages } from './viewport'

const S = shellMessages.settingsDialog
const settingsTips: Record<string, HelpTip> = {
  ...S.tips,
  homeConfirmNone: S.homeConfirmTip(0),
  homeConfirmSome: S.homeConfirmTip(2),
  allowAgentsOff: S.allowAgentsTip(undefined),
  allowAgentsOn: S.allowAgentsTip(43117),
}
/** The visible label each Settings tip sits beside. */
const settingsLabel = (key: string): string => {
  const own = (S as unknown as Record<string, unknown>)[key.replace(/(None|Some|Off|On)$/, '')]
  return typeof own === 'string' ? own : key
}

describe('HL7 help tips (DF229)', () => {
  it('Settings: every tip keeps the copy rules, has More › and reaches its heading', () => {
    const problems = Object.entries(settingsTips).flatMap(([k, tip]) =>
      helpTipProblems(tip, settingsLabel(k)).map((p) => `${k}: ${p}`),
    )
    expect(problems).toEqual([])
    expect(unresolvedLinks(settingsTips)).toEqual([])
  })

  it('start panel, status bar, toolpath legend and the Run inputs keep the rules', () => {
    const tips: Record<string, HelpTip> = {
      ...projectMessages.start.tips,
      save: shellMessages.status.saveTip,
      units: shellMessages.status.unitsTip,
      legend: viewportMessages.toolpath.legendTip,
      inputs: runTip('inputs', runMessages.dro.inputsHint),
    }
    const problems = Object.entries(tips).flatMap(([k, tip]) =>
      helpTipProblems(tip, k).map((p) => `${k}: ${p}`),
    )
    expect(problems).toEqual([])
    expect(unresolvedLinks(tips)).toEqual([])
  })

  it('control tooltip lines are one short line without a full stop (proposal § 2.1)', () => {
    const lines = {
      ...prefixed('shell', shellMessages.controlTips),
      ...prefixed('viewport', viewportMessages.controlTips),
      ...prefixed('legend', viewportMessages.toolpath.groupLine),
      ...prefixed('library', libraryMessages.controlTips),
      legendToggle: viewportMessages.toolpath.toggleLine,
    }
    expect(Object.keys(lines).length).toBeGreaterThan(20)
    expect(lineProblems(lines)).toEqual([])
  })

  it('every <Term id> in the renderer reaches an article', () => {
    const lib = helpLibrary()
    const missing: string[] = []
    for (const path of tsxFiles(join(process.cwd(), 'src/renderer/src')))
      for (const m of readFileSync(path, 'utf8').matchAll(/<Term\s+id="([^"]+)"/g))
        if (lib.resolve(m[1]!.split('#')[0]!) === undefined) missing.push(`${path}: ${m[1]}`)
    expect(missing).toEqual([])
  })

  it('the rules catch a bad line and a bad tip', () => {
    expect(lineProblems({ a: 'Saves the file.', b: 'x'.repeat(61), c: 'Fine' })).toEqual([
      'a: full stop',
      'b: 61 > 60',
    ])
    expect(helpTipProblems({ what: 'Theme of the app' }, 'Theme')).toEqual([
      'what repeats the label',
      'what ends without a full stop',
      'no More ›',
    ])
    expect(unresolvedLinks({ t: { what: 'See [[no-such-article]].' } })).toEqual([
      't: [[no-such-article]]',
    ])
  })
})

function prefixed(prefix: string, o: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [`${prefix}.${k}`, v]))
}

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return tsxFiles(path)
    return name.endsWith('.tsx') && !name.endsWith('.test.tsx') ? [path] : []
  })
}
