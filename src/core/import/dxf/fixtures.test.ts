// The committed DXF fixtures (IM0) are the writer's output: a changed generator shows here.
// Regenerate: DFYOM_WRITE_DXF_FIXTURES=1 npx vitest run src/core/import/dxf/fixtures.test.ts
import { describe, expect, it } from 'vitest'
import { DXF_FIXTURES } from './testing/fixtures'

interface NodeProcess {
  readonly env: Readonly<Record<string, string | undefined>>
  getBuiltinModule(id: 'node:fs'): {
    readFileSync(path: URL, encoding: 'utf8'): string
    writeFileSync(path: URL, text: string): void
  }
}
const proc = (globalThis as unknown as { process: NodeProcess }).process
const fs = proc.getBuiltinModule('node:fs')
const url = (name: string) => new URL(`./__fixtures__/${name}.dxf`, import.meta.url)

describe('DXF fixtures', () => {
  for (const [name, text] of Object.entries(DXF_FIXTURES))
    it(`${name}.dxf is the generator's output`, () => {
      if (proc.env['DFYOM_WRITE_DXF_FIXTURES'] === '1') fs.writeFileSync(url(name), text)
      expect(fs.readFileSync(url(name), 'utf8')).toBe(text)
    })
})
