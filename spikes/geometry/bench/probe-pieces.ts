// Probe: which disconnected pieces does each pocket method produce?
import Module from 'manifold-3d';
import { buildPart } from '../src/build.ts';

const wasm = await Module();
wasm.setup();
for (const m of ['loft', 'stairs', 'minkowski'] as const) {
  const r = buildPart(wasm, { tol: 0.01, pocketMethod: m, eager: true });
  console.log(m, r.stats.pieceVolumes.map((v) => v.toPrecision(4)).join(' '), JSON.stringify(r.stats.smallestPieceBox));
}
