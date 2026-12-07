// No native `title` on buttons (DF229, HLQ8): a button's tooltip is the shared `Tooltip` (name and
// shortcut, one short line where the action is not obvious), never the browser's own: that one is
// unstyled, waits the OS delay, never shows on keyboard focus and is read inconsistently. The check
// starts in HL4 (Run converted); the allow-list holds the areas not yet converted and only shrinks:
// since HL7 only Plan (HL5) is left. HL7 adds the same check for every HTML element (`<span title>`,
// `<li title>`, …): a truncated name reveals itself with `TruncatedText`, a marker or a count with
// the shared `Tooltip`.
// Doc: docs/conventions/ui.md#copy-and-terminology, docs/plans/proposal-help-tips.md#27-tests
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const DIR = 'src/renderer/src'
const TEST = /\.test\.tsx$/

/**
 * Files that still put a native `title` on a button, with how many (HL5 Plan; Design and the rest
 * are done, HL6 and HL7). A count may only go down; a file reaching 0 leaves the list.
 */
const ALLOWED: Readonly<Record<string, number>> = {
  'modes/plan/AlignmentFields.tsx': 2,
  'modes/plan/PassOrder.tsx': 1,
  'modes/plan/Placement.tsx': 2,
  'modes/plan/SetupInspector.tsx': 1,
  'modes/plan/SetupList.tsx': 1,
  'modes/plan/Workholding.tsx': 2,
  'modes/plan/workbench/PassesTab.tsx': 3,
}

/**
 * DF229 HL7: files that still put a native `title` on an HTML element (`span`, `li`, `div`, `p`,
 * `button`, …), with how many; only Plan's (HL5). Same rule: a count may only go down.
 */
const ALLOWED_ELEMENTS: Readonly<Record<string, number>> = {
  'modes/plan/ClassBreakdown.tsx': 1,
  'modes/plan/ExportDialog.tsx': 1,
  'modes/plan/PlanNavigator.tsx': 1,
  'modes/plan/PlanSummary.tsx': 1,
  'modes/plan/SetupList.tsx': 14,
  'modes/plan/ToolChanges.tsx': 3,
  'modes/plan/workbench/PassesTab.tsx': 4,
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__golden__' ? [] : files(path)
    return name.endsWith('.tsx') && !TEST.test(name) && !name.endsWith('.gallery.tsx') ? [path] : []
  })
}

/**
 * The opening tags of `<Button …>` and `<button …>` in `text` that carry a `title` attribute (at
 * the tag's own level, not inside an attribute's `{…}`).
 */
function titledButtons(text: string): number {
  return titledTags(text, /<(Button|button)(?=[\s>/])/g)
}

/** The same for every HTML element: a lower-case tag (`<span title>`, `<li title>`). */
function titledElements(text: string): number {
  return titledTags(text, /<([a-z][a-zA-Z0-9]*)(?=[\s>/])/g)
}

function titledTags(text: string, open: RegExp): number {
  let count = 0
  for (let m = open.exec(text); m !== null; m = open.exec(text)) {
    let depth = 0
    let quote: string | null = null
    let attrs = ''
    for (let i = m.index + m[0].length; i < text.length; i++) {
      const c = text[i]!
      if (quote !== null) {
        if (c === quote) quote = null
        if (depth === 0) attrs += ' '
        continue
      }
      if (c === '"' || c === "'" || c === '`') {
        quote = c
        continue
      }
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (depth === 0 && c === '>') break
      attrs += depth === 0 ? c : ' '
    }
    if (/(^|\s)title\s*=/.test(attrs)) count++
  }
  return count
}

/** Each file's count of `count(text)`, checked against `allowed` both ways. */
function check(count: (text: string) => number, allowed: Readonly<Record<string, number>>) {
  const found: Record<string, number> = {}
  for (const path of files(join(ROOT, DIR))) {
    const n = count(readFileSync(path, 'utf8'))
    if (n > 0) found[relative(join(ROOT, DIR), path)] = n
  }
  const over = Object.entries(found).filter(([f, n]) => n > (allowed[f] ?? 0))
  // a converted file leaves the list (and a count that went down is lowered)
  const stale = Object.entries(allowed).filter(([f, n]) => (found[f] ?? 0) < n)
  return { over, stale }
}

describe('native title on buttons (DF229, HLQ8)', () => {
  it('no button outside the allow-list has a native title, and the list only shrinks', () => {
    const { over, stale } = check(titledButtons, ALLOWED)
    expect(over, 'use the shared Tooltip instead of title=').toEqual([])
    expect(stale, 'lower or remove these allow-list entries').toEqual([])
  })

  it('no HTML element outside Plan has a native title (HL7)', () => {
    const { over, stale } = check(titledElements, ALLOWED_ELEMENTS)
    expect(over, 'a truncated name: TruncatedText; anything else: the shared Tooltip').toEqual([])
    expect(stale, 'lower or remove these allow-list entries').toEqual([])
  })

  it('only Plan is left (HL7)', () => {
    const lists = [...Object.keys(ALLOWED), ...Object.keys(ALLOWED_ELEMENTS)]
    expect(lists.filter((f) => !f.startsWith('modes/plan/'))).toEqual([])
  })

  it('Run has no native title on a button (HL4)', () => {
    const run = Object.keys(ALLOWED).filter((f) => f.startsWith('modes/run/'))
    expect(run).toEqual([])
  })

  it('the check finds what it looks for', () => {
    expect(titledButtons('<Button size="sm" title={m.x} onClick={f}>Go</Button>')).toBe(1)
    expect(titledButtons('<button\n  type="button"\n  title="Go"\n>')).toBe(1)
    expect(titledButtons('<Button onClick={() => f({ title: 1 })}>Go</Button>')).toBe(0)
    expect(titledButtons('<Button aria-label="title=x">Go</Button>')).toBe(0)
    expect(titledButtons('<ButtonGroup title="x">')).toBe(0)
    expect(titledButtons('<span title={path}>')).toBe(0)
    expect(titledButtons('<Button a={x > 1 ? 2 : 3} title="t" />')).toBe(1)
  })

  it('the element check finds what it looks for', () => {
    expect(titledElements('<span title={path}>')).toBe(1)
    expect(titledElements('<li key={p} title={m.inputNames[p]}>')).toBe(1)
    expect(titledElements('<button\n  type="button"\n  title="Go"\n>')).toBe(1)
    // components take `title` as a prop of their own (a panel's heading, a dialog's title)
    expect(titledElements('<Panel title="Operations">')).toBe(0)
    expect(titledElements('<TruncatedText full={path}>{name}</TruncatedText>')).toBe(0)
    expect(titledElements('<span className={s} data-x={f({ title: 1 })}>')).toBe(0)
    expect(titledElements('<span aria-label="title=x">')).toBe(0)
    expect(titledElements('a < b && c > d')).toBe(0)
  })
})
