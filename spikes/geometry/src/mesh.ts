// Manifold helpers: surface registry, labelled lofts, relabelling. Pure: the WASM
// instance is injected, so this runs in Node worker_threads and browser Web Workers.
import type { Manifold, ManifoldToplevel, Vec2 } from 'manifold-3d';
import type { Contour, V2 } from './contour.ts';
import { miterOffset } from './contour.ts';

export type Wasm = ManifoldToplevel;
export type V3 = [number, number, number];

/**
 * Surface ids are encoded as Manifold faceIDs (index into `names`). A triangle's
 * surface is looked up via its run's originalID: labelled originals carry our
 * faceIDs; unlabelled originals (e.g. raw stock) map to one coarse name.
 */
export class SurfaceRegistry {
  readonly names: string[] = [];
  private readonly byName = new Map<string, number>();
  readonly labelledOriginals = new Set<number>();
  readonly coarse = new Map<number, number>();

  id(name: string): number {
    let i = this.byName.get(name);
    if (i === undefined) {
      i = this.names.length;
      this.names.push(name);
      this.byName.set(name, i);
    }
    return i;
  }
  /** Reserve a mesh originalID for a labelled mesh (ofMesh without runOriginalID reports -1). */
  reserveLabelled(wasm: Wasm): number {
    const id = wasm.Manifold.reserveIDs(1);
    this.labelledOriginals.add(id);
    return id;
  }
  markCoarse(m: Manifold, name: string): Manifold {
    this.coarse.set(m.originalID(), this.id(name));
    return m;
  }
}

/** Tracks WASM objects so a build can free them (Manifold objects are not GC'd). */
export class Arena {
  private items: { delete(): void }[] = [];
  keep<T extends { delete(): void }>(x: T): T {
    this.items.push(x);
    return x;
  }
  free(): void {
    for (const x of this.items) x.delete();
    this.items = [];
  }
}

export interface LoftLevel {
  /** Miter offset of the contour at this level (outward > 0). */
  offset: number;
  z: number;
}

/**
 * Closed solid swept through offset copies of `contour` (ruled bands between levels).
 * band(k, seg) labels the band between level k and k+1 for contour segment `seg`.
 * Build near the origin: JS Mesh I/O is float32.
 */
export function loft(
  wasm: Wasm,
  reg: SurfaceRegistry,
  contour: Contour,
  levels: LoftLevel[],
  band: (k: number, seg: number) => number,
  bottom: number,
  top: number,
): Manifold {
  const n = contour.pts.length;
  const L = levels.length;
  const rings: V2[][] = levels.map((lv) => (lv.offset === 0 ? contour.pts : miterOffset(contour.pts, lv.offset)));
  const vp = new Float32Array(n * L * 3);
  rings.forEach((ring, k) => {
    for (let j = 0; j < n; j++) {
      const o = (k * n + j) * 3;
      vp[o] = ring[j]![0];
      vp[o + 1] = ring[j]![1];
      vp[o + 2] = levels[k]!.z;
    }
  });
  const tris: number[] = [];
  const face: number[] = [];
  const capBottom = wasm.triangulate([rings[0] as Vec2[]], 1e-9);
  for (const [a, b, c] of capBottom) { tris.push(a, c, b); face.push(bottom); }
  const capTop = wasm.triangulate([rings[L - 1] as Vec2[]], 1e-9);
  const t0 = (L - 1) * n;
  for (const [a, b, c] of capTop) { tris.push(t0 + a, t0 + b, t0 + c); face.push(top); }
  for (let k = 0; k < L - 1; k++) {
    for (let j = 0; j < n; j++) {
      const j1 = (j + 1) % n;
      const a = k * n + j, b = k * n + j1, c = (k + 1) * n + j1, d = (k + 1) * n + j;
      const f = band(k, contour.seg[j]!);
      tris.push(a, b, c, a, c, d);
      face.push(f, f);
    }
  }
  const mesh = new wasm.Mesh({
    numProp: 3,
    vertProperties: vp,
    triVerts: new Uint32Array(tris),
    faceID: new Uint32Array(face),
    runOriginalID: new Uint32Array([reg.reserveLabelled(wasm)]),
  } as never);
  return wasm.Manifold.ofMesh(mesh);
}

/** Re-create `m` with faceIDs from a per-triangle classifier (float32 round trip!). */
export function relabel(
  wasm: Wasm,
  reg: SurfaceRegistry,
  m: Manifold,
  classify: (centroid: V3, normal: V3) => number,
): Manifold {
  const mesh = m.getMesh();
  const nt = mesh.triVerts.length / 3;
  const face = new Uint32Array(nt);
  const p = mesh.vertProperties, np = mesh.numProp, tv = mesh.triVerts;
  for (let t = 0; t < nt; t++) {
    const a = tv[3 * t]! * np, b = tv[3 * t + 1]! * np, c = tv[3 * t + 2]! * np;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    face[t] = classify(
      [(p[a]! + p[b]! + p[c]!) / 3, (p[a + 1]! + p[b + 1]! + p[c + 1]!) / 3, (p[a + 2]! + p[b + 2]! + p[c + 2]!) / 3],
      [nx, ny, nz],
    );
  }
  const out = new wasm.Mesh({
    numProp: np,
    vertProperties: mesh.vertProperties,
    triVerts: mesh.triVerts,
    mergeFromVert: mesh.mergeFromVert,
    mergeToVert: mesh.mergeToVert,
    faceID: face,
    runOriginalID: new Uint32Array([reg.reserveLabelled(wasm)]),
  } as never);
  return wasm.Manifold.ofMesh(out);
}

/** Per-triangle surface index for a final mesh, via runOriginalID + faceID. */
export function triangleSurfaces(
  mesh: { triVerts: Uint32Array; runIndex: Uint32Array; runOriginalID: Uint32Array; faceID: Uint32Array },
  reg: SurfaceRegistry,
): Int32Array {
  const nt = mesh.triVerts.length / 3;
  const out = new Int32Array(nt).fill(-1);
  for (let r = 0; r < mesh.runOriginalID.length; r++) {
    const id = mesh.runOriginalID[r]!;
    const t0 = mesh.runIndex[r]! / 3, t1 = mesh.runIndex[r + 1]! / 3;
    const labelled = reg.labelledOriginals.has(id);
    const coarse = reg.coarse.get(id) ?? -1;
    for (let t = t0; t < t1; t++) out[t] = labelled ? mesh.faceID[t]! : coarse;
  }
  return out;
}
