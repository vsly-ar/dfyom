// Which app this is: the one source of its names for the app, the CLI and the agent connection
// (alpha EX6). Read from package.json, where Electron and electron-builder look too; the scripts
// read it through scripts/app-identity.mjs. Not from here: the `.dfyom` file type, the `dfyom://`
// addresses and the program header, which are formats that every copy of the app shares.
// Doc: docs/conventions/packaging.md#app-identity
import { name, productName } from '../../package.json'

/** The name people see (Dock, menus, window titles), also of the data folder and the window class. */
export const APP_NAME: string = productName

/** The name in commands: the launcher, and the server's name in an agent's configuration. */
export const APP_ID: string = name

/**
 * `APP_NAME` of every copy of the app that may drive the same machine, the same list in each: a
 * new copy is added here on main first, and installed after the others were updated
 * (docs/modes/run.md#two-copies-of-the-app-df1536).
 */
export const APP_COPIES: readonly string[] = ['DFYOM', 'DFYSM']
