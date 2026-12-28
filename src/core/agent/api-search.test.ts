// api_search on ordinary words (AI2): the query set of api-search.fixture.ts.
// Spec: docs/architecture/llm-api.md#search
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { createAppScopeRegistry, createProjectRegistry } from '../commands/registry'
import { buildApi } from './api'
import { CHECK, FIRST, TOP, TUNE, type SearchCase } from './api-search.fixture'
import { SEARCH_WORDS } from './search-words'
import { SESSION_TOOLS } from './session'
import { buildAgentTools } from './tools'

const tools = expectOk(
  buildAgentTools(
    { app: expectOk(createAppScopeRegistry()), project: expectOk(createProjectRegistry()) },
    SESSION_TOOLS,
  ),
)
const api = buildApi(tools)

const missed = (cases: readonly SearchCase[]) =>
  cases
    .filter(([query, ...anyOf]) => {
      const top = api.search({ query }).functions.slice(0, TOP)
      return !top.some((f) => anyOf.includes(f.name))
    })
    .map(([query]) => query)

describe('api_search finds functions by ordinary words', () => {
  it(`every query the words were chosen with has its function in the first ${TOP}`, () => {
    expect(missed(TUNE)).toEqual([])
  })

  it('the function that does it comes first, before those about it (DF1565)', () => {
    for (const [query, name] of FIRST)
      expect(api.search({ query }).functions[0]!.name, query).toBe(name)
  })

  it('so do at least 95 % of the queries kept aside', () => {
    const m = missed(CHECK)
    expect(m.length, m.join(', ')).toBeLessThanOrEqual(Math.floor(CHECK.length * 0.05))
  })

  it('the fixture and the synonyms name functions that exist', () => {
    const names = tools.map((t) => t.name)
    for (const [query, ...anyOf] of [...FIRST, ...TUNE, ...CHECK])
      for (const n of anyOf) expect(names, query).toContain(n)
    for (const key of Object.keys(SEARCH_WORDS))
      expect(
        names.some((n) => (key.endsWith('.') ? n.startsWith(key) : n === key)),
        key,
      ).toBe(true)
  })
})
