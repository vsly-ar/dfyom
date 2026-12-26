// The app's version as every surface shows it (window title, Settings, About, logs, CLI, gCode
// header): fixed when the app is built, with the commit unless the build is a release
// (scripts/build-version.ts, defined in electron.vite.config.ts). `app.getVersion()` gives
// package.json's only when Electron runs the app folder (packaged, `electron .`); run on a built
// file (`electron out/main/index.js`, the end-to-end tests) it is Electron's own version on macOS
// and "0.0" on Linux (hardening DF438). Doc: docs/conventions/versioning.md
import { version } from '../../package.json'

declare const __DFYOM_VERSION__: string | undefined

/** Without electron-vite's define (unit tests, their bundles) package.json's version alone. */
export const APP_VERSION: string =
  typeof __DFYOM_VERSION__ === 'string' ? __DFYOM_VERSION__ : version
