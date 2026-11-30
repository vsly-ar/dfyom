// STEP conversion (IM6): the fixtures through the real converter in-process, the pure helpers,
// limits and malformed files. Doc: docs/modes/import.md#conversion
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers, memoryFiles } from '../../commands/jobs'
import { createStlParser } from '../../design/stl'
import {
  bodyNames,
  declaredUnit,
  isClosed,
  stepBodies,
  stlBytes,
  volumeOf,
  type StepImport,
} from './step'
import { stepImportTask } from './task'
import { occtWasm, stepPath, stepWorkers, type StepFixture } from './step.testing'

const ctl = { signal: new AbortController().signal, progress: () => undefined }

async function read(name: StepFixture): Promise<StepImport> {
  return expectOk(await stepWorkers().run(stepImportTask, { path: stepPath(name) }, ctl))
}

const size = (b: StepImport['bodies'][number]) => [
  b.bounds.max.x - b.bounds.min.x,
  b.bounds.max.y - b.bounds.min.y,
  b.bounds.max.z - b.bounds.min.z,
]

describe('step.import', () => {
  it('reads the tray: one closed body in mm with its B-rep faces', async () => {
    const r = await read('tray')
    expect(r.fileUnit).toBe('mm')
    expect(r.bodies).toHaveLength(1)
    const b = r.bodies[0]!
    expect(size(b).map((v) => +v.toFixed(3))).toEqual([100, 60, 20])
    expect(b.closed).toBe(true)
    // the macro's volume: 103 863.531 mm³ (curves meshed at 0.01 mm)
    expect(b.volume).toBeCloseTo(103_863.5, -1)
    expect(b.faces.length / 2).toBe(34)
    expect(b.triangles).toBe(b.indices.length / 3)
  })

  it('names and separates the bodies of a two-body file', async () => {
    const r = await read('two-bodies')
    expect(r.bodies.map((b) => b.name)).toEqual(['Body 1', 'Body 2'])
    expect(r.bodies.map((b) => Math.round(b.volume))).toEqual([12_000, 3_140])
    expect(r.bodies.every((b) => b.closed)).toBe(true)
  })

  it('refuses a file that is not STEP, and without the converter', async () => {
    const files = memoryFiles(new Map([['/x.step', new TextEncoder().encode('solid x\n')]]))
    const port = createInProcessWorkers({ files, importWasm: occtWasm })
    const e = expectErrCode(
      await port.run(stepImportTask, { path: '/x.step' }, ctl),
      'input.malformed',
    )
    expect(e.issues[0]?.rule).toBe('stepFormat')
    const bare = createInProcessWorkers({ files })
    const head = new TextEncoder().encode('ISO-10303-21;\nHEADER;\n')
    const noWasm = createInProcessWorkers({ files: memoryFiles(new Map([['/y.step', head]])) })
    expectErrCode(await noWasm.run(stepImportTask, { path: '/y.step' }, ctl), 'internal.unexpected')
    expectErrCode(await bare.run(stepImportTask, { path: '/missing.step' }, ctl), 'input.malformed')
  })

  it('reports a truncated or garbled STEP as malformed, never throws', async () => {
    const cut = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('x'),'2;1');")
    const port = createInProcessWorkers({
      files: memoryFiles(new Map([['/cut.step', cut]])),
      importWasm: occtWasm,
    })
    expectErrCode(await port.run(stepImportTask, { path: '/cut.step' }, ctl), 'input.malformed')
  })
})

describe('step helpers', () => {
  it('names: given, numbered when shared, Body n when empty', () => {
    expect(bodyNames(['Lid', '', 'Box', 'Box'])).toEqual(['Lid', 'Body 2', 'Box 1', 'Box 2'])
    // a writer's default product name is no name
    expect(bodyNames(['Open CASCADE STEP translator 7.8 1'])).toEqual(['Body 1'])
  })

  it('reads the declared unit', () => {
    expect(declaredUnit('( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );')).toBe('mm')
    expect(declaredUnit('( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.) );')).toBe('m')
    expect(declaredUnit("CONVERSION_BASED_UNIT('INCH',#5)")).toBe('inch')
    expect(declaredUnit('nothing')).toBeUndefined()
  })

  it('volume, closed check and the binary STL of a unit cube', () => {
    // a cube with every face's vertices of its own, as OCCT gives them
    const quads = [
      [0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0],
      [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
      [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1],
      [0, 1, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0],
      [0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0],
      [1, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1],
    ]
    const positions = Float32Array.from(quads.flat())
    const indices = Uint32Array.from(
      quads.flatMap((_, q) => [0, 1, 2, 0, 2, 3].map((i) => 4 * q + i)),
    )
    expect(volumeOf(positions, indices)).toBeCloseTo(1, 9)
    expect(isClosed(positions, indices)).toBe(true)
    expect(isClosed(positions, indices.subarray(0, 30))).toBe(false)
    const [body] = expectOk(
      stepBodies([{ name: 'cube', positions, indices, faces: [{ first: 0, last: 11 }] }]),
    )
    const stl = stlBytes(body!)
    expect(stl.length).toBe(84 + 50 * 12)
    const p = expectOk(createStlParser(stl.length))
    expectOk(p.push(stl))
    const summary = expectOk(p.finish())
    expect(summary.triangles).toBe(12)
    expect(summary.closed).toBe(true)
    expect(summary.bounds).toEqual({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } })
  })

  it('refuses too many triangles and an empty model', () => {
    const tri = { name: 'a', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], faces: [] }
    const many = expectErrCode(stepBodies([tri, tri], { maxTriangles: 1 }), 'input.malformed')
    expect(many.issues[0]?.rule).toBe('tooManyTriangles')
    const empty = expectErrCode(stepBodies([{ ...tri, indices: [] }]), 'input.malformed')
    expect(empty.issues[0]?.rule).toBe('emptyModel')
  })
})
