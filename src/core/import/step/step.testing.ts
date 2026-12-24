// Test-only: the STEP fixtures (made by __fixtures__/make-fixtures.py), a generated file of
// boxes (`boxesStep`) and the converter's bytes.
// Node is reached through `process.getBuiltinModule`, so src/core keeps no Node imports.
import { createInProcessWorkers, memoryFiles, type WorkerPort } from '../../commands/jobs'

interface NodeProcess {
  getBuiltinModule(id: 'node:fs'): { readFileSync(path: string | URL): Uint8Array }
  getBuiltinModule(id: 'node:module'): {
    createRequire(from: string): { resolve(id: string): string }
  }
}
const proc = () => (globalThis as unknown as { process: NodeProcess }).process

export const STEP_FIXTURES = ['tray', 'ring', 'bevel', 'two-bodies', 'notch'] as const
export type StepFixture = (typeof STEP_FIXTURES)[number]

/** Where a fixture is served in `memoryFiles` (and its file name for imports). */
export const stepPath = (name: StepFixture) => `/models/${name}.step`

export function stepFixture(name: StepFixture): Uint8Array {
  return new Uint8Array(
    proc()
      .getBuiltinModule('node:fs')
      .readFileSync(new URL(`./__fixtures__/${name}.step`, import.meta.url)),
  )
}

/** A named box for `boxesStep`: its low corner and size (mm). */
export interface StepBox {
  readonly name: string
  readonly min: readonly [number, number, number]
  readonly size: readonly [number, number, number]
}

/** A STEP file (AP214, mm) with one product per box, each where it says in the file. */
export function boxesStep(boxes: readonly StepBox[]): Uint8Array {
  const lines: string[] = []
  const add = (entity: string) => `#${lines.push(`#${lines.length + 1} = ${entity};`)}`
  const num = (v: number) => (Number.isInteger(v) ? `${v}.` : String(v))
  const triple = (v: readonly number[]) => `(${v.map(num).join(',')})`
  const point = (v: readonly number[]) => add(`CARTESIAN_POINT('',${triple(v)})`)
  const direction = (v: readonly number[]) => add(`DIRECTION('',${triple(v)})`)
  const app = add("APPLICATION_CONTEXT('automotive design')")
  add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${app})`)
  const mm = add('( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) )')
  const rad = add('( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) )')
  const sr = add('( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() )')
  const eps = add(
    `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),${mm},'distance_accuracy_value','')`,
  )
  const context = add(
    `( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${eps})) GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${rad},${sr})) REPRESENTATION_CONTEXT('','3D') )`,
  )
  // corner i: bit 0 = +x, bit 1 = +y, bit 2 = +z; each face counter-clockwise from outside
  const faces = [
    { corners: [0, 2, 3, 1], n: [0, 0, -1], u: [1, 0, 0] },
    { corners: [4, 5, 7, 6], n: [0, 0, 1], u: [1, 0, 0] },
    { corners: [0, 1, 5, 4], n: [0, -1, 0], u: [1, 0, 0] },
    { corners: [2, 6, 7, 3], n: [0, 1, 0], u: [1, 0, 0] },
    { corners: [0, 4, 6, 2], n: [-1, 0, 0], u: [0, 1, 0] },
    { corners: [1, 3, 7, 5], n: [1, 0, 0], u: [0, 1, 0] },
  ]
  for (const box of boxes) {
    const at = [...Array(8).keys()].map((i) =>
      box.min.map((v, axis) => v + ((i >> axis) & 1) * box.size[axis]!),
    )
    const vertices = at.map((v) => add(`VERTEX_POINT('',${point(v)})`))
    const edges = new Map<string, string>()
    /** The edge from corner a to b, made once from the lower corner. */
    const edge = (a: number, b: number) => {
      const [from, to] = a < b ? [a, b] : [b, a]
      const key = `${from}-${to}`
      let id = edges.get(key)
      if (id === undefined) {
        const d = [0, 1, 2].map((axis) => ((to >> axis) & 1) - ((from >> axis) & 1))
        const line = add(`LINE('',${point(at[from]!)},${add(`VECTOR('',${direction(d)},1.)`)})`)
        id = add(`EDGE_CURVE('',${vertices[from]!},${vertices[to]!},${line},.T.)`)
        edges.set(key, id)
      }
      return add(`ORIENTED_EDGE('',*,*,${id},${a < b ? '.T.' : '.F.'})`)
    }
    const shell = faces.map(({ corners, n, u }) => {
      const loop = add(
        `EDGE_LOOP('',(${corners.map((c, i) => edge(c, corners[(i + 1) % 4]!)).join(',')}))`,
      )
      const frame = add(
        `AXIS2_PLACEMENT_3D('',${point(at[corners[0]!]!)},${direction(n)},${direction(u)})`,
      )
      return add(
        `ADVANCED_FACE('',(${add(`FACE_OUTER_BOUND('',${loop},.T.)`)}),${add(`PLANE('',${frame})`)},.T.)`,
      )
    })
    const solid = add(
      `MANIFOLD_SOLID_BREP('${box.name}',${add(`CLOSED_SHELL('',(${shell.join(',')}))`)})`,
    )
    const origin = add(
      `AXIS2_PLACEMENT_3D('',${point([0, 0, 0])},${direction([0, 0, 1])},${direction([1, 0, 0])})`,
    )
    const shape = add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${origin},${solid}),${context})`)
    const product = add(
      `PRODUCT('${box.name}','${box.name}','',(${add(`PRODUCT_CONTEXT('',${app},'mechanical')`)}))`,
    )
    const formation = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`)
    const stage = add(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`)
    const definition = add(`PRODUCT_DEFINITION('design','',${formation},${stage})`)
    add(
      `SHAPE_DEFINITION_REPRESENTATION(${add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)},${shape})`,
    )
  }
  return new TextEncoder().encode(
    [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('boxes','2026-12-24T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
      'ENDSEC;',
      'DATA;',
      ...lines,
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n'),
  )
}

let wasm: ArrayBuffer | undefined
/** `occt-import-js.wasm` from node_modules, read once per test file. */
export function occtWasm(): ArrayBuffer {
  if (wasm !== undefined) return wasm
  const p = proc()
  const path = p
    .getBuiltinModule('node:module')
    .createRequire(import.meta.url)
    .resolve('occt-import-js/dist/occt-import-js.wasm')
  const bytes = p.getBuiltinModule('node:fs').readFileSync(path)
  wasm = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  return wasm
}

/** Every fixture served from memory at `stepPath`, plus `extra`. */
export function stepFiles(extra: ReadonlyMap<string, Uint8Array> = new Map()) {
  return memoryFiles(
    new Map([...STEP_FIXTURES.map((n) => [stepPath(n), stepFixture(n)] as const), ...extra]),
  )
}

/** An in-process worker port that runs `step.import` with the real converter. */
export function stepWorkers(extra?: ReadonlyMap<string, Uint8Array>): WorkerPort {
  return createInProcessWorkers({ files: stepFiles(extra), importWasm: occtWasm })
}
