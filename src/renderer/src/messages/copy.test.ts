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

// Hardening DF228 RL4: labels, not sentences (docs/conventions/ui.md#labels-not-sentences-df228-draft,
// docs/modes/run-layout.md#44-copy-catalogue). Outside dialogs a panel shows labels, values and
// short status words; explanations live under `info` keys or in hidden text (`…Hint`, `…Tip`,
// descriptions, announcements), which may be sentences. Scoped to Run's panel catalogues for now
// (RL10 extends it to every catalogue).
const RUN_PANEL_GROUPS = [
  'navigator',
  'progress',
  'dro',
  'stockCorner',
  'overrides',
  'completed',
  'quickCuts',
]
// Hardening DF198 BH3: the Plan setup inspector's bed-hole pick, labels from the start; BH4: its
// bed bolts.
const PLAN_PANEL_GROUPS = ['bedPick', 'bedBolt']
/** Keys whose strings are hidden text (an (i), a tooltip, a description, an announcement). */
const HIDDEN_KEY = /^(info|hint)$|Hint|Tip$|[dD]escription$|Region$|^announce/
/** Reviewed exceptions: a sentence-final full stop on screen, on purpose (none yet). */
const ALLOWED: readonly string[] = []

/** `group.key.key` paths of the panel strings of `root` in `text` that end in a full stop. */
function sentencesOnScreen(
  text: string,
  groups: readonly string[],
  root: string = 'runMessages',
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
  it('Run panel strings outside info, hint and description keys end without a full stop', () => {
    const found = sentencesOnScreen(
      readFileSync(join(MESSAGES, 'run.ts'), 'utf8'),
      RUN_PANEL_GROUPS,
    )
    expect(found.filter((k) => !ALLOWED.includes(k))).toEqual([])
  })

  it('Plan panel strings (DF198 BH3 bedPick, BH4 bedBolt) outside info and hint keys end without a full stop', () => {
    const found = sentencesOnScreen(
      readFileSync(join(MESSAGES, 'plan.ts'), 'utf8'),
      PLAN_PANEL_GROUPS,
      'planMessages',
    )
    expect(found).toEqual([])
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
