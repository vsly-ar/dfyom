#!/usr/bin/env node
// Starts the data folder of a second copy of the app as a copy of the main app's: settings, library,
// remembered state, the last finished run and the save history. The source is only read, an existing
// target is never touched, and the copy appears complete or not at all. Run by install:local.
// Usage: node scripts/copy-app-data.mjs <from> <to>, two product names, e.g. DFYOM OTHER
// Doc: docs/conventions/packaging.md#a-second-copy-of-the-app
import { constants } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/**
 * Every file the app keeps at the top of its data folder and what the copy does with it
 * (scripts/copy-app-data.test.mjs finds one that is missing here).
 */
export const DATA_FILES = {
  'settings.json': 'copied',
  'app-state.json': 'copied',
  // the last run: only a finished one. Two apps must not both offer to go on with the same cut.
  'run-journal.json': 'finished run',
  'run-program.nc': 'finished run',
  // the tool in the spindle: each app's own, compared with the other's (docs/modes/run.md, DF1536)
  'spindle-tool.json': 'left',
  // the surface of the Z zero (DF1558): taken only while the controller's G54 Z is the one it names
  'zero-level.json': 'copied',
  // what cut in each plan's piece (DF1692): it calls nothing uncut, it only makes a start ask
  'cut-ledger.json': 'copied',
  // controller settings still to be written back: the app that changed them does it (refused)
  'head-restore.json': 'pending',
  'settings-restore.json': 'pending',
}

/** `<appData>` of an app by its product name, as `defaultAppData` in src/main/persistence/paths.ts. */
export function appDataDir(name, platform = process.platform, env = process.env, home = homedir()) {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', name)
  if (platform === 'win32') return join(env['APPDATA'] ?? join(home, 'AppData', 'Roaming'), name)
  return join(env['XDG_CONFIG_HOME'] ?? join(home, '.config'), name)
}

const missing = (e) => e.code === 'ENOENT' || e.code === 'ENOTDIR'
const orUndefined = (promise) =>
  promise.catch((e) => {
    if (missing(e)) return undefined
    throw e
  })

/** The parsed file; undefined when it is missing or not JSON (the app would set it aside too). */
async function readJson(file) {
  const text = await orUndefined(readFile(file, 'utf8'))
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Names in a folder, without the temporary files of a write in progress; none when missing. */
async function names(dir) {
  const all = (await orUndefined(readdir(dir))) ?? []
  return all.filter((n) => !/\.tmp(-|$)/.test(n)).sort()
}

async function filesUnder(root, path) {
  const out = []
  for (const name of await names(join(root, path))) {
    const inner = join(path, name)
    const s = await orUndefined(stat(join(root, inner)))
    if (s?.isDirectory()) out.push(...(await filesUnder(root, inner)))
    else if (s?.isFile()) out.push(inner)
  }
  return out
}

/** What to copy, as paths in the data folder, each with a stamp that changes when it is written. */
async function plan(dir, from) {
  const pending =
    ((await readJson(join(dir, 'head-restore.json')))?.records?.length ?? 0) > 0 ||
    (await readJson(join(dir, 'settings-restore.json'))) !== undefined
  if (pending)
    throw new Error(
      `${from} still has settings to write back to a machine's controller. ` +
        `Connect that machine in ${from} once, then try again.`,
    )
  const paths = Object.keys(DATA_FILES).filter((f) => DATA_FILES[f] === 'copied')
  if ((await readJson(join(dir, 'run-journal.json')))?.state === 'done')
    paths.push('run-journal.json', 'run-program.nc')
  paths.push(...(await filesUnder(dir, 'library')))
  // a project's folder holds its save history and unsaved work: the history is copied, the work
  // stays with the app that will offer it. The project files lie where the user saved them.
  for (const key of await names(join(dir, 'projects'))) {
    const saves = (await filesUnder(dir, join('projects', key, 'saves'))).filter((f) =>
      f.endsWith('.dfyom'),
    )
    if (saves.length > 0) paths.push(join('projects', key, 'state.json'), ...saves)
  }
  const stamps = new Map()
  for (const path of paths) {
    const s = await orUndefined(stat(join(dir, path), { bigint: true }))
    if (s?.isFile()) stamps.set(path, `${s.ino} ${s.size} ${s.mtimeNs}`)
  }
  return stamps
}

const same = (a, b) => a.size === b.size && [...a].every(([path, stamp]) => b.get(path) === stamp)

/** `value` with every path into one of the `roots` moved to `to`, so nothing points back. */
function moved(value, roots, to) {
  if (typeof value === 'string') {
    const root = roots.find((r) => value === r || value.startsWith(r + sep))
    return root === undefined ? value : to + value.slice(root.length)
  }
  if (Array.isArray(value)) return value.map((v) => moved(v, roots, to))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [moved(k, roots, to), moved(v, roots, to)]),
  )
}

async function copyOne(path, fromDir, staging, roots, toDir) {
  const source = join(fromDir, path)
  const target = join(staging, path)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  if (!path.endsWith('.json')) {
    // the content, never a link: a write to the copy cannot reach the source
    await copyFile(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    return
  }
  const text = await readFile(source, 'utf8')
  let value
  try {
    value = JSON.parse(text)
  } catch {
    return // damaged: the app would only set it aside
  }
  const next = moved(value, roots, toDir)
  // unsaved work was not copied (plan), so there is none to offer here
  if (path.startsWith('projects' + sep) && next?.dirty === true) next.dirty = false
  const unchanged = JSON.stringify(next) === JSON.stringify(value)
  await writeFile(target, unchanged ? text : `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
}

/**
 * Copies the data of app `from` to app `to`. `kept`: `to` has data already, nothing done; `none`:
 * `from` has none. Safe while `from` runs: the app replaces its files whole, and a copy during which
 * one changed is made again, at last refused. Throws with a text for the user.
 */
export async function copyAppData({ from, to, fromDir, toDir, attempts = 5, pause = 500, copied }) {
  const [source, target] = [resolve(fromDir), resolve(toDir)]
  if (await orUndefined(lstat(target))) return { result: 'kept', dir: target }
  const real = await orUndefined(realpath(source))
  if (real === undefined) return { result: 'none', dir: target }
  if ((target + sep).startsWith(source + sep) || (target + sep).startsWith(real + sep))
    throw new Error(`${target} lies inside the data of ${from}`)
  const staging = join(dirname(target), `.${basename(target)}.copying`)
  try {
    for (let i = 0; i < attempts; i++) {
      if (i > 0) await sleep(pause)
      await rm(staging, { recursive: true, force: true })
      await mkdir(staging, { recursive: true, mode: 0o700 })
      const before = await plan(source, from)
      try {
        for (const path of before.keys())
          await copyOne(path, source, staging, [...new Set([source, real])], target)
      } catch (e) {
        if (missing(e)) continue // deleted while copying
        throw e
      }
      await copied?.()
      if (!same(before, await plan(source, from))) continue
      if (await orUndefined(lstat(target))) return { result: 'kept', dir: target }
      await rename(staging, target)
      return { result: 'copied', dir: target, files: before.size }
    }
    throw new Error(
      `${from} keeps writing its data, so no copy of one moment could be made for ${to}. ` +
        `Try again when it is idle, or quit it first.`,
    )
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

/** One line about what `copyAppData` did. */
export function describeCopy({ result, dir, files }, { from, to }) {
  if (result === 'kept') return `${to} has its own data already, left as it is: ${dir}`
  if (result === 'none') return `${from} has no data here; ${to} starts empty`
  return `data of ${from} copied for ${to} (${files} files): ${dir}`
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) {
  const [from, to, ...rest] = process.argv.slice(2)
  const isName = (n) => n !== undefined && /^[A-Za-z0-9 _-]+$/.test(n)
  if (!isName(from) || !isName(to) || rest.length > 0) {
    console.error('usage: node scripts/copy-app-data.mjs <from> <to> (product names)')
    process.exit(2)
  }
  try {
    const done = await copyAppData({ from, to, fromDir: appDataDir(from), toDir: appDataDir(to) })
    console.log(`copy-app-data: ${describeCopy(done, { from, to })}`)
  } catch (e) {
    console.error(`copy-app-data: ${e.message}`)
    process.exit(1)
  }
}
