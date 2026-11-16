// 2D library micro-benchmarks: clipper2-ts vs clipper2-wasm vs Manifold CrossSection (embedded
// Clipper2), plus a CavalierContours arc-preserving offset check.
import { differenceD, EndType, FillRule, inflatePathsD, JoinType } from 'clipper2-ts';
import Clipper2Z from 'clipper2-wasm/dist/es/clipper2z.js';
import { plineClosed } from 'cavalier-contours-js';
import type { Wasm } from '../src/mesh.ts';
import { roundedRect, polygonArea } from '../src/contour.ts';

const N = 2000;
const TOL = 0.01;

function bench(fn: () => number): { msPerOp: number; result: number } {
  let r = 0;
  for (let i = 0; i < 50; i++) r = fn(); // warm-up / JIT
  const t0 = performance.now();
  for (let i = 0; i < N; i++) r = fn();
  return { msPerOp: (performance.now() - t0) / N, result: r };
}

export async function bench2d(wasm: Wasm) {
  const rr = roundedRect(0, 0, 90, 50, 5, TOL);
  const pathD = rr.pts.map(([x, y]) => ({ x, y }));
  const exactBand = (90 + 12) * (50 + 12) - (4 - Math.PI) * 11 * 11 - (90 * 50 - (4 - Math.PI) * 25);

  const ts = bench(() => {
    const outer = inflatePathsD([pathD], 6, JoinType.Round, EndType.Polygon, 2, 8, TOL);
    const band = differenceD(outer, [pathD], FillRule.NonZero, 8);
    return band.reduce((s, p) => s + polygonArea(p.map((q) => [q.x, q.y])), 0);
  });

  const tInit = performance.now();
  const cz = await Clipper2Z();
  const czInitMs = performance.now() - tInit;
  const wasmRun = bench(() => {
    // PathD.assign(Float64Array) throws in 0.4.0, and PointD's typed bigint z must be a number at runtime.
    const p = new cz.PathD();
    for (const [x, y] of rr.pts) {
      const q = new cz.PointD(x, y, 0 as never);
      p.push_back(q);
      q.delete();
    }
    const ps = new cz.PathsD();
    ps.push_back(p);
    const outer = cz.InflatePathsD(ps, 6, cz.JoinType.Round, cz.EndType.Polygon, 2, 8, TOL);
    const band = cz.DifferenceD(outer, ps, cz.FillRule.NonZero, 8);
    let area = 0;
    for (let i = 0; i < band.size(); i++) {
      const v = band.get(i).view();
      const pts: [number, number][] = [];
      for (let j = 0; j < v.length; j += 3) pts.push([v[j]!, v[j + 1]!]); // view() is x,y,z(int64) per point
      area += polygonArea(pts);
    }
    p.delete(); ps.delete(); outer.delete(); band.delete();
    return area;
  });

  const manifoldRun = bench(() => {
    const cs = new wasm.CrossSection([rr.pts as [number, number][]]);
    const segs = Math.ceil((2 * Math.PI) / (2 * Math.acos(1 - TOL / 6)));
    const outer = cs.offset(6, 'Round', 2, segs);
    const band = outer.subtract(cs);
    const a = band.area();
    cs.delete(); outer.delete(); band.delete();
    return a;
  });

  // CavalierContours: same rounded rect with true arcs (bulge = tan(sweep/4)).
  const b = Math.tan(Math.PI / 8);
  const pl = plineClosed([
    [-40, -25, 0], [40, -25, b], [45, -20, 0], [45, 20, b], [40, 25, 0], [-40, 25, b], [-45, 20, 0], [-45, -20, b],
  ]);
  const cav = bench(() => {
    const out = pl.parallelOffset(-6); // CCW: positive = inward
    return out[0]!.area();
  });
  const offs = pl.parallelOffset(-6)[0]!;
  const flats = offs.toFlatArrays();
  const arcs = [...flats.bulge].filter((x) => Math.abs(x) > 1e-12).length;

  return {
    iterations: N,
    exactBandArea: exactBand,
    clipper2ts: { msPerOp: ts.msPerOp, area: ts.result },
    clipper2wasm: { initMs: czInitMs, msPerOp: wasmRun.msPerOp, area: wasmRun.result },
    manifoldCrossSection: { msPerOp: manifoldRun.msPerOp, area: manifoldRun.result },
    cavalierContours: {
      msPerOpOffsetOnly: cav.msPerOp,
      offsetArea: cav.result,
      exactOffsetArea: 102 * 62 - (4 - Math.PI) * 121,
      outVertices: flats.x.length,
      outArcs: arcs,
    },
  };
}
