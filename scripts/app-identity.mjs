// Which app is built and installed: the names of src/shared/identity.ts for the scripts, from the
// same place (package.json), and what follows from them (alpha EX6).
// Doc: docs/conventions/packaging.md#app-identity
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * `name`: what people see; `id`: files and commands; `appId`: the macOS bundle identifier.
 * `appCopy` in package.json marks a second copy of the app, installed beside the main one
 * (packaging.md#a-second-copy-of-the-app): `ownsFileType` false leaves `.dfyom` files to the main
 * app, `dataFrom` names the app whose data the first install copies. The main app has no such entry.
 */
export function identityOf({ name, productName, appCopy = {} }) {
  const { ownsFileType = true, dataFrom } = appCopy
  return { name: productName, id: name, appId: `app.${name}`, ownsFileType, dataFrom }
}

export const IDENTITY = identityOf(
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')),
)

/**
 * What a Linux desktop needs to list and start the app and to open `.dfyom` files with it, as
 * paths under $XDG_DATA_HOME (packaging.md#linux). `executable` is the installed binary. A copy that
 * does not own the file type has no `mime` file and claims no type in its entry.
 */
export function linuxDesktopFiles(executable, { name, id, ownsFileType } = IDENTITY) {
  return {
    // in the theme's apps folder: launchers index only those (Omarchy's lists no unthemed icon)
    icon: join('icons', 'hicolor', '512x512', 'apps', `${id}.png`),
    // the file type is the format's, not the app's
    mime: ownsFileType && {
      path: join('mime', 'packages', `${id}.xml`),
      content: `<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-dfyom">
    <comment>DFYOM Project</comment>
    <icon name="${id}"/>
    <glob pattern="*.dfyom"/>
  </mime-type>
</mime-info>
`,
    },
    // a quoted Exec path: the folder may hold a space ($HOME)
    entry: {
      path: join('applications', `${id}.desktop`),
      content: `[Desktop Entry]
Type=Application
Name=${name}
GenericName=CNC CAD/CAM
Comment=Design, plan and run parts on your own CNC machines
Exec="${executable}" %F
Icon=${id}
Terminal=false
Categories=Graphics;Engineering;
${ownsFileType ? 'MimeType=application/x-dfyom;\n' : ''}StartupWMClass=${name}
`,
    },
  }
}
