// The concept table: complete (every operation and feature kind has a row), the same in the doc,
// and one quick cell of each column; the whole columns are in table-*.test.ts (heavy).
// Doc: docs/architecture/concept-table.md
import { describe, expect, it } from 'vitest'
import { BUILT_IN_KIND_NAMES } from '../../design/feature'
import { OperationDtoSchema } from '../../design/part.dto'
import { CONCEPTS } from './concepts.fixture'
import { FEATURES } from './features.fixture'
import { cellIt, REFUSED } from './table.fixture'

interface NodeProcess {
  getBuiltinModule(id: 'node:fs'): { readFileSync(path: URL, encoding: 'utf8'): string }
}
const fs = (globalThis as unknown as { process: NodeProcess }).process.getBuiltinModule('node:fs')
const DOC = new URL('../../../../docs/architecture/concept-table.md', import.meta.url)

describe('the concept table', () => {
  it('has a row for every kind of operation and feature', () => {
    const operations = OperationDtoSchema.options.map((o) => o.shape.kind.value)
    const rows = new Set(Object.values(FEATURES).map((f) => f.kind))
    expect([...rows].sort()).toEqual([...operations, ...BUILT_IN_KIND_NAMES].sort())
  })

  it('says the same as its doc', () => {
    const cells = (line: string) =>
      line
        .split('|')
        .slice(1, -1)
        .map((x) => x.trim())
    const lines = fs
      .readFileSync(DOC, 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('|'))
      .map(cells)
    const head = lines.findIndex((l) => l[0] === 'Feature')
    const concepts = Object.keys(CONCEPTS)
    const features = Object.keys(FEATURES)
    expect(lines[head]).toEqual(['Feature', ...concepts])
    expect(lines.slice(head + 2, head + 2 + features.length)).toEqual(
      features.map((f) => [f, ...concepts.map((c) => REFUSED[f]?.[c] ?? '✓')]),
    )
  })
})

describe('one cell of each column', () => {
  cellIt('line', 'plain')
  cellIt('facing of an area', 'frame')
  cellIt('mark', 'clone')
  cellIt('line', 'mirror')
  cellIt('mark', 'tile')
  cellIt('drilling', 'second side')
  cellIt('chamfer', 'plane')
  cellIt('mark', 'split')
  cellIt('line', 'mark')
  cellIt('line', 'neighbour')
})
