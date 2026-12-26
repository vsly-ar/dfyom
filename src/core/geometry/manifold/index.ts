/**
 * `SolidPort` on manifold-3d, with the per-evaluation arena. The only code that imports
 * manifold-3d or calls `.delete()`.
 * Doc: docs/architecture/geometry.md#wasm-lifetime-and-ownership
 */
// The glue file, not the package root: `.` is exported for `import` only, and the CJS main build
// (compute worker chunk, docs/architecture/workers.md#lanes-and-pool) `require`s it.
import Module, {
  type Manifold,
  type ManifoldToplevel,
  type Mesh,
  type Vec2,
} from 'manifold-3d/manifold.js'
import {
  Err,
  fail,
  None,
  Ok,
  Some,
  tryAsync,
  tryCatch,
  type AppResult,
  type AsyncAppResult,
  type Option,
} from '../../../shared/result'
import type { LabelledMesh } from '../loft'
import type { KeptSolid, Solid, SolidKernel, SolidMesh, SolidPort } from '../solid-port'

/**
 * How the host supplies `manifold.wasm`; `src/core` has no `fs`/`fetch` of its own.
 * - `wasmBinary`: the bytes (worker hosts; also enables `heapBytes`).
 * - `locateFile`: URL of the binary (bundled browser worker).
 * - neither: the package's own lookup (Node resolves it next to the glue).
 */
export interface ManifoldWasmSource {
  readonly wasmBinary?: Uint8Array | ArrayBuffer
  readonly locateFile?: (file: string) => string
}

/**
 * The few WebAssembly APIs used here. The global exists in every target (Node, workers,
 * browsers), but `lib: ES2023` without DOM has no declarations for it.
 */
interface WasmMemory {
  readonly buffer: ArrayBuffer
}
interface WasmInstance {
  readonly exports: Readonly<Record<string, unknown>>
}
interface WasmApi {
  compile(bytes: Uint8Array): Promise<object>
  instantiate(module: object, imports: object): Promise<WasmInstance>
  readonly Memory: abstract new (...args: never[]) => WasmMemory
}
const WebAssemblyApi = (globalThis as unknown as { WebAssembly: WasmApi }).WebAssembly

/** Emscripten module options the manifold-3d typings leave out. */
interface EmscriptenOptions {
  locateFile?: (file: string) => string
  instantiateWasm?: (
    imports: object,
    receive: (instance: WasmInstance, module: object) => void,
  ) => object
}

const WHERE = 'manifold'

/** Load and initialize one manifold-3d module (once per worker, lazily on the first task). */
export async function loadManifold(source: ManifoldWasmSource = {}): AsyncAppResult<SolidKernel> {
  let memory: WasmMemory | undefined
  const wasm = await tryAsync(
    async () => {
      const options: EmscriptenOptions = {}
      if (source.locateFile !== undefined) options.locateFile = source.locateFile
      // Emscripten's instantiateWasm hook has no error path, so failures race its promise.
      let failInit: (e: unknown) => void = () => {}
      const failed = new Promise<never>((_, reject) => (failInit = reject))
      if (source.wasmBinary !== undefined) {
        const compiled = await WebAssemblyApi.compile(new Uint8Array(source.wasmBinary))
        options.instantiateWasm = (imports, receive) => {
          WebAssemblyApi.instantiate(compiled, imports).then((instance) => {
            memory = Object.values(instance.exports).find(
              (e): e is WasmMemory => e instanceof WebAssemblyApi.Memory,
            )
            receive(instance, compiled)
          }, failInit)
          return {}
        }
      }
      const factory = Module as (o: EmscriptenOptions) => Promise<ManifoldToplevel>
      const w = await Promise.race([factory(options), failed])
      w.setup()
      return w
    },
    'geometry.evaluation',
    'manifold-3d failed to load',
  )
  return wasm.map((w) => new ManifoldKernel(w, () => memory))
}

/** Handle given out to callers: the Manifold plus the arena that owns it. */
interface Handle extends Solid {
  readonly manifold: Manifold
  readonly arena: Arena
}

class Arena {
  open = true
  readonly owned: Manifold[] = []

  /** `parent`: the arena this one lies within (`SolidPort.scope`). */
  constructor(private readonly parent?: Arena) {}

  /** Whether a solid of `other` can be used here: made here or in an arena round this one. */
  uses(other: Arena): boolean {
    return this === other || (this.parent?.uses(other) ?? false)
  }
}

/**
 * The library's own Manifold constructor. In manifold-3d 3.5.4, `Manifold.ofMesh` and
 * `new Manifold(mesh)` wrap it, check `status()` and throw without deleting the object, which
 * leaks WASM memory for every rejected mesh. The raw constructor returns the object whatever
 * its status, so the arena can free it.
 */
type RawManifoldCtor = new (mesh: Mesh) => Manifold

function rawConstructor(wasm: ManifoldToplevel): RawManifoldCtor {
  const probe = wasm.Manifold.cube(1)
  const ctor = (Object.getPrototypeOf(probe) as { constructor: RawManifoldCtor }).constructor
  probe.delete()
  return ctor
}

/** A solid the kernel keeps across arenas (`SolidPort.kept`). */
interface Kept {
  readonly manifold: Manifold
  readonly originalId: number
  readonly triangles: number
}

class ManifoldKernel implements SolidKernel {
  private live = 0
  private readonly RawManifold: RawManifoldCtor
  /** Least recently used first; evicted only between arenas (an arena may be using any). */
  private readonly kept = new Map<string, Kept>()
  private keptTriangles = 0
  private keepCapacity = 0

  constructor(
    private readonly wasm: ManifoldToplevel,
    private readonly memory: () => WasmMemory | undefined,
  ) {
    this.RawManifold = rawConstructor(wasm)
  }

  liveObjects(): number {
    return this.live
  }

  keepSolids(triangles: number): void {
    this.keepCapacity = Math.max(0, triangles)
    this.evict()
  }

  keptObjects(): number {
    return this.kept.size
  }

  private evict(): void {
    for (const [key, k] of this.kept) {
      if (this.keptTriangles <= this.keepCapacity) break
      this.kept.delete(key)
      this.keptTriangles -= k.triangles
      k.manifold.delete()
    }
  }

  heapBytes(): Option<number> {
    const m = this.memory()
    return m === undefined ? None : Some(m.buffer.byteLength)
  }

  withSolids<T>(fn: (solids: SolidPort) => AppResult<T>): AppResult<T> {
    try {
      return this.within(new Arena(), fn)
    } finally {
      this.evict()
    }
  }

  /** Runs `fn` with a port on `arena`, then frees what it made. */
  private within<T>(arena: Arena, fn: (solids: SolidPort) => AppResult<T>): AppResult<T> {
    try {
      return fn(this.port(arena))
    } finally {
      arena.open = false
      for (const m of arena.owned) m.delete()
      this.live -= arena.owned.length
      arena.owned.length = 0
    }
  }

  private port(arena: Arena): SolidPort {
    const { wasm, RawManifold } = this
    const rawManifold = (mesh: Mesh): Manifold => new RawManifold(mesh)
    const own = (m: Manifold): Solid => {
      arena.owned.push(m)
      this.live++
      return { manifold: m, arena } as unknown as Handle
    }
    // a kept solid used in this arena, which must not free it
    const borrow = (m: Manifold): Solid => ({ manifold: m, arena }) as unknown as Handle
    const keep = (key: string, made: KeptSolid): void => {
      const m = (made.solid as Handle).manifold
      const at = arena.owned.lastIndexOf(m)
      if (at < 0 || m.status() !== 'NoError') return
      const triangles = m.numTri()
      if (triangles > this.keepCapacity) return
      // ownership moves from the arena to the kernel
      arena.owned.splice(at, 1)
      this.live--
      this.kept.set(key, { manifold: m, originalId: made.originalId, triangles })
      this.keptTriangles += triangles
    }
    const get = (s: Solid): AppResult<Manifold> => {
      const h = s as Handle
      if (!arena.uses(h.arena) || !h.arena.open || !arena.open)
        return fail('internal.unexpected', 'solid used outside the arena that made it', {
          where: WHERE,
        })
      return Ok(h.manifold)
    }
    const call = <R>(what: string, f: () => R): AppResult<R> =>
      tryCatch(f, 'geometry.evaluation', `manifold ${what} failed`).mapErr((e) =>
        e.code === 'geometry.evaluation' && e.frames.length === 0
          ? e.withContext(WHERE, { what })
          : e,
      )
    const all = (solids: readonly Solid[]): AppResult<Manifold[]> => {
      const out: Manifold[] = []
      for (const s of solids) {
        const m = get(s)
        if (m.isErr()) return Err(m.unwrapErr())
        out.push(m.unwrap())
      }
      return Ok(out)
    }

    return {
      reserveOriginalId: () => call('reserveIDs', () => wasm.Manifold.reserveIDs(1)),
      fromMesh: (mesh: LabelledMesh, originalId: number) =>
        call('ofMesh', () =>
          rawManifold(
            new wasm.Mesh({
              numProp: 3,
              vertProperties: Float32Array.from(mesh.positions),
              triVerts: mesh.triangles,
              faceID: mesh.faces,
              runOriginalID: new Uint32Array([originalId]),
            }),
          ),
        ).andThen((m) => {
          // the solid is owned before its status is read, so the arena frees it either way
          const solid = own(m)
          const status = m.status()
          return status === 'NoError'
            ? Ok(solid)
            : fail('geometry.evaluation', `mesh is not a valid solid: ${status}`, {
                issues: [{ path: [], rule: 'status', message: status, params: { status } }],
                where: WHERE,
              })
        }),
      union: (solids) =>
        all(solids).andThen((ms) => call('union', () => own(wasm.Manifold.union(ms)))),
      subtract: (a, b) =>
        all([a, b]).andThen(([x, y]) => call('subtract', () => own(x!.subtract(y!)))),
      subtractChecked: (a, b) =>
        all([a, b]).andThen(([x, y]) => call('subtract', () => own(checkedDifference(x!, y!)))),
      intersect: (a, b) =>
        all([a, b]).andThen(([x, y]) => call('intersect', () => own(x!.intersect(y!)))),
      transform: (s, { origin: o, u, v, n }) =>
        get(s).andThen((m) =>
          // column-major 4×4 (the last row is ignored)
          call('transform', () =>
            own(m.transform([...u, 0, ...v, 0, ...n, 0, o[0], o[1], o[2], 1])),
          ),
        ),
      status: (s) => get(s).andThen((m) => call('status', () => m.status())),
      decompose: (s) => get(s).andThen((m) => call('decompose', () => m.decompose().map(own))),
      volume: (s) => get(s).andThen((m) => call('volume', () => m.volume())),
      toMesh: (s) => get(s).andThen((m) => call('getMesh', () => copyMesh(m))),
      kept: (key, make) => {
        const hit = this.kept.get(key)
        if (hit !== undefined) {
          this.kept.delete(key)
          this.kept.set(key, hit)
          return Ok({ solid: borrow(hit.manifold), originalId: hit.originalId })
        }
        const made = make()
        if (made.isOk() && this.keepCapacity > 0 && get(made.unwrap().solid).isOk())
          keep(key, made.unwrap())
        return made
      },
      scope: (fn) =>
        arena.open
          ? this.within(new Arena(arena), fn)
          : fail('internal.unexpected', 'scope opened outside its arena', { where: WHERE }),
      triangulate: (rings) =>
        call('triangulate', () => {
          // epsilon −1: Manifold derives it from the input's bounds
          const tris = wasm.triangulate(rings as Vec2[][], -1)
          const out = new Uint32Array(tris.length * 3)
          tris.forEach((t, i) => out.set(t, 3 * i))
          return out
        }),
    }
  }
}

/** How far the volumes of two halves of a cut may be off their whole without a second look (mm³). */
const CUT_VOLUME = 0.01

/**
 * `x` − `y`, checked (DF1420). In 3.5.4 a boolean can return a wrong solid with status `NoError`
 * when `x` has a film thinner than its tolerance (two pockets with a shared oblique wall) and `y`
 * cuts through it: material stays or goes several mm deep. So the volumes of `x` − `y` and `x` ∩ `y`
 * must add up to that of `x`. When they do not, either half may be the wrong one; the union
 * tells which, and a wrong difference is made again from the right intersection.
 * Doc: docs/architecture/geometry.md#building-the-solids
 */
function checkedDifference(x: Manifold, y: Manifold): Manifold {
  const made: Manifold[] = []
  const temporary = (m: Manifold): Manifold => {
    made.push(m)
    return m
  }
  let out: Manifold | undefined
  try {
    const [both, rest] = x.split(y).map(temporary) as [Manifold, Manifold]
    const [whole, shared, left] = [x.volume(), both.volume(), rest.volume()]
    const off = Math.abs(shared + left - whole)
    let best = rest
    if (off > CUT_VOLUME) {
      const [tool, all] = [y.volume(), temporary(x.add(y)).volume()]
      if (Math.abs(whole + tool - shared - all) < Math.abs(left + tool - all)) {
        const again = temporary(x.subtract(both))
        if (Math.abs(again.volume() + shared - whole) < off) best = again
      }
    }
    out = best
    return best
  } finally {
    for (const m of made) if (m !== out) m.delete()
  }
}

/** Copy the output mesh into plain typed arrays with per-triangle (original id, face id). */
function copyMesh(m: Manifold): SolidMesh {
  const mesh = m.getMesh()
  const triangles = mesh.triVerts.length / 3
  const np = mesh.numProp
  const positions = new Float32Array((mesh.vertProperties.length / np) * 3)
  for (let v = 0, n = positions.length / 3; v < n; v++) {
    positions[3 * v] = mesh.vertProperties[v * np]!
    positions[3 * v + 1] = mesh.vertProperties[v * np + 1]!
    positions[3 * v + 2] = mesh.vertProperties[v * np + 2]!
  }
  const triangleOriginal = new Uint32Array(triangles)
  for (let r = 0; r < mesh.runOriginalID.length; r++) {
    triangleOriginal.fill(mesh.runOriginalID[r]!, mesh.runIndex[r]! / 3, mesh.runIndex[r + 1]! / 3)
  }
  return {
    positions,
    indices: Uint32Array.from(mesh.triVerts),
    triangleOriginal,
    triangleFace: Uint32Array.from(mesh.faceID),
  }
}
