#!/usr/bin/env node
// Installs the packaged app (from `npm run package`, see scripts/packaged-app.mjs) for this user,
// replacing an older copy only while that copy is not running. No sudo.
// macOS: ~/Applications/DFYOM.app. Linux: ~/.local/opt/dfyom, plus a desktop entry, the icon and
// the `.dfyom` MIME type under ~/.local/share (packaging.md#linux). A second copy of the app gets its
// data at its first install (packaging.md#a-second-copy-of-the-app).
// Doc: docs/conventions/packaging.md#install
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { IDENTITY, linuxDesktopFiles } from './app-identity.mjs'
import { appDataDir, copyAppData, describeCopy } from './copy-app-data.mjs'
import { packagedApp } from './packaged-app.mjs'
import { runningFrom } from './running-app.mjs'

const ROOT = join(import.meta.dirname, '..')

function fail(message) {
  console.error(`install:local: ${message}`)
  process.exit(1)
}

const app = packagedApp()
if (app === undefined) fail(`${process.platform} is not packaged yet (macOS and Linux are)`)
const { source: SOURCE, target: TARGET } = app

// electron-builder leaves the transitive dependencies out of such a package: it does not start
if (lstatSync(join(ROOT, 'node_modules')).isSymbolicLink())
  fail(
    'node_modules is a symlink: package from a real copy (docs/conventions/packaging.md#commands)',
  )
if (!existsSync(SOURCE)) fail(`${SOURCE} is missing; run \`npm run package\` first`)

const running = runningFrom(TARGET)
if (running.length > 0)
  fail(
    `${TARGET} is running (pid ${running.join(', ')}); ` +
      `quit ${IDENTITY.name} and run \`npm run install:local\` again`,
  )

// before the app is there to be started: its first start would make an empty data folder
if (IDENTITY.dataFrom !== undefined) {
  const names = { from: IDENTITY.dataFrom, to: IDENTITY.name }
  try {
    const copied = await copyAppData({
      ...names,
      fromDir: appDataDir(names.from),
      toDir: appDataDir(names.to),
    })
    console.log(`install:local: ${describeCopy(copied, names)}`)
  } catch (e) {
    fail(`${e.message}\nNothing was installed.`)
  }
}

// copy next to the target first, then swap, so a failed copy leaves the old app in place
const DIR = dirname(TARGET)
mkdirSync(DIR, { recursive: true })
const staging = join(DIR, `.${basename(TARGET)}.installing`)
rmSync(staging, { recursive: true, force: true })
// ditto keeps the bundle's extended attributes and signature; cp -a keeps modes and links
if (process.platform === 'darwin') execFileSync('ditto', [SOURCE, staging])
else execFileSync('cp', ['-a', SOURCE, staging])
rmSync(TARGET, { recursive: true, force: true })
renameSync(staging, TARGET)

if (process.platform === 'linux') installDesktopEntry()

// what was built in, commit included (docs/conventions/versioning.md)
const launcher = spawnSync(join(TARGET, app.launcher), ['--version'], {
  encoding: 'utf8',
})
const version = launcher.status === 0 ? launcher.stdout.trim() : '(version unknown)'
console.log(`install:local: ${IDENTITY.name} ${version} installed at ${TARGET}`)

/**
 * Linux: what a desktop needs to list and start the app and, unless the main app owns them, to open
 * `.dfyom` files with it (packaging.md#linux), all under $XDG_DATA_HOME (~/.local/share).
 */
function installDesktopEntry() {
  const data = process.env['XDG_DATA_HOME'] || join(homedir(), '.local', 'share')
  const put = (path, content) => {
    mkdirSync(dirname(path), { recursive: true })
    if (typeof content === 'string') writeFileSync(path, content)
    else copyFileSync(content.from, path)
  }
  const files = linuxDesktopFiles(join(TARGET, app.executable))
  put(join(data, files.icon), { from: join(ROOT, 'build', 'icon-512.png') })
  for (const f of [files.mime, files.entry]) if (f) put(join(data, f.path), f.content)
  // refresh the desktop's caches; a missing tool only delays what the desktop sees
  for (const [tool, ...args] of [
    ...(files.mime ? [['update-mime-database', join(data, 'mime')]] : []),
    ['update-desktop-database', join(data, 'applications')],
  ])
    spawnSync(tool, args, { stdio: 'ignore' })
}
