// part = stock − ∪ (removal(op) − retained(op)). Pure: runs in Node worker_threads and Web Workers.
import type { Manifold } from 'manifold-3d';
import { analyticVolumes } from './analytic.ts';
import { Arena, SurfaceRegistry, triangleSurfaces, type Wasm } from './mesh.ts';
import { chamfer, drilling, facing, pocket, profile, type Ctx, type PocketMethod } from './ops.ts';
import { SPEC } from './spec.ts';

export interface BuildOptions {
  tol: number;
  pocketMethod: PocketMethod;
  /** Force evaluation after each op so per-op timings are meaningful (Manifold is lazy). */
  eager: boolean;
  /** Optional Manifold.simplify(tolerance) on the result (probe: do labels / degenerates survive?). */
  simplify?: number;
}

export interface BuildResult {
  timingsMs: Record<string, number>;
  info: Record<string, number | string>;
  stats: {
    status: string;
    numTri: number;
    numVert: number;
    volume: number;
    analyticVolume: number;
    volumeErrorPct: number;
    surfaceArea: number;
    genus: number;
    pieces: number;
    pieceVolumes: number[];
    smallestPieceBox?: { min: number[]; max: number[] };
    /** Triangles with zero area / area < 1e-6 mm² in the float32 output mesh. */
    zeroAreaTris: number;
    tinyTris: number;
    bbox: { min: number[]; max: number[] };
  };
  /** Triangles per surface id. */
  surfaceTris: Record<string, number>;
  /** Geometric checks proving labels landed on the right triangles. */
  labelChecks: Record<string, string>;
  mesh: { positions: Float32Array; indices: Uint32Array; triSurface: Int32Array; surfaceNames: string[] };
}

const now = () => performance.now();

export function buildPart(wasm: Wasm, opts: BuildOptions): BuildResult {
  const reg = new SurfaceRegistry();
  const arena = new Arena();
  const ctx: Ctx = { wasm, reg, arena, tol: opts.tol, info: {} };
  const t: Record<string, number> = {};
  const tAll = now();
  try {
    const S = SPEC.stock;
    let t0 = now();
    const stock = arena.keep(
      reg.markCoarse(arena.keep(wasm.Manifold.cube([S.x, S.y, S.z])).asOriginal(), 'stock'),
    ).translate([0, 0, -S.z]);
    arena.keep(stock);
    t['stock'] = now() - t0;

    const ops: [string, () => Manifold][] = [
      ['facing', () => facing(ctx)],
      ['pocket', () => pocket(ctx, opts.pocketMethod)],
      ['drilling', () => drilling(ctx)],
      ['chamfer', () => chamfer(ctx)],
      ['profile', () => profile(ctx)],
    ];
    const removals: Manifold[] = [];
    for (const [name, fn] of ops) {
      t0 = now();
      const m = fn();
      if (opts.eager) m.numTri();
      removals.push(m);
      t[name] = now() - t0;
    }

    t0 = now();
    const all = arena.keep(wasm.Manifold.union(removals));
    let part = arena.keep(stock.subtract(all));
    if (opts.simplify !== undefined) part = arena.keep(part.simplify(opts.simplify));
    const status = part.status(); // forces evaluation
    t['booleans'] = now() - t0;

    t0 = now();
    const mesh = part.getMesh();
    const triSurface = triangleSurfaces(mesh, reg);
    const pieces = part.decompose();
    const nPieces = pieces.length;
    const pieceVolumes = pieces.map((p) => p.volume()).sort((a, b) => b - a);
    const pieceBoxes = pieces.map((p) => p.boundingBox());
    pieces.forEach((p) => p.delete());
    const bb = part.boundingBox();
    const volume = part.volume();
    const analytic = analyticVolumes().part;
    t['extract'] = now() - t0;
    t['total'] = now() - tAll;

    const surfaceTris: Record<string, number> = {};
    for (let i = 0; i < triSurface.length; i++) {
      const n = triSurface[i]! >= 0 ? reg.names[triSurface[i]!]! : '(unknown)';
      surfaceTris[n] = (surfaceTris[n] ?? 0) + 1;
    }

    return {
      timingsMs: t,
      info: ctx.info,
      stats: {
        status,
        numTri: part.numTri(),
        numVert: part.numVert(),
        volume,
        analyticVolume: analytic,
        volumeErrorPct: ((volume - analytic) / analytic) * 100,
        surfaceArea: part.surfaceArea(),
        genus: part.genus(),
        pieces: nPieces,
        pieceVolumes,
        smallestPieceBox: pieceBoxes.length ? pieceBoxes.reduce((a, b) => ((a.max[0] - a.min[0]) * (a.max[1] - a.min[1]) <= (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) ? a : b)) : undefined,
        ...degenerateCounts(mesh.vertProperties, mesh.numProp, mesh.triVerts),
        bbox: { min: [...bb.min], max: [...bb.max] },
      },
      surfaceTris,
      labelChecks: labelChecks(mesh.vertProperties, mesh.numProp, mesh.triVerts, triSurface, reg.names),
      mesh: {
        positions: compactPositions(mesh.vertProperties, mesh.numProp),
        indices: mesh.triVerts,
        triSurface,
        surfaceNames: reg.names,
      },
    };
  } finally {
    arena.free();
  }
}

function compactPositions(vp: Float32Array, np: number): Float32Array {
  if (np === 3) return vp;
  const n = vp.length / np;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) out.set(vp.subarray(i * np, i * np + 3), i * 3);
  return out;
}

/**
 * For selected surfaces, check every labelled triangle's geometry against the analytic
 * definition (plane height + normal direction in the PART, i.e. after flips by subtraction).
 */
function labelChecks(
  vp: Float32Array,
  np: number,
  tv: Uint32Array,
  triSurface: Int32Array,
  names: string[],
): Record<string, string> {
  const P = SPEC.pocket;
  const floorZ = -SPEC.facing.depth - P.depth;
  const tabTop = -SPEC.stock.z + SPEC.profile.tabs.height;
  const expect: Record<string, (c: number[], n: number[]) => boolean> = {
    'pocket1.floor': (c, n) => Math.abs(c[2]! - floorZ) < 1e-4 && n[2]! > 0.999,
    'pocket1.floorFillet': (c, n) => c[2]! > floorZ - 1e-4 && c[2]! < floorZ + P.floorFilletR + 1e-4 && n[2]! > -1e-3,
    'pocket1.wall[0]': (c, n) => c[2]! > floorZ + P.floorFilletR - 1e-4 && n[1]! > 0.999,
    'profile1.tab[0].top': (c, n) => Math.abs(c[2]! - tabTop) < 1e-4 && n[2]! > 0.999,
    'profile1.tab[0].side': (c, n) => c[2]! < tabTop + 1e-4 && Math.abs(n[2]!) < 1e-3,
    'facing1.top': (c, n) => Math.abs(c[2]! + SPEC.facing.depth) < 1e-4 && n[2]! > 0.999,
    'chamfer1.face': (_c, n) => Math.abs(n[2]! - Math.SQRT1_2) < 0.02,
    'drill1.hole[0].tip': (_c, n) => n[2]! > 0.4,
  };
  const ok: Record<string, number> = {}, bad: Record<string, number> = {}, tiny: Record<string, number> = {};
  const sample: Record<string, string> = {};
  const degenerate: Record<string, number> = {};
  const nt = tv.length / 3;
  for (let t = 0; t < nt; t++) {
    const name = names[triSurface[t]!];
    if (!name) continue;
    if (name.endsWith('.air')) bad[name] = (bad[name] ?? 0) + 1; // air faces must never survive
    const f = expect[name];
    if (!f) continue;
    const a = tv[3 * t]! * np, b = tv[3 * t + 1]! * np, c = tv[3 * t + 2]! * np;
    const u = [vp[b]! - vp[a]!, vp[b + 1]! - vp[a + 1]!, vp[b + 2]! - vp[a + 2]!];
    const v = [vp[c]! - vp[a]!, vp[c + 1]! - vp[a + 1]!, vp[c + 2]! - vp[a + 2]!];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const l = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (l < 1e-12) { degenerate[name] = (degenerate[name] ?? 0) + 1; continue; }
    const nn = n.map((x) => x / l);
    const cen = [0, 1, 2].map((i) => (vp[a + i]! + vp[b + i]! + vp[c + i]!) / 3);
    if (f(cen, nn)) ok[name] = (ok[name] ?? 0) + 1;
    else if (l / 2 < 1e-3) tiny[name] = (tiny[name] ?? 0) + 1; // float32 normals of slivers are noise
    else {
      bad[name] = (bad[name] ?? 0) + 1;
      if (!sample[name]) sample[name] = `e.g. c=${cen.map((x) => x.toFixed(3))} n=${nn.map((x) => x.toFixed(3))} area=${(l / 2).toExponential(2)}`;
    }
  }
  const out: Record<string, string> = {};
  for (const k of new Set([...Object.keys(expect), ...Object.keys(bad)])) {
    out[k] = `${ok[k] ?? 0} ok / ${bad[k] ?? 0} bad / ${tiny[k] ?? 0} sliver(<0.001mm²) / ${degenerate[k] ?? 0} zero-area${sample[k] ? ' ' + sample[k] : ''}`;
  }
  return out;
}

function degenerateCounts(vp: Float32Array, np: number, tv: Uint32Array) {
  let zeroAreaTris = 0, tinyTris = 0;
  for (let t = 0; t < tv.length / 3; t++) {
    const a = tv[3 * t]! * np, b = tv[3 * t + 1]! * np, c = tv[3 * t + 2]! * np;
    const ux = vp[b]! - vp[a]!, uy = vp[b + 1]! - vp[a + 1]!, uz = vp[b + 2]! - vp[a + 2]!;
    const vx = vp[c]! - vp[a]!, vy = vp[c + 1]! - vp[a + 1]!, vz = vp[c + 2]! - vp[a + 2]!;
    const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    if (area === 0) zeroAreaTris++;
    else if (area < 1e-6) tinyTris++;
  }
  return { zeroAreaTris, tinyTris };
}
