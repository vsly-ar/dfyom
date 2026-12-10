// The app's version, taken from package.json when the main process is built. `app.getVersion()`
// gives it only when Electron runs the app folder (packaged, `electron .`); run on a built file
// (`electron out/main/index.js`, the end-to-end tests) it is Electron's own version on macOS and
// "0.0" on Linux, which then went into the window title, the logs and the gCode headers
// (hardening DF438). Doc: docs/conventions/versioning.md
import { version } from '../../package.json'

export const APP_VERSION: string = version
