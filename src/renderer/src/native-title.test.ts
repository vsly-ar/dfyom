// No native `title` on buttons (DF229, HLQ8): a button's tooltip is the shared `Tooltip` (name and
// shortcut, one short line where the action is not obvious), never the browser's own: that one is
// unstyled, waits the OS delay, never shows on keyboard focus and is read inconsistently. The check
// starts in HL4 (Run converted); the allow-list holds the areas not yet converted and only shrinks,
// empty by HL7. Truncated names keep their reveal (`TruncatedText`, HL7) and are not buttons.
// Doc: docs/conventions/ui.md#copy-and-terminology, docs/plans/proposal-help-tips.md#27-tests
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const DIR = 'src/renderer/src'
const TEST = /\.test\.tsx$/

/**
 * Files that still put a native `title` on a button, with how many (HL5 Plan, HL6 Design, HL7 the
 * rest). A count may only go down; a file reaching 0 leaves the list.
 */
const ALLOWED: Readonly<Record<string, number>> = {
  'library/BedHolesGroup.tsx': 1,
  'library/BedMeasure.tsx': 2,
  'library/GrblImportDialog.tsx': 1,
  'library/ItemEditor.tsx': 1,
  'library/ItemTable.tsx': 1,
  'library/MachineFields.tsx': 2,
  'modes/design/DesignNavigator.tsx': 2,
  'modes/design/ReferenceTools.tsx': 2,
  'modes/design/ShapePicker.tsx': 1,
  'modes/design/SplitSection.tsx': 8,
  'modes/design/StockSetup.tsx': 1,
  'modes/plan/AlignmentFields.tsx': 2,
  'modes/plan/PassOrder.tsx': 1,
  'modes/plan/Placement.tsx': 2,
  'modes/plan/SetupInspector.tsx': 1,
  'modes/plan/SetupList.tsx': 1,
  'modes/plan/Workholding.tsx': 2,
  'modes/plan/workbench/PassesTab.tsx': 3,
  'shell/project/StartPanel.tsx': 1,
  'viewport/AlignmentLayer.tsx': 1,
  'viewport/PickTargets.tsx': 1,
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
  let count = 0
  const open = /<(Button|button)(?=[\s>/])/g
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

describe('native title on buttons (DF229, HLQ8)', () => {
  it('no button outside the allow-list has a native title, and the list only shrinks', () => {
    const found: Record<string, number> = {}
    for (const path of files(join(ROOT, DIR))) {
      const n = titledButtons(readFileSync(path, 'utf8'))
      if (n > 0) found[relative(join(ROOT, DIR), path)] = n
    }
    const over = Object.entries(found).filter(([f, n]) => n > (ALLOWED[f] ?? 0))
    expect(over, 'use the shared Tooltip instead of title=').toEqual([])
    // a converted file leaves the list (and a count that went down is lowered)
    const stale = Object.entries(ALLOWED).filter(([f, n]) => (found[f] ?? 0) < n)
    expect(stale, 'lower or remove these allow-list entries').toEqual([])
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
})
