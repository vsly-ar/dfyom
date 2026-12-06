/// <reference types="vite/types/importMeta.d.ts" />
// The help articles bundled into the app (DF229): Vite inlines every ./articles/**/*.md as text at
// build time, so they ship in the asar and work offline (renderer, main, the CLI and tests alike).
// Doc: docs/conventions/ui.md#articles
import { createHelpLibrary, type HelpLibrary } from './library'

const FILES: Record<string, string> = import.meta.glob('./articles/**/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
})

let library: HelpLibrary | undefined

/** The bundled help articles, parsed on first use. */
export function helpLibrary(): HelpLibrary {
  library ??= createHelpLibrary(FILES)
  return library
}
