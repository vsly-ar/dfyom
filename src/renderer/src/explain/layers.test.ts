// The import rules of the (i) layers (hardening DF228 RL5, docs/conventions/info-tips.md, "Layers"),
// checked on the source text like a lint rule (adopted from cnc-code `src/cnc-ui/layers.test.ts`):
// `ui/info/` and `ui/explain/` are React only, with no CNC knowledge; `explain/` may use `src/core`
// and `ui/`, never a mode, the stores, the shell or the viewport. ESLint's `layers/no-import-from`
// enforces the same on relative imports. Runs in the node test project (it reads the files).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/** src/renderer/src */
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return files(p)
    return /\.tsx?$/.test(name) ? [p] : []
  })
}

/** Every module a file imports (static, dynamic and type imports, and re-exports). */
export function imports(file: string): string[] {
  const text = readFileSync(file, 'utf8')
  const found = [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!)
  // a relative import is checked by where it lands, relative to src/renderer/src
  return found.map((m) =>
    m.startsWith('.') ? relative(SRC, resolve(dirname(file), m)).replaceAll('\\', '/') : m,
  )
}

/** The imports of a layer's files that match one of `banned`, as "file: module". */
function offenders(layer: string, banned: RegExp[]): string[] {
  return files(join(SRC, layer)).flatMap((f) =>
    imports(f)
      .filter((m) => banned.some((b) => b.test(m)))
      .map((m) => `${relative(SRC, f)}: ${m}`),
  )
}

const MODES_STORES_VIEW = [/^modes\//, /^state\//, /^shell\//, /^viewport\//, /zustand/, /three/]

describe('(i) layer imports', () => {
  it('ui/info and ui/explain import no core, CNC view, mode, store, shell or viewport', () => {
    for (const layer of ['ui/info', 'ui/explain'])
      expect(offenders(layer, [/^\.\.\/\.\.\/core\//, /^explain\//, ...MODES_STORES_VIEW])).toEqual(
        [],
      )
  })

  it('explain/ (the CNC views) imports no mode, store, shell or viewport', () => {
    expect(offenders('explain', MODES_STORES_VIEW)).toEqual([])
  })

  it('finds a banned import when there is one', () => {
    // guards the check itself: a mode imports the run store and the core
    const run = imports(join(SRC, 'modes/run/RunNavigator.tsx'))
    expect(run.some((m) => /^modes\/run\/run-store$/.test(m))).toBe(true)
    expect(run.some((m) => /^\.\.\/\.\.\/core\//.test(m))).toBe(true)
  })
})
