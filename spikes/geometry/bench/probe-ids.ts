// Probe how originalID / faceID propagate through ofMesh, transforms and booleans.
import Module from 'manifold-3d';

const wasm = await Module();
wasm.setup();
const { Manifold, Mesh } = wasm;
const cube = Manifold.cube([1, 1, 1], true);
const m = cube.getMesh();
const face = new Uint32Array(m.triVerts.length / 3).map((_, i) => 1000 + i);
const lab = Manifold.ofMesh(new Mesh({ numProp: 3, vertProperties: m.vertProperties, triVerts: m.triVerts, faceID: face } as never));
console.log('cube id', cube.originalID(), 'labelled id', lab.originalID());
const moved = lab.translate([0.5, 0.5, 0.5]);
console.log('moved id', moved.originalID());
const other = Manifold.cube([1, 1, 1]).translate([0.2, 0.2, -0.5]);
const res = moved.subtract(other).add(Manifold.sphere(0.3, 16));
const out = res.getMesh();
console.log('runOriginalID', out.runOriginalID, 'runIndex', out.runIndex);
console.log('faceIDs', [...new Set(out.faceID)].sort((a, b) => a - b).join(','));
