// @module-tag heavy
import { realpathSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, symlink, writeFile, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { renameProject } from '../../core/commands/commands.fixture'
import { defineCommand } from '../../core/commands/define'
import { createDispatcher } from '../../core/commands/dispatcher'
import { inProcessWorkers } from '../../core/commands/jobs'
import { createRegistry } from '../../core/commands/registry'
import { fakeClock, uiSource } from '../../core/commands/testing'
import { projectSave } from '../../core/project/commands'
import { newProjectDoc } from '../../core/project/document'
import { docToFiles } from '../../core/project/layout'
import {
  attachSession,
  resolveRecovery,
  type OpenedProject,
  type OpenOutcome,
} from '../../core/project/storage'
import type { ReferenceDTO } from '../../core/design/reference.dto'
import type { QuantityKind } from '../../core/quantity/units'
import { noopLogger } from '../../shared/logging'
import { Ok } from '../../shared/result'
import { can, need } from '../../shared/testing/capabilities'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { sha256 } from './archive'
import { buildArchive, loadArchiveBytes as loadArchive } from './archive.testing'
import { faultFs, testFs, useTempDir } from './fs.testing'
import { LOCK_HEARTBEAT_MS, LOCK_STALE_MS, type LockOwner } from './lock'
import { projectPaths } from './paths'
import { readState } from './working-folder'
import { createProjectStorage, type StorageOptions } from './storage'

const tmp = useTempDir()
const T0 = Date.parse('2026-11-17T10:00:00.000Z')
const v1 = newProjectDoc({ name: 'Version 1', unitSystem: 'mm' })
const A: LockOwner = { instanceId: 'inst-a', pid: 100, host: 'h' }
const B: LockOwner = { instanceId: 'inst-b', pid: 200, host: 'h' }
const appData = () => join(tmp.dir, 'appdata')
/** Canonical (macOS temp dirs are behind a /var → /private/var symlink). */
const file = () => join(realpathSync(tmp.dir), 'docs', 'bracket.dfyom')

function storage(owner = A, over: Partial<StorageOptions> = {}) {
  let n = 0
  return createProjectStorage({
    fs: testFs,
    appData: appData(),
    appVersion: '0.0.8',
    owner,
    clock: fakeClock(T0),
    log: noopLogger,
    isPidAlive: () => true,
    debounceMs: 60_000,
    newProjectId: () => `project-${++n}`,
    ...over,
  })
}

async function projectFile(revision = 4): Promise<Uint8Array> {
  const a = await buildArchive(expectOk(docToFiles(v1)), {
    projectId: 'project-x',
    appVersion: '0.0.1',
    savedAt: '2026-11-16T09:00:00.000Z',
    revision,
  })
  await mkdir(join(tmp.dir, 'docs'), { recursive: true })
  await writeFile(file(), a.bytes)
  return a.bytes
}

const opened = (o: OpenOutcome): OpenedProject => {
  if (o.kind !== 'opened') throw new Error(`expected opened, got ${o.kind}`)
  return o.project
}

/** A dispatcher wired like the app: session as service, commits fed to the working folder. */
function run(p: OpenedProject) {
  const d = createDispatcher({
    registry: expectOk(createRegistry({ commands: [renameProject, projectSave] })),
    doc: p.doc,
    revision: p.revision,
    services: { workers: inProcessWorkers, project: p.session },
  })
  attachSession(d, p.session)
  return d
}

describe('open', () => {
  it('unpacks the project into <appData>/projects/<id>/work and starts at the manifest revision', async () => {
    await projectFile(4)
    const p = opened(expectOk(await storage().open(file())))
    expect(p.doc).toEqual(v1)
    expect(p.revision).toBe(4)
    expect(p.session.key).toBe('project-x')
    expect(p.session.dirty).toBe(false)
    const paths = projectPaths(appData(), 'project-x')
    expect(await readdir(paths.work)).toEqual(['project.json'])
    expect(expectOk(await readState(testFs, paths)).unwrap()).toMatchObject({
      filePath: file(),
      dirty: false,
      workingRevision: 4,
      savedRevision: 4,
    })
    expect(JSON.parse(await readFile(paths.lock, 'utf8'))).toMatchObject({ instanceId: 'inst-a' })
  })

  it('refuses a project another live instance has open (persist.locked)', async () => {
    await projectFile()
    opened(expectOk(await storage(A).open(file())))
    const e = expectErrCode(await storage(B).open(file()), 'persist.locked')
    expect(e.frames[0]?.data).toMatchObject({ holder: 'inst-a' })
  })

  it('opens a project whose lock is stale (holder dead)', async () => {
    await projectFile()
    opened(expectOk(await storage(A).open(file())))
    const p = opened(
      expectOk(
        await storage(B, {
          isPidAlive: (pid) => pid !== 100,
          clock: fakeClock(T0 + LOCK_HEARTBEAT_MS + 1),
        }).open(file()),
      ),
    )
    expect(p.doc).toEqual(v1)
  })

  it('a second file with the same project id gets its own folder <id>~2', async () => {
    const bytes = await projectFile()
    const copy = join(tmp.dir, 'docs', 'copy.dfyom')
    await writeFile(copy, bytes)
    const s = storage()
    opened(expectOk(await s.open(file())))
    expect(opened(expectOk(await s.open(copy))).session.key).toBe('project-x~2')
  })

  it('refuses a newer schema version and never touches the file', async () => {
    const newer = await buildArchive(expectOk(docToFiles(v1)), {
      projectId: 'p',
      appVersion: '9',
      savedAt: '2026-11-16T09:00:00.000Z',
      revision: 1,
    })
    // Rewrite the manifest with schemaVersion 2 via a fresh zip.
    const { unzipSync, zipSync, strToU8, strFromU8 } = await import('fflate')
    const entries = unzipSync(newer.bytes)
    const m = JSON.parse(strFromU8(entries['manifest.json'] as Uint8Array))
    entries['manifest.json'] = strToU8(JSON.stringify({ ...m, schemaVersion: 2 }))
    await mkdir(join(tmp.dir, 'docs'), { recursive: true })
    const bytes = zipSync(entries)
    await writeFile(file(), bytes)
    expectErrCode(await storage().open(file()), 'persist.newer')
    expect(new Uint8Array(await readFile(file()))).toEqual(bytes)
  })
})

/** `bytes` with one more field in its project.json, listed as the manifest needs it. */
function withLater(bytes: Uint8Array): Uint8Array {
  const entries = unzipSync(bytes)
  const read = (name: string) => JSON.parse(strFromU8(entries[name]!)) as Record<string, unknown>
  const doc = strToU8(JSON.stringify({ ...read('project.json'), later: { any: 1 } }))
  const manifest = read('manifest.json') as { files: { path: string }[] }
  entries['project.json'] = doc
  entries['manifest.json'] = strToU8(
    JSON.stringify({
      ...manifest,
      files: manifest.files.map((f) =>
        f.path === 'project.json' ? { path: f.path, size: doc.length, sha256: sha256(doc) } : f,
      ),
    }),
  )
  return zipSync(entries)
}

describe('content of a newer version (alpha stage 4, A1)', () => {
  it('is never opened, reset or replaced, and the file stays byte for byte', async () => {
    const newer = withLater(await projectFile())
    await writeFile(file(), newer)
    const s = storage()
    for (const opts of [{}, { resetPlans: true }]) {
      const e = expectErrCode(await s.open(file(), opts), 'persist.newer')
      expect(e.issues.map((i) => i.path)).toEqual([['later']])
    }
    const other = expectOk(await s.create(v1))
    const target = { target: file(), confirm: true }
    expectErrCode(await other.session.save(other.doc, target), 'persist.newer')
    expect(new Uint8Array(await readFile(file()))).toEqual(newer)
  })

  it('that another app wrote over the open file is not replaced', async () => {
    const bytes = await projectFile()
    const p = opened(expectOk(await storage().open(file())))
    const newer = withLater(bytes)
    await writeFile(file(), newer)
    expectErrCode(await p.session.save(p.doc), 'persist.newer')
    expectErrCode(await p.session.save(p.doc, { replaceChanged: true }), 'persist.newer')
    expect(new Uint8Array(await readFile(file()))).toEqual(newer)
  })
})

describe('one file, one folder and lock', () => {
  it('another spelling of the same file (symlinked folder) hits the same lock', async () => {
    await projectFile()
    opened(expectOk(await storage(A).open(file())))
    const link = join(tmp.dir, 'docs-link')
    await symlink(join(tmp.dir, 'docs'), link)
    expectErrCode(await storage(B).open(join(link, 'bracket.dfyom')), 'persist.locked')
    expectErrCode(
      await storage(B).open(join(tmp.dir, 'docs', '..', 'docs', 'bracket.dfyom')),
      'persist.locked',
    )
  })

  it('a different letter case of the same file hits the same lock', async (ctx) => {
    // case-insensitive file systems only
    need(ctx, can.macOrWindows)
    await projectFile()
    opened(expectOk(await storage(A).open(file())))
    expectErrCode(await storage(B).open(join(tmp.dir, 'docs', 'BRACKET.dfyom')), 'persist.locked')
  })
})

describe('revisions', () => {
  it('a reopened project starts above every revision handed out before', async () => {
    await projectFile(4)
    const s = storage()
    const p = opened(expectOk(await s.open(file())))
    const d = run(p)
    expectOk(await d.dispatch('project.name.update', { name: 'A' }, uiSource()))
    expectOk(await d.dispatch('project.name.update', { name: 'B' }, uiSource()))
    expectOk(await p.session.flush())
    expectOk(await s.close(p.session.key))
    // Discard the unsaved revisions 5 and 6: the next session must not reuse them.
    const r = expectOk(
      await resolveRecovery(s, { key: 'project-x', action: 'discard', confirm: true }),
    )
    expect(r?.doc).toEqual(v1)
    expect(r?.revision).toBe(7)
    expectOk(await s.close('project-x'))
    expect(opened(expectOk(await s.open(file()))).revision).toBe(8)
  })
})

describe('edit, flush and save', () => {
  it('commits reach work/ on flush; save replaces the file, adds history and clears dirty', async () => {
    await projectFile(4)
    const s = storage()
    const p = opened(expectOk(await s.open(file())))
    const d = run(p)
    expectOk(await d.dispatch('project.name.update', { name: 'Version 2' }, uiSource()))
    expectOk(await p.session.flush())
    const paths = projectPaths(appData(), 'project-x')
    expect(JSON.parse(await readFile(join(paths.work, 'project.json'), 'utf8')).name).toBe(
      'Version 2',
    )
    expect(p.session.dirty).toBe(true)

    const out = expectOk(await d.dispatch('project.save', {}, uiSource())).value as {
      revision: number
      warnings: string[]
    }
    expect(out).toMatchObject({ revision: 5, warnings: [] })
    const saved = expectOk(await loadArchive(await readFile(file())))
    expect(saved.doc.name).toBe('Version 2')
    expect(saved.manifest.revision).toBe(5)
    expect(p.session.dirty).toBe(false)
    // The opened file (not in saves/ yet) and the new save are both in the history.
    expect((await readdir(paths.saves)).sort()).toEqual([
      '2026-11-16T09-00-00.000Z-r4.dfyom',
      '2026-11-17T10-00-00.000Z-r5.dfyom',
    ])
    expect(expectOk(await readState(testFs, paths)).unwrap()).toMatchObject({
      dirty: false,
      savedRevision: 5,
      savedSha256: sha256(await readFile(file())),
    })
  })

  it('Save As writes the new file and keeps the original; an untitled project saves via a target', async () => {
    const s = storage()
    const p = expectOk(await s.create(newProjectDoc({ name: 'New', unitSystem: 'inch' })))
    expect(p.session.filePath).toBeNull()
    const d = run(p)
    expectErrCode(await d.dispatch('project.save', {}, uiSource()), 'input.malformed')
    await mkdir(join(tmp.dir, 'docs'))
    const target = join(realpathSync(tmp.dir), 'docs', 'new.dfyom')
    expectOk(await d.dispatch('project.save', { target }, uiSource()))
    expect(p.session.filePath).toBe(target)
    expect(expectOk(await loadArchive(await readFile(target))).doc.name).toBe('New')
  })

  it('Save As refuses targets that are not .dfyom files', async () => {
    await projectFile()
    const p = opened(expectOk(await storage().open(file())))
    const notes = join(tmp.dir, 'docs', 'notes.txt')
    await writeFile(notes, 'my notes')
    expectErrCode(await p.session.save(p.doc, { target: notes, confirm: true }), 'input.malformed')
    expect(await readFile(notes, 'utf8')).toBe('my notes')
  })

  it('replacing an existing file of another project needs confirm and keeps a copy in history', async () => {
    await projectFile()
    const p = opened(expectOk(await storage().open(file())))
    const other = join(tmp.dir, 'docs', 'other.dfyom')
    const otherBytes = (
      await buildArchive(expectOk(docToFiles(newProjectDoc({ name: 'Other', unitSystem: 'mm' }))), {
        projectId: 'project-o',
        appVersion: '0',
        savedAt: '2026-11-15T08:00:00.000Z',
        revision: 9,
      })
    ).bytes
    await writeFile(other, otherBytes)
    const e = expectErrCode(await p.session.save(p.doc, { target: other }), 'input.malformed')
    expect(e.issues[0]?.path).toEqual(['confirm'])
    expect(new Uint8Array(await readFile(other))).toEqual(otherBytes)
    expectOk(await p.session.save(p.doc, { target: other, confirm: true }))
    expect(expectOk(await loadArchive(await readFile(other))).doc).toEqual(v1)
    const saves = await readdir(projectPaths(appData(), 'project-x').saves)
    expect(saves).toContain('2026-11-15T08-00-00.000Z-r9.dfyom')
  })

  it('never replaces an existing file that is not a DFYOM archive, even with confirm', async () => {
    await projectFile()
    const p = opened(expectOk(await storage().open(file())))
    const fake = join(tmp.dir, 'docs', 'fake.dfyom')
    await writeFile(fake, 'not a zip')
    expectErrCode(await p.session.save(p.doc, { target: fake, confirm: true }), 'input.malformed')
    expect(await readFile(fake, 'utf8')).toBe('not a zip')
  })

  it('saving under another spelling of the own file needs no confirm', async () => {
    await projectFile()
    const p = opened(expectOk(await storage().open(file())))
    expectOk(
      await p.session.save(p.doc, { target: join(tmp.dir, 'docs', '..', 'docs', 'bracket.dfyom') }),
    )
  })

  describe('a file that changed on disk meanwhile (EX4)', () => {
    const outside = async (name: string, revision = 9) => {
      const a = await buildArchive(
        expectOk(docToFiles(newProjectDoc({ name, unitSystem: 'mm' }))),
        {
          projectId: 'project-x',
          appVersion: '0.0.1',
          savedAt: '2026-11-17T09:30:00.000Z',
          revision,
        },
      )
      return a.bytes
    }
    const saves = () => readdir(projectPaths(appData(), 'project-x').saves).catch(() => [])

    it('is not replaced: refused, also with confirm and as Save as onto itself', async () => {
      await projectFile()
      const p = opened(expectOk(await storage().open(file())))
      const d = run(p)
      expectOk(await d.dispatch('project.name.update', { name: 'Mine' }, uiSource()))
      const theirs = await outside('Theirs')
      await writeFile(file(), theirs)
      for (const args of [{}, { confirm: true }, { target: file(), confirm: true }]) {
        const e = expectErrCode(
          await d.dispatch('project.save', args, uiSource()),
          'persist.changed',
        )
        expect(e.frames.find((f) => f.data?.['modifiedAt'])?.data).toMatchObject({
          file: file(),
          keepable: true,
        })
      }
      expect(new Uint8Array(await readFile(file()))).toEqual(theirs)
      expect(p.session.dirty).toBe(true)
      // another file is free: both versions stay
      const other = join(realpathSync(tmp.dir), 'docs', 'mine.dfyom')
      expectOk(await d.dispatch('project.save', { target: other }, uiSource()))
      expect(new Uint8Array(await readFile(file()))).toEqual(theirs)
      expectOk(await d.dispatch('project.save', {}, uiSource()))
    })

    it('is replaced with replaceChanged, and that version is in the save history', async () => {
      await projectFile()
      const p = opened(expectOk(await storage().open(file())))
      // also after a save of this session, whose history already has the opened file
      expectOk(await p.session.save(p.doc))
      await writeFile(file(), await outside('Theirs'))
      expectErrCode(await p.session.save(p.doc), 'persist.changed')
      expectOk(await p.session.save(p.doc, { replaceChanged: true }))
      expect(expectOk(await loadArchive(await readFile(file()))).doc).toEqual(v1)
      expect(await saves()).toContain('2026-11-17T09-30-00.000Z-r9.dfyom')
      expectOk(await p.session.save(p.doc)) // our own file again
    })

    it('says that no copy is kept of a file that is no project; a newer one is refused as newer', async () => {
      await projectFile()
      const p = opened(expectOk(await storage().open(file())))
      await writeFile(file(), 'not a zip')
      const e = expectErrCode(await p.session.save(p.doc), 'persist.changed')
      expect(e.frames.map((f) => f.data?.['keepable'])).toContain(false)
      const entries = unzipSync(await outside('Theirs'))
      const manifest = JSON.parse(strFromU8(entries['manifest.json']!)) as object
      entries['manifest.json'] = strToU8(JSON.stringify({ ...manifest, schemaVersion: 2 }))
      const newer = zipSync(entries)
      await writeFile(file(), newer)
      expectErrCode(await p.session.save(p.doc), 'persist.newer')
      expectErrCode(await p.session.save(p.doc, { replaceChanged: true }), 'persist.newer')
      expect(new Uint8Array(await readFile(file()))).toEqual(newer)
    })

    it('touched or written again with the same content it is the same file', async () => {
      const bytes = await projectFile()
      const p = opened(expectOk(await storage().open(file())))
      await writeFile(file(), bytes)
      await utimes(file(), new Date(T0 + 5000), new Date(T0 + 5000))
      expectOk(await p.session.save(p.doc))
    })

    it('deleted, it is written again', async () => {
      await projectFile()
      const p = opened(expectOk(await storage().open(file())))
      await rm(file())
      expectOk(await p.session.save(p.doc))
      expect(expectOk(await loadArchive(await readFile(file()))).doc).toEqual(v1)
    })

    it('a change while the save is being built is caught before the rename', async () => {
      await projectFile()
      const theirs = await outside('Theirs')
      let armed = false
      const fs: typeof testFs = {
        ...testFs,
        fsync: async (path) => {
          await testFs.fsync(path)
          if (armed && path.includes('bracket.dfyom.tmp-')) await writeFile(file(), theirs)
        },
      }
      const p = opened(expectOk(await storage(A, { fs }).open(file())))
      armed = true
      expectErrCode(await p.session.save(p.doc), 'persist.changed')
      expect(new Uint8Array(await readFile(file()))).toEqual(theirs)
      expect(await readdir(join(tmp.dir, 'docs'))).toEqual(['bracket.dfyom'])
    })

    it('restored changes are compared with the file as it was before the crash', async () => {
      await projectFile()
      const s = storage()
      const p = opened(expectOk(await s.open(file())))
      const d = run(p)
      expectOk(await d.dispatch('project.name.update', { name: 'Mine' }, uiSource()))
      expectOk(await s.close(p.session.key))
      await writeFile(file(), await outside('Theirs'))
      const r = expectOk(await resolveRecovery(s, { key: 'project-x', action: 'restore' }))
      expectErrCode(await r!.session.save(r!.doc), 'persist.changed')
    })

    it('a state.json that could not be written after a save does not make our file foreign', async () => {
      await projectFile()
      let armed = false
      const fs = faultFs((op, path) =>
        armed && op === 'rename' && path.includes('state.json') ? 'fail' : undefined,
      )
      const p = opened(expectOk(await storage(A, { fs }).open(file())))
      armed = true
      expect(expectOk(await p.session.save(p.doc)).warnings).toContain('project state not updated')
      armed = false
      expectOk(await p.session.save(p.doc))
    })
  })

  // open, save and close once per step: ~0.6 s alone, several times that
  // under a loaded parallel `npm test` (docs/conventions/testing.md#commands)
  it('a failing save step leaves the project file untouched and the project dirty', async () => {
    const before = await projectFile(4)
    for (const op of ['writeFile', 'appendFile', 'fsync', 'stat', 'readRange', 'rename'] as const) {
      let armed = false
      const fs = faultFs((o, path) =>
        armed && o === op && path.includes('.tmp-') ? 'fail' : undefined,
      )
      const s = storage(A, { fs })
      const p = opened(expectOk(await s.open(file())))
      const d = run(p)
      expectOk(await d.dispatch('project.name.update', { name: 'Version 2' }, uiSource()))
      armed = true
      expectErrCode(await d.dispatch('project.save', {}, uiSource()), 'persist.io')
      expect(new Uint8Array(await readFile(file())), op).toEqual(before)
      expect(p.session.dirty, op).toBe(true)
      armed = false
      expectOk(await s.close(p.session.key))
      // Unsaved changes stay recoverable after close.
      expect(expectOk(await s.listRecoverable()).map((r) => r.key)).toEqual(['project-x'])
      expectOk(await resolveRecovery(s, { key: 'project-x', action: 'discard', confirm: true }))
      expectOk(await s.close('project-x'))
    }
  })

  it('a crash (kill) at any step of save leaves a loadable project file and recoverable changes', async () => {
    const before = await projectFile(4)
    for (let n = 1; ; n++) {
      let armed = false
      let count = 0
      const fs = faultFs(() => (armed && ++count === n ? 'crash' : undefined))
      const p = opened(expectOk(await storage(A, { fs }).open(file())))
      const d = run(p)
      expectOk(await d.dispatch('project.name.update', { name: 'Version 2' }, uiSource()))
      expectOk(await p.session.flush())
      armed = true
      await d.dispatch('project.save', {}, uiSource())
      const crashed = fs.crashed
      // The project file is the old or the new version, never broken.
      const now = expectOk(await loadArchive(await readFile(file())))
      expect(['Version 1', 'Version 2']).toContain(now.doc.name)
      // "Restart": a new instance; the dead one's lock is stale.
      const s2 = storage(B, {
        isPidAlive: (pid) => pid !== 100,
        clock: fakeClock(T0 + LOCK_HEARTBEAT_MS + 1),
      })
      const rec = expectOk(await s2.listRecoverable())
      if (rec.length > 0) {
        const r = expectOk(await resolveRecovery(s2, { key: 'project-x', action: 'restore' }))
        expect(r?.doc.name).toBe('Version 2')
        expectOk(await s2.close('project-x'))
        expectOk(await resolveRecovery(s2, { key: 'project-x', action: 'discard', confirm: true }))
      } else {
        // Nothing to recover only if the save completed: the file holds the change.
        expect(now.doc.name).toBe('Version 2')
        expect(opened(expectOk(await s2.open(file()))).doc.name).toBe('Version 2')
      }
      expectOk(await s2.close('project-x'))
      await writeFile(file(), before)
      // Same history each round, so every round has the same number of steps.
      await rm(projectPaths(appData(), 'project-x').saves, { recursive: true, force: true })
      if (!crashed) break
    }
  })
})

describe('assets and references', () => {
  const q = (kind: QuantityKind, unit: 'mm' | 'deg' | '1', value = '0') => ({
    kind,
    source: value,
    defaultUnit: unit,
    exact: { num: value, den: '1' },
  })
  const reference = (id: string, path: string, sha: string) =>
    ({
      id,
      partId: 'part-1',
      name: 'Bracket',
      asset: {
        path,
        sha256: sha,
        format: 'stl',
        triangles: 12,
        bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 5 } },
      },
      sourceUnit: 'mm',
      scale: q('scalar', '1', '1'),
      rotation: { x: q('angle', 'deg'), y: q('angle', 'deg'), z: q('angle', 'deg') },
      position: { x: q('length', 'mm'), y: q('length', 'mm'), z: q('length', 'mm') },
    }) as ReferenceDTO
  /** Stand-in for R2's `design.reference.import`/`remove`: records only, assets via the session. */
  const addReference = defineCommand({
    kind: 'document',
    name: 'design.testReference.add',
    summary: 'Add a reference record (test).',
    title: () => 'Add reference',
    machine: false,
    args: z.object({ id: z.string(), path: z.string(), sha256: z.string() }),
    result: z.object({}),
    run(draft, a) {
      draft.references[a.id] = reference(a.id, a.path, a.sha256)
      return Ok({})
    },
  })
  const removeReference = defineCommand({
    kind: 'document',
    name: 'design.testReference.remove',
    summary: 'Remove a reference record (test).',
    title: () => 'Remove reference',
    machine: false,
    args: z.object({ id: z.string() }),
    result: z.object({}),
    run(draft, a) {
      delete draft.references[a.id]
      return Ok({})
    },
  })
  const runWithRefs = (p: OpenedProject) => {
    const d = createDispatcher({
      registry: expectOk(
        createRegistry({ commands: [renameProject, projectSave, addReference, removeReference] }),
      ),
      doc: p.doc,
      revision: p.revision,
      services: { workers: inProcessWorkers, project: p.session },
    })
    attachSession(d, p.session)
    return d
  }
  const stl = async (name: string, text: string) => {
    const path = join(tmp.dir, name)
    await writeFile(path, text)
    return path
  }
  const assetsIn = async (key = 'project-x') => {
    const dir = join(projectPaths(appData(), key).work, 'assets')
    return readdir(dir).catch(() => [] as string[])
  }
  const entriesOf = async (path: string) =>
    expectOk(await loadArchive(await readFile(path))).manifest.files.map((f) => f.path)

  it('imports a file into work/assets once per content, hashed while copying', async () => {
    await projectFile()
    const p = opened(expectOk(await storage().open(file())))
    const a = expectOk(await p.session.importAsset(await stl('a.stl', 'solid a')))
    expect(a).toEqual({
      path: `assets/${sha256(new TextEncoder().encode('solid a'))}.stl`,
      sha256: sha256(new TextEncoder().encode('solid a')),
      size: 7,
    })
    const again = expectOk(await p.session.importAsset(await stl('copy.stl', 'solid a')))
    expect(again).toEqual(a)
    expect(await assetsIn()).toEqual([a.path.slice('assets/'.length)])
    expect(expectOk(p.session.assetFile(a.path))).toBe(
      join(projectPaths(appData(), 'project-x').work, a.path),
    )
    expectErrCode(p.session.assetFile('assets/../project.json'), 'input.malformed')
    const missing = expectErrCode(
      await p.session.importAsset(join(tmp.dir, 'missing.stl')),
      'input.malformed',
    )
    expect(missing.issues[0]?.rule).toBe('unreadableFile')
    const big = expectErrCode(
      await p.session.importAsset(await stl('big.stl', 'solid big'), { maxBytes: 8 }),
      'input.malformed',
    )
    expect(big.issues[0]).toMatchObject({ rule: 'tooLarge', params: { limit: 8, actual: 9 } })
    expect(await assetsIn()).toEqual([a.path.slice('assets/'.length)]) // no temp file left
  })

  it('imports a STEP as .step and stores derived bytes as an asset (v0.6 IM6)', async () => {
    await projectFile()
    const p = opened(expectOk(await storage().open(file())))
    const step = expectOk(
      await p.session.importAsset(await stl('part.step', 'ISO-10303-21;'), { format: 'step' }),
    )
    expect(step.path).toMatch(/^assets\/[0-9a-f]{64}\.step$/)
    const bytes = new TextEncoder().encode('solid derived')
    const mesh = expectOk(await p.session.storeAsset(bytes, 'stl'))
    expect(mesh).toEqual({ path: `assets/${sha256(bytes)}.stl`, sha256: sha256(bytes), size: 13 })
    expect(expectOk(await p.session.storeAsset(bytes, 'stl'))).toEqual(mesh)
    expect((await assetsIn()).sort()).toEqual(
      [step.path, mesh.path].map((x) => x.slice('assets/'.length)).sort(),
    )
  })

  it('save stores referenced assets; reopen unpacks them with the record', async () => {
    await projectFile()
    const s = storage()
    const p = opened(expectOk(await s.open(file())))
    const d = runWithRefs(p)
    const a = expectOk(await p.session.importAsset(await stl('a.stl', 'solid a')))
    const unused = expectOk(await p.session.importAsset(await stl('b.stl', 'solid b')))
    expectOk(
      await d.dispatch(
        'design.testReference.add',
        { id: 'ref-1', path: a.path, sha256: a.sha256 },
        uiSource(),
      ),
    )
    expectOk(await d.dispatch('project.save', {}, uiSource()))
    // Only what a record (or the history) names goes into the archive.
    expect(await entriesOf(file())).toEqual(['project.json', 'references/ref-1.json', a.path])
    expectOk(await s.close(p.session.key))

    const again = opened(expectOk(await storage().open(file())))
    expect(again.doc.references['ref-1']?.asset.path).toBe(a.path)
    expect(await assetsIn()).toEqual([a.path.slice('assets/'.length)])
    expect(await readFile(expectOk(again.session.assetFile(a.path)), 'utf8')).toBe('solid a')
    expect(unused.path).not.toBe(a.path)
  })

  it('an undone import keeps its asset through save (redo works), reopen drops it', async () => {
    await projectFile()
    const s = storage()
    const p = opened(expectOk(await s.open(file())))
    const d = runWithRefs(p)
    const a = expectOk(await p.session.importAsset(await stl('a.stl', 'solid a')))
    expectOk(
      await d.dispatch(
        'design.testReference.add',
        { id: 'ref-1', path: a.path, sha256: a.sha256 },
        uiSource(),
      ),
    )
    expectOk(await d.dispatch('history.undo', {}, uiSource()))
    expectOk(await d.dispatch('project.save', {}, uiSource()))
    expect(await entriesOf(file())).toEqual(['project.json', a.path])
    expect(await assetsIn()).toEqual([a.path.slice('assets/'.length)]) // file stays for redo
    expectOk(await d.dispatch('history.redo', {}, uiSource()))
    expect(d.doc.references['ref-1']?.asset.path).toBe(a.path)
    expectOk(await d.dispatch('history.undo', {}, uiSource()))
    expectOk(await d.dispatch('project.save', {}, uiSource()))
    expectOk(await s.close(p.session.key))

    opened(expectOk(await storage().open(file())))
    expect(await assetsIn()).toEqual([]) // empty history: nothing references it
  })

  it('restore deletes assets no record references (the undo history starts empty)', async () => {
    await projectFile()
    const p = opened(expectOk(await storage(A).open(file())))
    const d = runWithRefs(p)
    const a = expectOk(await p.session.importAsset(await stl('a.stl', 'solid a')))
    const b = expectOk(await p.session.importAsset(await stl('b.stl', 'solid b')))
    expectOk(
      await d.dispatch(
        'design.testReference.add',
        { id: 'ref-1', path: a.path, sha256: a.sha256 },
        uiSource(),
      ),
    )
    expectOk(
      await d.dispatch(
        'design.testReference.add',
        { id: 'ref-2', path: b.path, sha256: b.sha256 },
        uiSource(),
      ),
    )
    expectOk(await d.dispatch('design.testReference.remove', { id: 'ref-2' }, uiSource()))
    expectOk(await p.session.flush())
    // The instance dies; a restart restores the working folder.
    const s2 = storage(B, {
      isPidAlive: (pid) => pid !== 100,
      clock: fakeClock(T0 + LOCK_HEARTBEAT_MS + 1),
    })
    const r = expectOk(await resolveRecovery(s2, { key: 'project-x', action: 'restore' }))
    expect(Object.keys(r?.doc.references ?? {})).toEqual(['ref-1'])
    expect(await assetsIn()).toEqual([a.path.slice('assets/'.length)])
  })

  it('a referenced asset missing from work/ fails the save; the project file is untouched', async () => {
    const before = await projectFile()
    const p = opened(expectOk(await storage().open(file())))
    const d = runWithRefs(p)
    const a = expectOk(await p.session.importAsset(await stl('a.stl', 'solid a')))
    expectOk(
      await d.dispatch(
        'design.testReference.add',
        { id: 'ref-1', path: a.path, sha256: a.sha256 },
        uiSource(),
      ),
    )
    await rm(expectOk(p.session.assetFile(a.path)))
    expectErrCode(await d.dispatch('project.save', {}, uiSource()), 'persist.io')
    expect(new Uint8Array(await readFile(file()))).toEqual(before)
    expect(await readdir(join(tmp.dir, 'docs'))).toEqual(['bracket.dfyom'])
  })

  it('a damaged asset in work/ fails verification (persist.verify)', async () => {
    const before = await projectFile()
    const p = opened(expectOk(await storage().open(file())))
    const d = runWithRefs(p)
    const a = expectOk(await p.session.importAsset(await stl('a.stl', 'solid a')))
    expectOk(
      await d.dispatch(
        'design.testReference.add',
        { id: 'ref-1', path: a.path, sha256: a.sha256 },
        uiSource(),
      ),
    )
    await writeFile(expectOk(p.session.assetFile(a.path)), 'solid X')
    expectErrCode(await d.dispatch('project.save', {}, uiSource()), 'persist.verify')
    expect(new Uint8Array(await readFile(file()))).toEqual(before)
  })

  it('a v0.1 project (no references, no assets) opens unchanged and saves without assets/', async () => {
    await projectFile()
    const p = opened(expectOk(await storage().open(file())))
    expect(p.doc.references).toEqual({})
    expect(await readdir(projectPaths(appData(), 'project-x').work)).toEqual(['project.json'])
    expectOk(await p.session.save(p.doc))
    expect(await entriesOf(file())).toEqual(['project.json'])
  })
})

describe('crash recovery', () => {
  async function crashWithChanges(): Promise<void> {
    await projectFile(4)
    const p = opened(expectOk(await storage(A).open(file())))
    const d = run(p)
    expectOk(await d.dispatch('project.name.update', { name: 'Unsaved' }, uiSource()))
    expectOk(await p.session.flush())
    // No close: the instance "dies" holding its lock.
  }
  const restarted = () =>
    storage(B, { isPidAlive: (pid) => pid !== 100, clock: fakeClock(T0 + LOCK_HEARTBEAT_MS + 1) })

  it('lists dirty projects without a live lock, including untitled ones', async () => {
    await crashWithChanges()
    expect(expectOk(await storage(B).listRecoverable())).toEqual([]) // A still alive
    const u = expectOk(await storage(A).create(newProjectDoc({ name: 'U', unitSystem: 'mm' })))
    const du = run(u)
    expectOk(await du.dispatch('project.name.update', { name: 'U2' }, uiSource()))
    expectOk(await u.session.flush())
    const list = expectOk(await restarted().listRecoverable())
    const listed = {
      parts: 0,
      changedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as string,
      lockedForMs: 0,
    }
    expect(list).toEqual([
      {
        key: 'project-1',
        projectId: 'project-1',
        filePath: null,
        workingRevision: 1,
        savedRevision: null,
        name: 'U2',
        ...listed,
      },
      {
        key: 'project-x',
        projectId: 'project-x',
        filePath: file(),
        workingRevision: 5,
        savedRevision: 4,
        name: 'Unsaved',
        ...listed,
      },
    ])
  })

  it('lists a project whose instance just died at once, with the time its lock holds (QL1)', async () => {
    await crashWithChanges()
    const after = (ms: number) =>
      storage(B, { isPidAlive: (pid) => pid !== 100, clock: fakeClock(T0 + ms) })
    const [first] = expectOk(await after(4000).listRecoverable())
    expect(first).toMatchObject({ key: 'project-x', lockedForMs: LOCK_HEARTBEAT_MS - 4000 + 1 })
    // the time is the guard's own: still refused before it, free after it
    expectErrCode(await after(LOCK_HEARTBEAT_MS).recover('project-x', 'restore'), 'persist.locked')
    expectOk(await after(4000 + first!.lockedForMs).recover('project-x', 'restore'))
  })

  it('open says how long the lock of a dead instance still holds, not that of a live one (QL1)', async () => {
    await crashWithChanges()
    const freeInMs = async (alive: boolean) => {
      const s = storage(B, { isPidAlive: () => alive, clock: fakeClock(T0 + 4000) })
      const e = expectErrCode(await s.open(file()), 'persist.locked')
      return e.frames.map((f) => f.data?.['freeInMs']).find((v) => v !== undefined)
    }
    expect(await freeInMs(false)).toBe(LOCK_HEARTBEAT_MS - 4000 + 1)
    expect(await freeInMs(true)).toBeUndefined()
  })

  it('lists the last changed project first', async () => {
    await crashWithChanges()
    const u = expectOk(await storage(A).create(newProjectDoc({ name: 'U', unitSystem: 'mm' })))
    expectOk(await run(u).dispatch('project.name.update', { name: 'U2' }, uiSource()))
    expectOk(await u.session.flush())
    const at = (key: string, s: number) => utimes(projectPaths(appData(), key).state, s, s)
    const names = async () => expectOk(await restarted().listRecoverable()).map((r) => r.name)
    await at('project-1', 1000)
    await at('project-x', 2000)
    expect(await names()).toEqual(['Unsaved', 'U2'])
    await at('project-1', 3000)
    expect(await names()).toEqual(['U2', 'Unsaved'])
  })

  it('lists a project whose data cannot be read, without its name (QL9)', async () => {
    await crashWithChanges()
    const { work } = projectPaths(appData(), 'project-x')
    await writeFile(join(work, 'project.json'), '{ broken')
    expect(expectOk(await restarted().listRecoverable())).toMatchObject([
      { key: 'project-x', filePath: file(), name: null, parts: 0 },
    ])
  })

  it('open of a project with unsaved changes offers recovery instead of unpacking', async () => {
    await crashWithChanges()
    const s = restarted()
    const o = expectOk(await s.open(file()))
    expect(o).toEqual({
      kind: 'recoverable',
      recoverable: {
        key: 'project-x',
        projectId: 'project-x',
        filePath: file(),
        workingRevision: 5,
        savedRevision: 4,
      },
    })
    const paths = projectPaths(appData(), 'project-x')
    expect(JSON.parse(await readFile(join(paths.work, 'project.json'), 'utf8')).name).toBe(
      'Unsaved',
    )
  })

  it('restore continues as a dirty project at the working revision', async () => {
    await crashWithChanges()
    const r = expectOk(await resolveRecovery(restarted(), { key: 'project-x', action: 'restore' }))
    expect(r?.doc.name).toBe('Unsaved')
    expect(r?.revision).toBe(6)
    expect(r?.session.dirty).toBe(true)
  })

  it('discard (confirmed) deletes work/ and opens the project file', async () => {
    await crashWithChanges()
    const s = restarted()
    expectErrCode(
      await resolveRecovery(s, { key: 'project-x', action: 'discard' }),
      'input.malformed',
    )
    const r = expectOk(
      await resolveRecovery(s, { key: 'project-x', action: 'discard', confirm: true }),
    )
    expect(r?.doc).toEqual(v1)
    expect(r?.session.dirty).toBe(false)
  })

  it('discard with open: false deletes work/ and leaves the project closed and free (DF1526)', async () => {
    await crashWithChanges()
    const s = restarted()
    const args = { key: 'project-x', action: 'discard', confirm: true, open: false }
    expect(expectOk(await resolveRecovery(s, args))).toBeUndefined()
    expect(expectOk(await s.listRecoverable())).toEqual([])
    // not left open here: another discard finds nothing to discard, not a locked project
    expectErrCode(await s.recover('project-x', 'discard'), 'input.malformed')
  })

  it('discard of an untitled project removes its folder and opens nothing', async () => {
    const u = expectOk(await storage(A).create(newProjectDoc({ name: 'U', unitSystem: 'mm' })))
    const du = run(u)
    expectOk(await du.dispatch('project.name.update', { name: 'U2' }, uiSource()))
    expectOk(await u.session.flush())
    const s = restarted()
    expect(
      expectOk(await resolveRecovery(s, { key: 'project-1', action: 'discard', confirm: true })),
    ).toBeUndefined()
    expect(await readdir(join(appData(), 'projects'))).toEqual([])
  })

  it('a working folder that does not load fails with its error and is kept', async () => {
    await crashWithChanges()
    const paths = projectPaths(appData(), 'project-x')
    await writeFile(join(paths.work, 'project.json'), '{"name": 1}')
    const s = restarted()
    expectErrCode(
      await resolveRecovery(s, { key: 'project-x', action: 'restore' }),
      'input.malformed',
    )
    expect(await readFile(join(paths.work, 'project.json'), 'utf8')).toBe('{"name": 1}')
    // The lock was released again, so discarding is still possible.
    expectOk(await resolveRecovery(s, { key: 'project-x', action: 'discard', confirm: true }))
  })

  it('unsaved changes of a newer version are neither listed, restored nor discarded', async () => {
    await crashWithChanges()
    const work = join(projectPaths(appData(), 'project-x').work, 'project.json')
    const text = JSON.stringify({ ...JSON.parse(await readFile(work, 'utf8')), later: 1 })
    await writeFile(work, text)
    const s = restarted()
    expect(expectOk(await s.listRecoverable())).toEqual([])
    expectErrCode(await s.open(file()), 'persist.newer')
    for (const action of ['restore', 'discard'] as const)
      expectErrCode(
        await resolveRecovery(s, { key: 'project-x', action, confirm: true }),
        'persist.newer',
      )
    expect(await readFile(work, 'utf8')).toBe(text)
  })

  it('a key that is not a project folder name never touches the disk (path traversal)', async () => {
    const victim = join(tmp.dir, 'victim')
    await mkdir(victim)
    await writeFile(
      join(victim, 'state.json'),
      JSON.stringify({
        schemaVersion: 1,
        projectId: 'v',
        filePath: null,
        dirty: true,
        workingRevision: 1,
        savedRevision: null,
        savedSha256: null,
      }),
    )
    await mkdir(join(appData(), 'projects'), { recursive: true })
    const s = storage()
    for (const key of ['../../victim', '../victim', '..'])
      expectErrCode(await s.recover(key, 'discard'), 'input.malformed')
    expect((await readdir(victim)).sort()).toEqual(['state.json'])
  })

  it('recovery of a project locked by a live instance is refused', async () => {
    await crashWithChanges()
    expectErrCode(
      await resolveRecovery(storage(B), { key: 'project-x', action: 'restore' }),
      'persist.locked',
    )
  })

  it('a heartbeat older than 2 minutes makes the lock stale even if the PID looks alive', async () => {
    await crashWithChanges()
    const later = storage(B, { clock: fakeClock(T0 + LOCK_STALE_MS + 1) })
    expect(expectOk(await later.listRecoverable()).map((r) => r.key)).toEqual(['project-x'])
  })
})

describe('close', () => {
  it('flushes, releases the lock and deletes an unchanged untitled project', async () => {
    const s = storage()
    const u = expectOk(await s.create(newProjectDoc({ name: 'U', unitSystem: 'mm' })))
    expectOk(await s.close(u.session.key))
    expect(await readdir(join(appData(), 'projects'))).toEqual([])
    await projectFile()
    const p = opened(expectOk(await s.open(file())))
    expectOk(await s.close(p.session.key))
    expect(await readdir(projectPaths(appData(), 'project-x').folder)).not.toContain('lock.json')
    opened(expectOk(await storage(B).open(file())))
  })

  it('unknown keys are reported', async () => {
    expectErrCode(await storage().close('nope'), 'input.malformed')
  })
})
