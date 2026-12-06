// Wiki links in tips and articles (DF229). Doc: docs/conventions/info-tips.md#term-links
import { describe, expect, it } from 'vitest'
import { splitWikiLinks, wikiLinks, wikiPlainText } from './wiki-link'

describe('wiki links', () => {
  it('splits text and links: target, anchor, shown text', () => {
    expect(splitWikiLinks('[[Homing]] backs off to release the [[limit switch]].')).toEqual([
      { kind: 'link', target: 'Homing', text: 'Homing' },
      { kind: 'text', text: ' backs off to release the ' },
      { kind: 'link', target: 'limit switch', text: 'limit switch' },
      { kind: 'text', text: '.' },
    ])
    expect(wikiLinks('see [[homing#pull-off|pull-off]] and [[g0|G0]]')).toEqual([
      { kind: 'link', target: 'homing', anchor: 'pull-off', text: 'pull-off' },
      { kind: 'link', target: 'g0', text: 'G0' },
    ])
  })

  it('reads as plain text', () => {
    expect(wikiPlainText('Max X rate, also for [[g0|G0]] rapids.')).toBe(
      'Max X rate, also for G0 rapids.',
    )
    expect(wikiPlainText('No links here.')).toBe('No links here.')
    expect(splitWikiLinks('')).toEqual([])
  })

  it('leaves single brackets and unclosed links as text', () => {
    expect(splitWikiLinks('[a] [[b')).toEqual([{ kind: 'text', text: '[a] [[b' }])
  })
})
