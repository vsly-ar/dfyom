// Probe: is the stairs pocket closed off (separate inverted shell)?
import Module from 'manifold-3d';
import { pocket, type Ctx } from '../src/ops.ts';
import { Arena, SurfaceRegistry } from '../src/mesh.ts';

const wasm = await Module();
wasm.setup();
for (const m of ['stairs', 'loft'] as const) {
  const ctx: Ctx = { wasm, reg: new SurfaceRegistry(), arena: new Arena(), tol: 0.01, info: {} };
  const p = pocket(ctx, m);
  const bb = p.boundingBox();
  const parts = p.decompose();
  console.log(m, 'removal pieces', parts.length, parts.map((x) => x.volume().toFixed(2)).join(' '), 'bbox z', bb.min[2], bb.max[2], 'genus', p.genus());
  const box = wasm.Manifold.cube([100, 60, 20]).translate([0, 0, -20.5]);
  const r = box.subtract(p);
  console.log('  box-pocket pieces', r.decompose().map((x) => x.volume().toFixed(1)).join(' '));
}
