import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { version } from './package.json'
import { buildVersion, readCheckout } from './scripts/build-version'

// Process model and source layout: docs/architecture/overview.md
export default defineConfig(({ command }) => {
  // the version every surface shows: docs/conventions/versioning.md
  const define = {
    __DFYOM_VERSION__: JSON.stringify(
      buildVersion({
        version,
        checkout: readCheckout(import.meta.dirname),
        release: process.env['DFYOM_RELEASE'] === '1',
        dev: command === 'serve',
      }),
    ),
  }
  return {
    main: {
      define,
      // `dependencies` (pino, pino-roll) are externalized by default; pino-pretty is a dev
      // dependency loaded only in unpackaged runs, so keep it out of the bundle too.
      // Logging: docs/conventions/logging.md#development
      build: {
        // The help article parser (src/core/help, DF229) is ESM-only: bundled into main, not
        // required from node_modules (which the package prunes to MAIN_EXTERNALS).
        externalizeDeps: {
          include: ['pino-pretty'],
          exclude: [
            'mdast-util-from-markdown',
            'mdast-util-gfm-table',
            'micromark-extension-gfm-table',
          ],
        },
        // Entries: the Electron main process (index: the boot step, src/main/boot.ts, that loads app)
        // and the headless CLI/MCP entry (no Electron
        // import; run with ELECTRON_RUN_AS_NODE when packaged). docs/architecture/llm-api.md#processes-and-hosting
        rolldownOptions: {
          input: {
            index: 'src/main/index.ts',
            app: 'src/main/app.ts',
            cli: 'src/main/cli/index.ts',
          },
        },
      },
    },
    preload: { define },
    renderer: {
      plugins: [react()],
    },
  }
})
