/**
 * Port to the 3D solid library (mesh booleans). The only implementation is `manifold/`;
 * other modules may test against a fake. Doc: docs/architecture/geometry.md#modules-srccoregeometry
 */
import type { AppResult, Option } from '../../shared/result'
import type { LabelledMesh } from './loft'
import type { Placement, Vec2 } from './model'

declare const solidBrand: unique symbol
/** Opaque handle to a library solid; valid only inside the `withSolids` call that made it. */
export interface Solid {
  readonly [solidBrand]: true
}

/** Output mesh copied out of the library: plain typed arrays, per-triangle surface keys. */
export interface SolidMesh {
  /** x, y, z per vertex (float32 – derived data, never read dimensions back). */
  readonly positions: Float32Array
  readonly indices: Uint32Array
  /** Original id of each triangle's source mesh (`reserveOriginalId`). */
  readonly triangleOriginal: Uint32Array
  /** Face label of each triangle within that source mesh. */
  readonly triangleFace: Uint32Array
}

/** Library status of a solid; anything but `NoError` is an evaluation error. */
export type SolidStatus = 'NoError' | (string & {})

/**
 * Every method may fail with `geometry.evaluation` (library exceptions) or `internal.unexpected`
 * (a handle used outside its arena – a bug).
 */
export interface SolidPort {
  /** A fresh original id: triangles made from meshes with this id keep it through booleans. */
  reserveOriginalId(): AppResult<number>
  /** A solid from a closed, labelled mesh; `faces` survive as the triangles' face labels. */
  fromMesh(mesh: LabelledMesh, originalId: number): AppResult<Solid>
  /** Batch union (one call for many solids). */
  union(solids: readonly Solid[]): AppResult<Solid>
  subtract(a: Solid, b: Solid): AppResult<Solid>
  /**
   * `subtract` that holds the volume against that of what it takes away, and makes a wrong result
   * again (docs/architecture/geometry.md#building-the-solids, DF1420). It also makes `a` ∩ `b`, which
   * costs little while `b` is a tool, but as much as the cut itself where the two are alike.
   */
  subtractChecked(a: Solid, b: Solid): AppResult<Solid>
  intersect(a: Solid, b: Solid): AppResult<Solid>
  /**
   * Rigid placement in the library (float64; axis rotations are exact), the step that puts a
   * mesh built in its local or face frame into the part frame.
   */
  transform(s: Solid, placement: Placement): AppResult<Solid>
  status(s: Solid): AppResult<SolidStatus>
  decompose(s: Solid): AppResult<readonly Solid[]>
  volume(s: Solid): AppResult<number>
  toMesh(s: Solid): AppResult<SolidMesh>
  /**
   * Manifold's `triangulate` of flattened rings (outer rings counter-clockwise, holes clockwise,
   * any nesting): three indices per triangle into the rings' points concatenated, counter-clockwise.
   * Plain data in and out (no library object is made), the caps of labelled prisms
   * (docs/architecture/shapes.md#geometry-for-shape-operations).
   */
  triangulate(rings: readonly (readonly Vec2[])[]): AppResult<Uint32Array>
  /**
   * The solid the kernel keeps for `key` across arenas, else `make()`'s, which the kernel then
   * keeps when it fits (`SolidKernel.keepSolids`; with no room, just `make()`). A kept solid is
   * never freed by an arena: use it in this arena only, like any other. `key` must identify the
   * solid and its original id completely (docs/architecture/geometry.md#wasm-lifetime-and-ownership).
   */
  kept(key: string, make: () => AppResult<KeptSolid>): AppResult<KeptSolid>
  /**
   * An arena within this one: what `fn` makes through its port is freed when it returns, not only
   * at the end of the evaluation, which keeps the memory peak of many steps down. The solids of
   * this arena can be used in it; its own not after it.
   */
  scope<T>(fn: (solids: SolidPort) => AppResult<T>): AppResult<T>
}

/** A solid with the original id its triangles carry. */
export interface KeptSolid {
  readonly solid: Solid
  readonly originalId: number
}

/**
 * A loaded solid library. `withSolids` opens an arena for one evaluation: every library object
 * made through the port is freed when `fn` returns (Ok, Err or a thrown bug). Results must be
 * copied out (e.g. `toMesh`) before returning.
 */
export interface SolidKernel {
  withSolids<T>(fn: (solids: SolidPort) => AppResult<T>): AppResult<T>
  /**
   * Lets `SolidPort.kept` keep solids of up to `triangles` triangles in total across arenas,
   * least recently used evicted when an arena closes (0, the default: keep none, free all). Call
   * it between arenas.
   */
  keepSolids(triangles: number): void
  /** Solids kept across arenas (`SolidPort.kept`), not counted by `liveObjects`. */
  keptObjects(): number
  /** Library objects not yet freed – 0 between evaluations, or something leaked. */
  liveObjects(): number
  /** Size of the WASM linear memory in bytes, when the host passed the binary in. */
  heapBytes(): Option<number>
}
