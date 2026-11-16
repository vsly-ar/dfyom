// Benchmark driver: runs every build inside Node worker_threads, writes out/results.json + out/part.stl.
import { Worker } from 'node:worker_threads';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import os from 'node:os';
import { toBinaryStl } from '../src/stl.ts';
import { analyticVolumes } from '../src/analytic.ts';
import type { Job } from './worker.ts';
import type { PocketMethod } from '../src/ops.ts';

const outDir = new URL('../out/', import.meta.url);
mkdirSync(outDir, { recursive: true });

class W {
  private w: Worker;
  ready: Promise<number>;
  constructor() {
    const t0 = performance.now();
    this.w = new Worker(new URL('./worker.ts', import.meta.url), {
      execArgv: ['--import', 'tsx'],
      workerData: { spawnedAt: Date.now() },
    });
    this.ready = new Promise((res, rej) => {
      this.w.once('message', () => res(performance.now() - t0));
      this.w.once('error', rej);
    });
  }
  run(job: Job): Promise<any> {
    return new Promise((res, rej) => {
      this.w.once('message', (m) => (m.ok ? res(m) : rej(new Error(m.error))));
      this.w.postMessage(job);
    });
  }
  stop() { return this.w.terminate(); }
}

const fmt = (x: number) => Math.round(x * 100) / 100;
const results: any = {
  machine: {
    uname: execSync('uname -a').toString().trim(),
    cpu: os.cpus()[0]?.model, cores: os.cpus().length, memGB: os.totalmem() / 2 ** 30, node: process.version,
  },
  analytic: analyticVolumes(),
};

// 1. Cold vs warm, default config, 3 fresh workers.
const DEFAULT = { tol: 0.01, pocketMethod: 'loft' as PocketMethod, eager: true };
results.coldWarm = [];
for (let i = 0; i < 3; i++) {
  const w = new W();
  const spawnToReadyMs = await w.ready;
  const r = await w.run({ kind: 'build', opts: DEFAULT, warmRuns: 30, keepMesh: i === 0 });
  if (i === 0) {
    writeFileSync(new URL('part.stl', outDir), new Uint8Array(toBinaryStl(r.mesh.positions, r.mesh.indices)));
    results.default = r.first;
  }
  results.coldWarm.push({ spawnToReadyMs, wasmInitMs: r.wasmInitMs, cold: r.first.timingsMs, warmMedian: r.warmMedian, warmMin: r.warmMin });
  await w.stop();
}

// 2. Lazy (one CSG tree, evaluated once) vs eager per-op evaluation.
{
  const w = new W();
  await w.ready;
  await w.run({ kind: 'build', opts: DEFAULT, warmRuns: 0 }); // discard cold
  const lazy = await w.run({ kind: 'build', opts: { ...DEFAULT, eager: false }, warmRuns: 30 });
  const eager = await w.run({ kind: 'build', opts: DEFAULT, warmRuns: 30 });
  results.lazyVsEager = { lazyTotalMedian: lazy.warmMedian.total, eagerTotalMedian: eager.warmMedian.total };
  await w.stop();
}

// 3. Tolerance sweep x pocket method.
results.sweep = [];
{
  const w = new W();
  await w.ready;
  await w.run({ kind: 'build', opts: DEFAULT, warmRuns: 0 });
  for (const tol of [0.1, 0.05, 0.01, 0.005, 0.001]) {
    for (const pocketMethod of ['loft', 'minkowski', 'stairs'] as PocketMethod[]) {
      const warmRuns = pocketMethod === 'stairs' && tol < 0.01 ? 1 : 5;
      const r = await w.run({ kind: 'build', opts: { tol, pocketMethod, eager: true }, warmRuns });
      results.sweep.push({
        tol, pocketMethod, info: r.first.info, numTri: r.first.stats.numTri, status: r.first.stats.status,
        volumeErrorPct: r.first.stats.volumeErrorPct, pieces: r.first.stats.pieces,
        zeroAreaTris: r.first.stats.zeroAreaTris, tinyTris: r.first.stats.tinyTris,
        pocketMs: r.warmMedian.pocket, booleansMs: r.warmMedian.booleans, totalMs: r.warmMedian.total,
        labelChecks: r.first.labelChecks,
      });
      console.log(`tol=${tol} ${pocketMethod}: tris=${r.first.stats.numTri} total=${fmt(r.warmMedian.total)}ms pocket=${fmt(r.warmMedian.pocket)}ms volErr=${r.first.stats.volumeErrorPct.toFixed(4)}%`);
    }
  }
  await w.stop();
}

// 4. 2D libraries.
{
  const w = new W();
  await w.ready;
  results.bench2d = (await w.run({ kind: 'bench2d' })).bench2d;
  await w.stop();
}

writeFileSync(new URL('results.json', outDir), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ machine: results.machine, default: results.default, coldWarm: results.coldWarm, lazyVsEager: results.lazyVsEager, bench2d: results.bench2d }, null, 2));
