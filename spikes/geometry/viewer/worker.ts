// Browser Web Worker host: same pure build as the Node bench.
import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { buildPart, type BuildOptions } from '../src/build.ts';

const t0 = performance.now();
const ready = Module({ locateFile: () => wasmUrl }).then((w) => {
  w.setup();
  return { wasm: w, initMs: performance.now() - t0 };
});

self.onmessage = async (e: MessageEvent<BuildOptions>) => {
  try {
    const { wasm, initMs } = await ready;
    const r = buildPart(wasm, e.data);
    const { positions, indices, triSurface, surfaceNames } = r.mesh;
    const pos = positions.slice(), idx = indices.slice(), surf = triSurface.slice();
    (self as unknown as Worker).postMessage(
      { ok: true, initMs, timingsMs: r.timingsMs, stats: r.stats, info: r.info, positions: pos, indices: idx, triSurface: surf, surfaceNames },
      [pos.buffer, idx.buffer, surf.buffer],
    );
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: String(err) });
  }
};
