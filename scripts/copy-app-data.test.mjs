// The data folder of a second copy of the app: what is copied, what never is, and that the source
// stays as it was. Doc: docs/conventions/packaging.md#a-second-copy-of-the-app
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appDataDir, copyAppData, DATA_FILES } from './copy-app-data.mjs'

let root
let fromDir
let toDir
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dfyom-copy-'))
  fromDir = join(root, 'DFYOM')
  toDir = join(root, 'OTHER')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const put = (path, content, dir = fromDir) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), typeof content === 'string' ? content : JSON.stringify(content))
}
const json = (path, dir = toDir) => JSON.parse(readFileSync(join(dir, path), 'utf8'))
const copy = (o = {}) => copyAppData({ from: 'DFYOM', to: 'OTHER', fromDir, toDir, pause: 1, ...o })

/** Every entry below `dir` with its content, inode and time of change. */
function listing(dir) {
  return readdirSync(dir, { recursive: true })
    .sort()
    .map((name) => {
      const s = lstatSync(join(dir, name))
      const content = s.isFile()
        ? createHash('sha256')
            .update(readFileSync(join(dir, name)))
            .digest('hex')
        : ''
      return [name, s.mode, s.ino, s.mtimeMs, content].join(' ')
    })
}
const filesOf = (dir) =>
  readdirSync(dir, { recursive: true })
    .filter((n) => lstatSync(join(dir, n)).isFile())
    .sort()

const state = (o = {}) => ({
  schemaVersion: 1,
  projectId: 'p',
  dirty: false,
  workingRevision: 3,
  ...o,
})

/** The data of an app that has been used, a crash and a running instance included. */
function usedApp() {
  put('settings.json', '{\n  "theme": "dark"\n}\n')
  put('app-state.json', { recentProjects: [{ path: '/home/a/lid.dfyom', openedAt: 1 }] })
  put('run-journal.json', { state: 'done' })
  put('run-program.nc', 'G0 X1')
  put('spindle-tool.json', { tool: 'x' })
  put('head-restore.json', { format: 1, records: [] })
  put('library/library.json', { format: 'dfyom-library' })
  put('library/machines/m1.json', { name: 'Router' })
  put('library/tools/t1.json.tmp-1', 'half')
  put('projects/p1/state.json', state({ filePath: '/home/a/lid.dfyom' }))
  put('projects/p1/saves/2026-r1.dfyom', 'archive')
  put('projects/p1/saves/2026-r2.dfyom.tmp', 'half')
  put('projects/p1/work/project.json', {})
  put('projects/p1/lock.json', { pid: 1 })
  put('projects/p2/state.json', state({ filePath: '/home/a/b.dfyom', dirty: true }))
  put('projects/p2/saves/2026-r5.dfyom', 'archive 5')
  put('projects/p2/work/project.json', { name: 'unsaved' })
  put('projects/p3/state.json', state({ filePath: null, dirty: true }))
  put('projects/p3/work/project.json', { name: 'never saved' })
  put('instances/i1.json', { token: 'secret' })
  put('logs/a.log', 'x')
  put('Local State', '{}')
  put('GPUCache/data_0', 'x')
  symlinkSync('host-1', join(fromDir, 'SingletonLock'))
}

describe('copyAppData', () => {
  it('copies what belongs to the user and leaves the source byte for byte as it was', async () => {
    usedApp()
    const before = listing(fromDir)
    expect(await copy()).toMatchObject({ result: 'copied', dir: toDir, files: 10 })
    expect(listing(fromDir)).toEqual(before)
    expect(filesOf(toDir)).toEqual([
      'app-state.json',
      'library/library.json',
      'library/machines/m1.json',
      'projects/p1/saves/2026-r1.dfyom',
      'projects/p1/state.json',
      'projects/p2/saves/2026-r5.dfyom',
      'projects/p2/state.json',
      'run-journal.json',
      'run-program.nc',
      'settings.json',
    ])
    expect(readFileSync(join(toDir, 'settings.json'), 'utf8')).toBe('{\n  "theme": "dark"\n}\n')
    // the unsaved changes of p2 are offered by the main app alone
    expect(json('projects/p2/state.json')).toEqual(state({ filePath: '/home/a/b.dfyom' }))
    expect(readdirSync(root).sort()).toEqual(['DFYOM', 'OTHER'])
  })

  it('never touches data that is there', async () => {
    usedApp()
    put('settings.json', 'mine', toDir)
    const before = listing(toDir)
    expect((await copy()).result).toBe('kept')
    expect(listing(toDir)).toEqual(before)
  })

  it('no data to copy: nothing is made', async () => {
    expect((await copy()).result).toBe('none')
    expect(existsSync(toDir)).toBe(false)
  })

  it.each(['running', 'interrupted', 'stopped', 'failed'])(
    'a run that is %s stays with the main app',
    async (s) => {
      usedApp()
      put('run-journal.json', { state: s })
      await copy()
      expect(filesOf(toDir)).not.toContain('run-journal.json')
      expect(filesOf(toDir)).not.toContain('run-program.nc')
    },
  )

  it.each([
    ['head-restore.json', { format: 1, records: [{}] }],
    ['settings-restore.json', { format: 1 }],
  ])('controller settings still to write back refuse the copy (%s)', async (file, content) => {
    usedApp()
    put(file, content)
    await expect(copy()).rejects.toThrow('Connect that machine in DFYOM once')
    expect(readdirSync(root)).toEqual(['DFYOM'])
  })

  it('no copied path leads back into the source, however the source is reached', async () => {
    usedApp()
    symlinkSync(fromDir, join(root, 'link'))
    const save = 'projects/p1/saves/2026-r1.dfyom'
    put('app-state.json', {
      recentProjects: [{ path: join(fromDir, save) }, { path: join(root, 'DFYOM-old', 'a.dfyom') }],
      dialogFolders: { project: join(root, 'link', 'projects') },
    })
    await copy({ fromDir: join(root, 'link') })
    expect(json('app-state.json')).toEqual({
      recentProjects: [{ path: join(toDir, save) }, { path: join(root, 'DFYOM-old', 'a.dfyom') }],
      dialogFolders: { project: join(toDir, 'projects') },
    })
    for (const f of filesOf(toDir))
      expect(readFileSync(join(toDir, f), 'utf8')).not.toContain(fromDir + '/')
  })

  it('a linked library is copied as files, so a write stays in the copy', async () => {
    usedApp()
    put('tools/t9.json', { name: 'elsewhere' }, join(root, 'cloud'))
    symlinkSync(join(root, 'cloud', 'tools'), join(fromDir, 'library', 'presets'))
    await copy()
    expect(lstatSync(join(toDir, 'library', 'presets')).isSymbolicLink()).toBe(false)
    expect(json('library/presets/t9.json')).toEqual({ name: 'elsewhere' })
  })

  it('a write during the copy: made again from one moment', async () => {
    usedApp()
    let n = 0
    const done = await copy({
      copied: () => {
        if (n++ === 0) put('library/machines/m1.json', { name: 'Router 2' })
      },
    })
    expect(done.result).toBe('copied')
    expect(n).toBe(2)
    expect(json('library/machines/m1.json')).toEqual({ name: 'Router 2' })
  })

  it('writes that do not end: refused, with nothing left behind', async () => {
    usedApp()
    let n = 0
    await expect(
      copy({ copied: () => put('library/tools/new.json', { n: 'x'.repeat(++n) }) }),
    ).rejects.toThrow('DFYOM keeps writing its data')
    expect(readdirSync(root)).toEqual(['DFYOM'])
  })
})

it('every file the app keeps in its data folder has its rule', () => {
  const main = join(import.meta.dirname, '..', 'src', 'main')
  const named = readdirSync(main, { recursive: true })
    .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))
    .flatMap((f) => [
      ...readFileSync(join(main, f), 'utf8').matchAll(/export const \w+_FILE = '([^']+)'/g),
    ])
    .map((m) => m[1])
    .filter((f) => f !== 'THIRD_PARTY_NOTICES.txt') // in the package, not in the data
  expect(Object.keys(DATA_FILES).sort()).toEqual([...new Set(named)].sort())
})

it('data folders as the app finds them (src/main/persistence/paths.ts)', () => {
  expect(appDataDir('DFYOM', 'linux', {}, '/h')).toBe('/h/.config/DFYOM')
  expect(appDataDir('DFYOM', 'linux', { XDG_CONFIG_HOME: '/x' }, '/h')).toBe('/x/DFYOM')
  expect(appDataDir('OTHER', 'darwin', {}, '/h')).toBe('/h/Library/Application Support/OTHER')
})

describe.skipIf(process.platform !== 'linux')('install:local with a stand-in package', () => {
  const REPO = join(import.meta.dirname, '..')
  let env

  /** A checkout with these scripts, a package of `identity` and nothing of this machine. */
  function checkout(name, pkg) {
    const dir = join(root, 'src', name)
    const file = (path, content, mode) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), content, { mode })
    }
    for (const s of [
      'app-identity',
      'copy-app-data',
      'install-local',
      'packaged-app',
      'running-app',
    ])
      file(`scripts/${s}.mjs`, readFileSync(join(REPO, 'scripts', `${s}.mjs`)))
    file('package.json', JSON.stringify(pkg))
    file('build/icon-512.png', `icon of ${name}`)
    mkdirSync(join(dir, 'node_modules'))
    const out = `release/${process.arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked'}`
    // waits for its input under any name, which `cat` of a combined binary does not (Ubuntu 26.04)
    file(`${out}/${name}`, readFileSync('/bin/sh'), 0o755)
    file(`${out}/resources/bin/${name}`, '#!/bin/sh\necho 1.0+abc\n', 0o755)
    return () =>
      spawnSync('node', ['scripts/install-local.mjs'], { cwd: dir, env, encoding: 'utf8' })
  }
  const MAIN = { name: 'dfyom', productName: 'DFYOM' }
  const COPY = {
    name: 'other',
    productName: 'OTHER',
    appCopy: { ownsFileType: false, dataFrom: 'DFYOM' },
  }

  beforeEach(() => {
    const home = join(root, 'home')
    env = { PATH: process.env.PATH, HOME: home }
    fromDir = join(home, '.config', 'DFYOM')
    toDir = join(home, '.config', 'OTHER')
  })

  it('the copy installs beside the running main app and changes nothing of it', async () => {
    const home = join(root, 'home')
    expect(checkout('dfyom', MAIN)().stderr).toBe('')
    const share = join(home, '.local', 'share')
    expect(existsSync(join(share, 'mime', 'packages', 'dfyom.xml'))).toBe(true)
    usedApp()
    const mainApp = () => [
      ...listing(fromDir),
      ...listing(join(home, '.local', 'opt', 'dfyom')),
      readFileSync(join(share, 'applications', 'dfyom.desktop'), 'utf8'),
      ...listing(join(share, 'mime')),
    ]
    const before = mainApp()

    const running = spawn(join(home, '.local', 'opt', 'dfyom', 'dfyom'), { stdio: 'pipe' })
    try {
      const install = checkout('other', COPY)
      const first = install()
      expect(first.stderr).toBe('')
      expect(first.stdout).toContain('data of DFYOM copied for OTHER (10 files)')
      expect(first.stdout).toContain('OTHER 1.0+abc installed at')
      const entry = readFileSync(join(share, 'applications', 'other.desktop'), 'utf8')
      expect(entry).toContain('\nStartupWMClass=OTHER\n')
      expect(entry).not.toContain('MimeType')
      expect(readdirSync(join(share, 'mime', 'packages'))).toEqual(['dfyom.xml'])
      const icons = join(share, 'icons', 'hicolor', '512x512', 'apps')
      expect(readFileSync(join(icons, 'other.png'), 'utf8')).toBe('icon of other')
      expect(readFileSync(join(icons, 'dfyom.png'), 'utf8')).toBe('icon of dfyom')

      // the second install keeps the copy's own data
      put('settings.json', 'mine', toDir)
      expect(install().stdout).toContain('OTHER has its own data already')
      expect(readFileSync(join(toDir, 'settings.json'), 'utf8')).toBe('mine')
      expect(running.exitCode).toBeNull()
      expect(mainApp()).toEqual(before)

      // the main app itself is not replaced while it runs
      const again = spawnSync('node', ['scripts/install-local.mjs'], {
        cwd: join(root, 'src', 'dfyom'),
        env,
        encoding: 'utf8',
      })
      expect(again.status).toBe(1)
      expect(again.stderr).toContain(`is running (pid ${running.pid})`)
    } finally {
      running.kill('SIGKILL')
    }
  })

  it('a refused copy of the data installs nothing', () => {
    usedApp()
    put('settings-restore.json', { format: 1 })
    const r = checkout('other', COPY)()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('Nothing was installed')
    expect(existsSync(join(root, 'home', '.local'))).toBe(false)
  })
})

it('the script itself takes two product names', () => {
  usedApp()
  const script = join(import.meta.dirname, 'copy-app-data.mjs')
  const env = { ...process.env, HOME: root, XDG_CONFIG_HOME: root, APPDATA: root }
  const run = (...args) => spawnSync('node', [script, ...args], { env, encoding: 'utf8' })
  expect(run('DFYOM', '../x').status).toBe(2)
  if (process.platform === 'darwin') return
  expect(execFileSync('node', [script, 'DFYOM', 'OTHER'], { env, encoding: 'utf8' })).toContain(
    'data of DFYOM copied for OTHER (10 files)',
  )
})
