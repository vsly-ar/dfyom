import { describe, expect, it } from 'vitest'
import { GRBL_SETTINGS } from '../run/grbl/settings-catalog'
import { parseArticle } from './article'
import { helpLibrary } from './bundled'
import { createHelpLibrary, HELP_HOME } from './library'

const article = (body: string, header = 'title: T\nsection: Terms') =>
  `---\n${header}\n---\n\n${body}\n`

describe('help articles (DF229)', () => {
  it('the bundled articles parse, link and are reachable', () => {
    const lib = helpLibrary()
    expect(lib.problems).toEqual([])
    expect(lib.get(HELP_HOME)?.title).toBe('Getting started')
  })

  it('every GRBL setting has its article with the source notice', () => {
    const lib = helpLibrary()
    for (const n of GRBL_SETTINGS.keys()) {
      const a = lib.get(`grbl-${n}`)
      expect(a?.section, `grbl-${n}`).toBe('GRBL settings')
      expect(a?.grbl).toContain(n)
      expect(a?.sources[0]?.licence).toBe('GPL-3.0-or-later')
    }
  })

  it('resolves ids, titles and aliases folded, with anchors', () => {
    const lib = helpLibrary()
    expect(lib.resolve('Homing')).toEqual({ id: 'homing' })
    expect(lib.resolve('limit switch')).toEqual({ id: 'limit-switch' })
    expect(lib.resolve('$27')).toEqual({ id: 'grbl-27' })
    expect(lib.resolve('homing#settings')).toEqual({ id: 'homing', anchor: 'settings' })
    expect(lib.resolve('nothing here')).toBeUndefined()
  })

  it('search puts an exact code first and finds headings', () => {
    const lib = helpLibrary()
    const hits = lib.search('$27')
    expect(hits[0]?.id).toBe('grbl-27')
    expect(hits.map((h) => h.id)).toContain('pull-off')
    expect(lib.search('when to home')[0]).toMatchObject({ id: 'homing', anchor: 'when-to-home' })
    expect(lib.search('  ')).toEqual([])
  })

  it('backlinks and see also', () => {
    const lib = helpLibrary()
    expect(lib.seeAlso('pull-off').map((a) => a.id)).toContain('homing')
    expect(lib.linkedFrom('pull-off').map((a) => a.id)).toContain('homing')
    expect(lib.index()[0]?.section).toBe('Getting started')
  })

  it('a summary is the first sentence', () => {
    expect(helpLibrary().get('pull-off')?.summary).toMatch(/^The pull-off is .*\.$/)
  })

  it('refuses HTML, links, images and web addresses', () => {
    for (const body of [
      '<b>x</b>',
      '[x](other)',
      '![x](a.png)',
      'see https://example.com',
      'text\n\n<div>x</div>',
    ])
      expect(parseArticle('x', article(body)).isErr(), body).toBe(true)
  })

  it('refuses a bad header', () => {
    expect(parseArticle('x', 'no header').isErr()).toBe(true)
    expect(parseArticle('x', article('b', 'title: T\nsection: Nowhere')).isErr()).toBe(true)
    expect(parseArticle('x', article('b', 'title: T\nsection: Terms\ncolour: red')).isErr()).toBe(
      true,
    )
    expect(parseArticle('Bad_Id', article('b')).isErr()).toBe(true)
    const src = 'title: T\nsection: Terms\nsources:\n  - only a title'
    expect(parseArticle('x', article('b', src)).isErr()).toBe(true)
  })

  it('parses tables, lists and crosslinks with escaped pipes', () => {
    const a = parseArticle(
      'x',
      article('| A | B |\n| - | - |\n| [[y\\|why]] | 2 |\n\n- one [[z#h]]\n- two'),
    ).unwrap()
    expect(a.body.map((b) => b.kind)).toEqual(['table', 'list'])
    expect(a.links).toEqual([{ target: 'y' }, { target: 'z', anchor: 'h' }])
  })

  it('reports broken links, missing anchors, orphans and shared aliases', () => {
    const lib = createHelpLibrary({
      'a/getting-started.md': article('[[b]] [[c#nope]] [[gone]]', 'title: Start\nsection: Terms'),
      'a/b.md': article('B.', 'title: B\nsection: Terms\naliases: shared'),
      'a/c.md': article('C.', 'title: C\nsection: Terms\naliases: shared'),
      'a/d.md': article('D.', 'title: D\nsection: Terms'),
    })
    expect(lib.problems.join('\n')).toMatch(/\[\[gone\]\] resolves to no article/)
    expect(lib.problems.join('\n')).toMatch(/names no heading/)
    expect(lib.problems.join('\n')).toMatch(/d: no article links to it/)
    expect(lib.problems.join('\n')).toMatch(/alias "shared"/)
  })
})
