// The primer survives a client's cut (AI4); the guide holds the rest, by topic.
// Spec: docs/architecture/llm-api.md#primer-and-guide
import { describe, expect, it } from 'vitest'
import {
  CODE_PRIMER,
  GUIDE_TOPICS,
  guideText,
  PRIMER,
  PRIMER_MAX_CHARS,
  PRIMER_SAFE_CHARS,
} from './primer'

describe('primer', () => {
  it.each([
    ['all', PRIMER],
    ['code', CODE_PRIMER],
  ])(
    '%s: no client cuts it, and what keeps material and machine safe stands first',
    (_mode, text) => {
      expect(text.length).toBeLessThanOrEqual(PRIMER_MAX_CHARS)
      const first = text.slice(0, PRIMER_SAFE_CHARS)
      for (const s of ['confirm: true', 'acceptOvercut', 'warnings', 'api_search', 'real machine'])
        expect(first, s).toContain(s)
      for (const t of GUIDE_TOPICS) expect(text, t.id).toContain(t.id)
    },
  )

  it('serves every topic in both listings, and no other', () => {
    for (const t of GUIDE_TOPICS)
      for (const mode of ['all', 'code'] as const)
        expect(guideText(t.id, mode)?.length, t.id).toBeGreaterThan(100)
    expect(guideText('nope', 'code')).toBeUndefined()
  })
})
