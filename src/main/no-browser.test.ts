// No browser (DF229, HLQ2): the app never opens a web page. Help, sources and tips stay inside the
// app (sources show their address as copyable text), so no code opens an external URL, links to
// one, or opens a window. Doc: docs/conventions/ui.md#help-window-df229
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const DIRS = ['src/main', 'src/preload', 'src/renderer/src']
const CODE = /\.(ts|tsx)$/
const TEST = /\.test\.tsx?$|\.fixture\.ts$/

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__golden__' ? [] : files(path)
    return CODE.test(name) && !TEST.test(name) ? [path] : []
  })
}

/** What opens a browser or a page: shell.openExternal, window.open, a link to a web address. */
const BROWSER = [
  /\bopenExternal\s*\(/,
  /\bwindow\.open\s*\(/,
  /\bhref\s*=\s*[{"'`]*\s*["'`]https?:/,
]

describe('no browser (DF229)', () => {
  it('no app code opens a web page or links to one', () => {
    const found: string[] = []
    for (const dir of DIRS)
      for (const path of files(join(ROOT, dir))) {
        const text = readFileSync(path, 'utf8')
        for (const re of BROWSER)
          if (re.test(text)) found.push(`${relative(ROOT, path)}: ${re.source}`)
      }
    expect(found).toEqual([])
  })

  it('the check finds what it looks for', () => {
    expect(BROWSER.some((re) => re.test("shell.openExternal('https://x')"))).toBe(true)
    expect(BROWSER.some((re) => re.test('<a href="https://x">'))).toBe(true)
    expect(BROWSER.some((re) => re.test("<a href={'http://x'}>"))).toBe(true)
  })
})
