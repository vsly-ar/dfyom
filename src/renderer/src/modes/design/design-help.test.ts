// Design's (i)s are help tips (DF229 HL6): every (i) in Design mode shows a compact tip with More ›
// to a help article, so none passes a bare string. A source check over the Design components: each
// `<Info>`'s children and each `info={…}` go through a catalogue's `tips` group (a field's tip),
// `designTip(topic, …)` (a state or reason with its topic's article) or a component that wraps its
// string itself (listed below). Doc: docs/plans/proposal-help-tips.md#4-slices (HL6)
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = join(process.cwd(), 'src/renderer/src/modes/design')
const TIPPED = /\btips\b|\bdesignTip\b/

/**
 * `info` props whose component makes the help tip itself (`designTip` inside), or that pass a tip
 * through, by file and the prop's text (`'*'`: the whole file).
 */
const WRAPPED: Readonly<Record<string, readonly string[]>> = {
  // operations (stock, part, operation inspectors, tools, faces)
  // (spacer)
  // features (holes, patterns, engraved patterns, joints, clones)
  // (spacer)
  // split parts, navigator, import
  // (spacer)
  // shapes and reference
  'TipCheckbox.tsx': ['tip'], // its `tip` prop is typed HelpTip
  'SegmentList.tsx': ["TIPS[row < 0 ? 'startFillet' : 'fillet']"], // TIPS is Record<TipKey, HelpTip>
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

describe('Design (i)s are help tips (DF229 HL6)', () => {
  it('every (i) in Design mode passes a help tip with More ›', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
    const bare = files.flatMap((f) => bareTips(f, readFileSync(join(DIR, f), 'utf8')))
    expect(bare).toEqual([])
  })

  it('the check finds a bare (i)', () => {
    expect(bareTips('X.tsx', '<Info label="a">{m.text}</Info>')).toHaveLength(1)
    expect(bareTips('X.tsx', '<Info label="a">{designTip(\'hole\', m.text)}</Info>')).toEqual([])
    expect(bareTips('X.tsx', '<Field info={m.hint} />')).toHaveLength(1)
    expect(bareTips('X.tsx', '<Field info={t.tips.depth} />')).toEqual([])
  })
})
