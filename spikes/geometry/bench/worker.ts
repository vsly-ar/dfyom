// Node worker_threads host: the only Node-specific code. Geometry lives in ../src (pure).
import { parentPort, workerData } from 'node:worker_threads';
import Module from 'manifold-3d';
import { buildPart, type BuildOptions } from '../src/build.ts';
import { bench2d } from './lib2d.ts';

export type Job =
  | { kind: 'build'; opts: BuildOptions; warmRuns: number; keepMesh?: boolean }
  | { kind: 'bench2d' };

const tStart = performance.now();
const wasm = await Module();
wasm.setup();
const wasmInitMs = performance.now() - tStart;
const spawnedAt: number = workerData?.spawnedAt ?? 0;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : NaN;
};

let first = true;
parentPort!.on('message', async (job: Job) => {
  try {
    if (job.kind === 'bench2d') {
      parentPort!.postMessage({ ok: true, bench2d: await bench2d(wasm) });
      return;
    }
    const cold = first;
    first = false;
    const r0 = buildPart(wasm, job.opts);
    const warm: Record<string, number>[] = [];
    for (let i = 0; i < job.warmRuns; i++) warm.push(buildPart(wasm, job.opts).timingsMs);
    const keys = Object.keys(r0.timingsMs);
    const warmMedian = Object.fromEntries(keys.map((k) => [k, median(warm.map((w) => w[k]!))]));
    const warmMin = Object.fromEntries(keys.map((k) => [k, Math.min(...warm.map((w) => w[k]!))]));
    const { mesh, ...rest } = r0;
    parentPort!.postMessage({
      ok: true,
      cold,
      wasmInitMs,
      spawnToReadyMs: spawnedAt ? Date.now() - spawnedAt : undefined,
      first: rest,
      warmMedian,
      warmMin,
      warmRuns: job.warmRuns,
      mesh: job.keepMesh ? { positions: mesh.positions, indices: mesh.indices } : undefined,
    });
  } catch (e) {
    parentPort!.postMessage({ ok: false, error: String((e as Error)?.stack ?? e) });
  }
});
parentPort!.postMessage({ ready: true, wasmInitMs });
