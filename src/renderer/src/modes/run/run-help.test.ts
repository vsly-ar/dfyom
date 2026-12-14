// Run's (i)s are help tips (DF229 HL4): every (i) in Run mode shows a compact tip with More › to a
// help article, so none passes a bare string. A source check over the Run components: each
// `<Info>`'s children and each `info={…}` go through `runTips` (a section's tip), `runTip(topic, …)`
// (a state or reason with its topic's article), `grblHelp` or a component that wraps its string
// itself (listed below). Doc: docs/plans/proposal-help-tips.md#4-slices (HL4)
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = join(process.cwd(), 'src/renderer/src/modes/run')
const TIPPED = /\brunTips?\b|\bgrblHelp\b/

/**
 * `info` props whose component makes the help tip itself (`runTip` inside), or that pass a tip
 * through, by file and the prop's text.
 */
const WRAPPED: Readonly<Record<string, readonly string[]>> = {
  // Line (`topic`, default resume) and its callers' strings
  'RecoveryPanel.tsx': ['*'],
  // Fact: `runTip('quickCuts', info)` inside
  'QuickCutsPanel.tsx': ['w.message'],
  // LengthField passes its callers' tip through
  'AirPass.tsx': ['info'],
  'ScratchOutlineDialog.tsx': [
    'm.info.groove(size(groove), unit)',
    'm.info.zBelow(f(top), f(s.bottom), unit)',
    'm.info.start',
    'm.info.skip(n.message)',
    'n.message',
    'w.message',
    // SO6: the Surface row
    'm.info.followed(f(s.surface.maxDz), f(s.surface.range), unit)',
    'mapRecord === undefined ? m.info.noMap : m.info.notFollowed',
  ],
  // the controller table's caller passes a help tip (MachineSettingsGroup)
  'ControllerSettingsTable.tsx': ['hint'],
  // Section's `info` (TipContent; its callers' `info={…}` are checked)
  'RunNavigator.tsx': ['info'],
  // Head's `info` (typed HelpTip)
  'SimulationPanel.tsx': ['info'],
}

/** The text of a balanced `{…}` starting at `from` (the `{`). */
function braced(text: string, from: number): string {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return text.slice(from + 1, i)
  }
  return text.slice(from + 1)
}

/** The `<Info …>children</Info>` and `info={…}` texts of a component file that pass no help tip. */
function bareTips(file: string, text: string): string[] {
  const wrapped = WRAPPED[file] ?? []
  const out: string[] = []
  for (const m of text.matchAll(/<Info\b[\s\S]*?>([\s\S]*?)<\/Info>/g)) {
    const children = m[1]!.trim()
    if (
      !TIPPED.test(children) &&
      !wrapped.includes('*') &&
      !wrapped.includes(children.slice(1, -1))
    )
      out.push(`${file}: <Info>${children.slice(0, 60)}`)
  }
  for (const m of text.matchAll(/\binfo=\{/g)) {
    const value = braced(text, m.index + m[0].length - 1).trim()
    if (!TIPPED.test(value) && !wrapped.includes('*') && !wrapped.includes(value))
      out.push(`${file}: info={${value.slice(0, 60)}}`)
  }
  return out
}

describe('Run (i)s are help tips (DF229 HL4)', () => {
  it('every (i) in Run mode passes a help tip with More ›', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
    const bare = files.flatMap((f) => bareTips(f, readFileSync(join(DIR, f), 'utf8')))
    expect(bare).toEqual([])
  })

  it('the check finds a bare (i)', () => {
    expect(bareTips('X.tsx', '<Info label="a">{m.text}</Info>')).toHaveLength(1)
    expect(bareTips('X.tsx', '<Info label="a">{runTip(\'jog\', m.text)}</Info>')).toEqual([])
    expect(bareTips('X.tsx', '<Field info={m.hint} />')).toHaveLength(1)
    expect(bareTips('X.tsx', '<Section info={runTips.jog} />')).toEqual([])
  })
})
