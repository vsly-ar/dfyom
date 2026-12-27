// EX6: every name and path of the present app as it was before they came from one place, and a
// second identity that shares none of them. Doc: docs/conventions/packaging.md#app-identity
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import builder from '../electron-builder.config.mjs'
import { IDENTITY, identityOf, linuxDesktopFiles } from './app-identity.mjs'
import { packagedApp } from './packaged-app.mjs'

const ROOT = join(import.meta.dirname, '..')
const OTHER = identityOf({ name: 'other', productName: 'OTHER' })

const dirs = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('the present app keeps its names and paths', () => {
  it('identity and package', () => {
    expect(IDENTITY).toEqual({ name: 'DFYOM', id: 'dfyom', appId: 'app.dfyom' })
    expect(builder).toMatchObject({
      appId: 'app.dfyom',
      productName: 'DFYOM',
      linux: { executableName: 'dfyom' },
      fileAssociations: [{ ext: 'dfyom', name: 'DFYOM Project' }],
    })
    expect(builder.extraResources).toContainEqual({ from: 'build/bin/dfyom', to: 'bin/dfyom' })
  })

  it('install folders', () => {
    expect(packagedApp('darwin', 'arm64', '/h')).toEqual({
      source: join(ROOT, 'release', 'mac-arm64', 'DFYOM.app'),
      target: '/h/Applications/DFYOM.app',
      executable: 'Contents/MacOS/DFYOM',
      resources: 'Contents/Resources',
      launcher: 'Contents/Resources/bin/dfyom',
    })
    expect(packagedApp('linux', 'x64', '/h')).toEqual({
      source: join(ROOT, 'release', 'linux-unpacked'),
      target: '/h/.local/opt/dfyom',
      executable: 'dfyom',
      resources: 'resources',
      launcher: 'resources/bin/dfyom',
    })
  })

  it('Linux menu entry, icon and file type', () => {
    expect(linuxDesktopFiles('/h/.local/opt/dfyom/dfyom')).toEqual({
      icon: 'icons/hicolor/512x512/apps/dfyom.png',
      mime: {
        path: 'mime/packages/dfyom.xml',
        content: `<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-dfyom">
    <comment>DFYOM Project</comment>
    <icon name="dfyom"/>
    <glob pattern="*.dfyom"/>
  </mime-type>
</mime-info>
`,
      },
      entry: {
        path: 'applications/dfyom.desktop',
        content: `[Desktop Entry]
Type=Application
Name=DFYOM
GenericName=CNC CAD/CAM
Comment=Design, plan and run parts on your own CNC machines
Exec="/h/.local/opt/dfyom/dfyom" %F
Icon=dfyom
Terminal=false
Categories=Graphics;Engineering;
MimeType=application/x-dfyom;
StartupWMClass=DFYOM
`,
      },
    })
  })
})

it('another identity installs beside it, with no path in common', () => {
  for (const platform of ['darwin', 'linux']) {
    const mine = packagedApp(platform, 'arm64', '/h')
    const other = packagedApp(platform, 'arm64', '/h', OTHER)
    expect(other.target).not.toBe(mine.target)
    expect(other.executable).not.toBe(mine.executable)
    expect(other.launcher).not.toBe(mine.launcher)
  }
  const files = linuxDesktopFiles('/h/.local/opt/other/other', OTHER)
  expect([files.icon, files.mime.path, files.entry.path]).toEqual([
    'icons/hicolor/512x512/apps/other.png',
    'mime/packages/other.xml',
    'applications/other.desktop',
  ])
  expect(files.entry.content).toContain('\nName=OTHER\n')
  expect(files.entry.content).toContain('\nStartupWMClass=OTHER\n')
})

describe.skipIf(process.platform === 'win32')('the launcher starts the app it ships in', () => {
  /** A package with a binary that prints what it was started as. */
  function start(platform, identity) {
    const dir = mkdtempSync(join(tmpdir(), 'dfyom-launcher-'))
    dirs.push(dir)
    const app = packagedApp(platform, 'arm64', dir, identity)
    const at = (path) => join(app.target, path)
    for (const p of [app.launcher, app.executable]) mkdirSync(dirname(at(p)), { recursive: true })
    copyFileSync(join(ROOT, 'build', 'bin', 'dfyom'), at(app.launcher))
    writeFileSync(
      at(app.executable),
      '#!/bin/sh\necho "$(basename "$0") $ELECTRON_RUN_AS_NODE $*"\n',
    )
    chmodSync(at(app.launcher), 0o755)
    chmodSync(at(app.executable), 0o755)
    const out = execFileSync(at(app.launcher), ['tools'], { encoding: 'utf8' }).trim()
    return out.replace(/ \S*(\/resources\/app\.asar)/i, ' …$1')
  }

  it.each([
    ['linux', IDENTITY, 'dfyom'],
    ['darwin', IDENTITY, 'DFYOM'],
    ['linux', OTHER, 'other'],
    ['darwin', OTHER, 'OTHER'],
  ])('%s %o', (platform, identity, binary) => {
    const resources = basename(packagedApp(platform, 'arm64', '/h').resources)
    expect(start(platform, identity)).toBe(
      `${binary} 1 …/${resources}/app.asar/out/main/cli.js tools`,
    )
  })
})
