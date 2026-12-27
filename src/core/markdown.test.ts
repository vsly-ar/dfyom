// Doc: docs/modes/notes.md#shown-safely
import { describe, expect, it } from 'vitest'
import type { HelpBlock } from './help/article'
import { markdownBlocks } from './markdown'

const text = (value: string) => ({ kind: 'text', text: value })
const p = (...children: object[]) => ({ kind: 'paragraph', children })

describe('markdownBlocks (DF1533)', () => {
  it('reads paragraphs, lists, emphasis, code and tables', () => {
    expect(
      markdownBlocks('# Tool\n\nUse the **1/4"** at `F500`\n\n- one\n- two\n\n|a|b|\n|-|-|\n|1|2|'),
    ).toEqual([
      p({ kind: 'strong', children: [text('Tool')] }),
      p(text('Use the '), { kind: 'strong', children: [text('1/4"')] }, text(' at '), {
        kind: 'code',
        text: 'F500',
      }),
      { kind: 'list', ordered: false, items: [[p(text('one'))], [p(text('two'))]] },
      {
        kind: 'table',
        align: [null, null],
        head: [[text('a')], [text('b')]],
        rows: [[[text('1')], [text('2')]]],
      },
    ])
  })

  it('keeps raw HTML as text', () => {
    expect(markdownBlocks('<img src=x onerror=alert(1)>')).toEqual([
      p(text('<img src=x onerror=alert(1)>')),
    ])
    expect(markdownBlocks('a <b onclick="x()">b</b>')).toEqual([
      p(text('a '), text('<b onclick="x()">'), text('b'), text('</b>')),
    ])
  })

  it('shows a link as its text and address, an image as its alternative text', () => {
    expect(markdownBlocks('[the docs](https://example.com/a)')).toEqual([
      p(text('the docs'), text(' (https://example.com/a)')),
    ])
    expect(markdownBlocks('<https://example.com>')).toEqual([p(text('https://example.com'))])
    expect(markdownBlocks('[x](javascript:alert(1))')).toEqual([
      p(text('x'), text(' (javascript:alert(1))')),
    ])
    expect(markdownBlocks('![clamp](https://example.com/a.png)')).toEqual([p(text('clamp'))])
    expect(markdownBlocks('[a][b]\n\n[b]: https://example.com')).toEqual([
      p(text('[a][b]')),
      p(text('[b]: https://example.com')),
    ])
  })

  it('ends at a depth: a note of nothing but quotes', () => {
    const depth = (b: HelpBlock | undefined): number =>
      b?.kind === 'quote' ? 1 + depth(b.children[0]) : 0
    expect(depth(markdownBlocks('>'.repeat(4000))[0])).toBeLessThan(12)
    expect(() => markdownBlocks('*a '.repeat(1300))).not.toThrow()
    expect(() => markdownBlocks('['.repeat(4000))).not.toThrow()
  })
})
