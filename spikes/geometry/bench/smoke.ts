// Quick single-threaded smoke run: all pocket methods, plus a simplify() probe.
import Module from 'manifold-3d';
import { buildPart } from '../src/build.ts';

const wasm = await Module();
wasm.setup();
for (const m of ['loft', 'stairs', 'minkowski'] as const) {
  for (const simplify of [undefined, 0.001]) {
    const r = buildPart(wasm, { tol: 0.01, pocketMethod: m, eager: true, simplify });
    const s = r.stats;
    console.log(`${m} simplify=${simplify}: tris=${s.numTri} status=${s.status} zeroArea=${s.zeroAreaTris} tiny=${s.tinyTris} volErr=${s.volumeErrorPct.toFixed(4)}% pieces=${s.pieces} genus=${s.genus} surfaces=${Object.keys(r.surfaceTris).length}`);
    for (const [k, v] of Object.entries(r.labelChecks)) if (!/^\d+ ok \/ 0 bad/.test(v) || k.startsWith('pocket1.floor')) console.log('   ', k, v);
  }
}
