// Stage 4 item 1 (A1, A2, EX1, SH1): a file of a later version is refused as newer, wherever the
// addition is. The places come from the schemas themselves (known.testing.ts).
// Doc: docs/architecture/file-versions.md
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { readKnown } from '../../shared/known'
import { laterDocuments, sampleOf } from '../../shared/known.testing'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { featureKind } from '../design/feature'
import { ReadOptionsSchema, ReferenceReadOptionsSchema } from '../design/import-source.dto'
import { importStep, stepSetup } from '../design/reference-step.testing'
import { LibraryItemDtoSchema, readLibraryItem } from '../library/library-item'
import { flatEndMillValues, machineValues, stockValues } from '../library/library.fixture'
import { planSetup } from '../plan/plan.fixture'
import { RunJournalSchema } from '../run/journal'
import { HeadRestoreFileSchema } from '../run/laser-switch'
import { SpindleRecordSchema } from '../run/spindle-tool'
import { SettingsRestoreFileSchema } from '../run/work-area-seek'
import { ProjectDocSchema } from './document'
import {
  docToFiles,
  isIncompatibleProject,
  loadProjectFiles,
  loadProjectFilesReset,
  ManifestSchema,
  parseManifest,
} from './layout'
import { dropRetired, RETIRED } from './retired'

const FILES: Record<string, z.ZodType> = {
  project: ProjectDocSchema,
  manifest: ManifestSchema,
  library: LibraryItemDtoSchema,
  runJournal: RunJournalSchema,
  headRestore: HeadRestoreFileSchema,
  settingsRestore: SettingsRestoreFileSchema,
  spindleTool: SpindleRecordSchema,
}
/** The number of places found, at least: a walk that stops early would pass for nothing. */
const PLACES: Record<string, number> = { project: 300, library: 100 }

const codeOf = (r: { isErr(): boolean; unwrapErr(): { code: string } }) =>
  r.isErr() ? r.unwrapErr().code : 'read'

describe('a file of a later version', () => {
  it.each(Object.entries(FILES))('%s: every unknown field, value and kind', (name, schema) => {
    const later = laterDocuments(schema)
    expect(later.length).toBeGreaterThan(PLACES[name] ?? 1)
    const missed = later.filter(
      ({ raw }) => codeOf(readKnown(schema, raw, 't')) !== 'persist.newer',
    )
    expect(missed.map((l) => l.at)).toEqual([])
  })

  it('says which places it does not know', () => {
    const e = expectErrCode(
      readLibraryItem({ ...item('s', stockValues()), shape: 'tube', wall: 2 }, 't'),
      'persist.newer',
    )
    expect(e.issues.map((i) => [i.path.join('.'), i.rule]).sort()).toEqual([
      // DF1532: the other fields depend on the shape, so only it is named
      ['shape', 'unknownValue'],
    ])
  })
})

const item = (id: string, values: object) => ({
  id,
  revision: 1,
  updatedAt: '2026-12-27T00:00:00.000Z',
  ...values,
})

type Raw = Record<string, unknown>
/** A file's JSON, changed at any place. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any
async function saved() {
  const s = await planSetup()
  const planId = await s.create({ name: 'Plan' })
  const files = new Map(expectOk(docToFiles(s.d.doc)))
  const paths = {
    project: 'project.json',
    part: `parts/${s.partId}.json`,
    plan: `plans/${planId}.json`,
    snapshot: [...files.keys()].find((k) => k.startsWith('snapshots/')),
  }
  const change = (file: keyof typeof paths, f: (r: Loose) => void) => {
    const next = new Map(files)
    const path = paths[file]!
    const raw = JSON.parse(next.get(path)!) as Raw
    f(raw)
    return next.set(path, JSON.stringify(raw))
  }
  return { files, change }
}

describe('a project of a later version', () => {
  it('is refused whole, not offered for a reset, also when only a plan or a feature is later', async () => {
    const { files, change } = await saved()
    expectOk(loadProjectFiles(files))
    const feature = { id: 'x1', name: 'X', on: 'top' }
    const imported = (options: object) => ({ shapes: [{ source: { options } }] })
    const later: [string, Map<string, string>][] = [
      ['project field', change('project', (r) => (r.later = 1))],
      ['part field', change('part', (r) => (r.later = 1))],
      ['operation kind', change('part', (r) => (r.operations[0].kind = 'vcarve'))],
      ['feature kind', change('part', (r) => (r.features = [{ ...feature, kind: 'dovetail' }]))],
      [
        'feature field',
        change('part', (r) => (r.features = [{ ...feature, kind: 'hole', later: 1 }])),
      ],
      ['read option', change('part', (r) => Object.assign(r, imported({ later: 1 })))],
      ['plan field', change('plan', (r) => (r.later = 1))],
      ['pass type', change('plan', (r) => (r.setups[0].passes[0].type = 'trochoid'))],
      [
        'stock shape in the plan',
        change(
          'plan',
          (r) => (r.snapshots.find((x: Loose) => x.kind === 'stock').values.shape = 'tube'),
        ),
      ],
      [
        'feature in the plan',
        change('plan', (r) => (r.design.part.features = [{ ...feature, kind: 'dovetail' }])),
      ],
      [
        'feature in the taken design',
        change(
          'plan',
          (r) =>
            (r.design.taken = { ...r.design.part, features: [{ ...feature, kind: 'dovetail' }] }),
        ),
      ],
      // unknown wins over malformed, in the same document or another
      ['malformed too', change('plan', (r) => ((r.setups = 'broken'), (r.later = 1)))],
      [
        'malformed project, later plan',
        new Map(change('plan', (r) => (r.later = 1))).set('project.json', '{"name":1}'),
      ],
      ['a collection of its own', new Map(files).set('fixtures/f1.json', '{}')],
    ]
    for (const [name, map] of later)
      for (const opts of [{}, { resetPlans: true }]) {
        const r = loadProjectFilesReset(map, undefined, opts)
        expect(codeOf(r), name).toBe('persist.newer')
        expect(isIncompatibleProject(r.unwrapErr()), name).toBe(false)
      }
  })

  it('every feature kind knows its own fields and nothing else', () => {
    for (const kind of ['hole', 'clones', 'pattern', 'engraving', 'joint', 'edgeBreak', 'text']) {
      const { schema } = featureKind(kind).unwrap()
      const later = laterDocuments(schema)
      expect(later.length, kind).toBeGreaterThan(2)
      for (const { at, raw } of later)
        expect(codeOf(readKnown(schema, raw, 't')), `${kind} ${at}`).toBe('persist.newer')
    }
    for (const schema of [ReadOptionsSchema, ReferenceReadOptionsSchema])
      for (const { at, raw } of laterDocuments(schema))
        expect(codeOf(readKnown(schema, raw, 't')), at).toBe('persist.newer')
  })

  it('a manifest: a field, a document with no place here; an unsafe path stays malformed', () => {
    const manifest = { ...(sampleOf(ManifestSchema) as Raw), schemaVersion: 1 }
    const listing = (path: string) => ({
      ...manifest,
      files: [{ path, size: 1, sha256: 'a'.repeat(64) }],
    })
    expectOk(parseManifest(listing('project.json')))
    expect(codeOf(parseManifest({ ...manifest, later: 1 }))).toBe('persist.newer')
    for (const path of ['fixtures/f1.json', 'notes.json', `assets/${'a'.repeat(64)}.obj`])
      expect(codeOf(parseManifest(listing(path))), path).toBe('persist.newer')
    for (const path of ['../x.json', '/x.json', 'parts/../x.json', 'C:/x.json', 'manifest.json'])
      expect(codeOf(parseManifest(listing(path))), path).toBe('input.malformed')
  })
})

describe('the app’s own files', () => {
  it('reads back what an import records (the read options are stored unchecked)', async () => {
    const s = await stepSetup()
    await importStep(s, 'tray', { orientation: 'layFlat', turnZ: 90 })
    await importStep(s, 'tray', { asGroup: true })
    const { references } = s.d.doc
    expect(Object.values(references).map((r) => r.source?.options)).toEqual([
      { orientation: 'layFlat', turnZ: 90 },
      { asGroup: true },
    ])
    const files = expectOk(docToFiles(s.d.doc))
    expect(expectOk(loadProjectFiles(files)).references).toEqual(references)
    // an STL's unit
    const [path, text] = [...files].find(([p]) => p.startsWith('references/'))!
    const stl = text.replace('"orientation": "layFlat"', '"sourceUnit": "inch"')
    expect(stl).not.toBe(text)
    expectOk(loadProjectFiles(new Map(files).set(path, stl)))
  })
})

describe('files of earlier versions', () => {
  it('a retired field is dropped as before, never called newer', async () => {
    const { files, change } = await saved()
    const doc = expectOk(loadProjectFiles(files))
    const old = change('plan', (r) => {
      for (const o of r.setups[0].operations)
        Object.assign(o, { strategy: {}, overrides: {}, auto: true })
    })
    expect(expectOk(loadProjectFiles(old))).toEqual(doc)
    const machine = item('m', machineValues())
    const { probe, ...rest } = machine as Raw
    const older = {
      ...rest,
      plannerBlocks: 35,
      ...(probe === undefined ? {} : { probe: { ...(probe as Raw), plateThickness: 1 } }),
    }
    expect(expectOk(readLibraryItem(older, 't'))).toEqual(expectOk(readLibraryItem(machine, 't')))
    expectOk(readLibraryItem(item('t', flatEndMillValues()), 't'))
    const chamfer = {
      operations: [
        { kind: 'chamfer', diameter: 1 },
        { kind: 'hole', diameter: 1 },
      ],
    }
    expect(dropRetired(chamfer, RETIRED.parts)).toEqual({
      operations: [{ kind: 'chamfer' }, { kind: 'hole', diameter: 1 }],
    })
    expect(dropRetired(rest, RETIRED.library)).toBe(rest)
  })

  it.each(['clamp-40', 'pre-pw8-design-roughing', 'pre-pw8-design-roughing-plan'])(
    '%s.dfyom opens',
    (name) => {
      const { process } = globalThis as unknown as {
        process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL): Uint8Array } }
      }
      const zip = unzipSync(
        process
          .getBuiltinModule('node:fs')
          .readFileSync(new URL(`../../../e2e/fixtures/${name}.dfyom`, import.meta.url)),
      )
      expectOk(parseManifest(JSON.parse(strFromU8(zip['manifest.json']!))))
      const files = Object.entries(zip).filter(
        ([n]) => n.endsWith('.json') && n !== 'manifest.json',
      )
      const read = new Map(files.map(([n, b]) => [n, strFromU8(b)]))
      expectOk(loadProjectFilesReset(read))
    },
  )
})
