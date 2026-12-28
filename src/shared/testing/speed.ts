// Speed measured against a fixed workload run in turn with the measured one, for the quick speed
// tests of the normal checks (docs/conventions/testing.md#quick-speed-tests). A slow or loaded
// machine slows both alike, so the quotient holds where milliseconds do not.

let sink = 0

/** The unit of `timesUnit`: number work, small objects and a map, ≈ 4 ms on a developer machine. */
function unit(): void {
  const seen = new Map<number, { x: number; y: number }>()
  let v = 1
  for (let i = 0; i < 60_000; i++) {
    v = (v * 1_664_525 + 1_013_904_223) >>> 0
    const p = { x: Math.sqrt(v), y: Math.atan2(v, i + 1) }
    if ((v & 7) === 0) seen.set(v & 0xffff, p)
    sink += p.x * p.y
  }
  sink = (sink + seen.size) % 1e9
}

async function time(run: () => unknown): Promise<number> {
  const t = performance.now()
  await run()
  return performance.now() - t
}

/**
 * The shortest of `rounds` runs of each, taken in turn after one warm-up: a burst of load must hit
 * every round of one and none of the other to change the quotient.
 */
async function shortest(runs: readonly (() => unknown)[], rounds: number): Promise<number[]> {
  const best = runs.map(() => Infinity)
  for (let k = 0; k <= rounds; k++)
    for (const [i, run] of runs.entries()) {
      const ms = await time(run)
      if (k > 0) best[i] = Math.min(best[i]!, ms)
    }
  return best
}

/**
 * How many units of the fixed workload `run` takes. The units are timed in blocks of about half
 * the run's length: a single short one finds a calm moment that a long run on a loaded machine
 * does not.
 */
export async function timesUnit(run: () => unknown, rounds = 7): Promise<number> {
  const [first, one] = await shortest([run, unit], 1)
  const units = Math.max(1, Math.round(first! / one! / 2))
  const block = () => {
    for (let k = 0; k < units; k++) unit()
  }
  const [ms, blockMs] = await shortest([run, block], rounds)
  return ms! / (blockMs! / units)
}

/**
 * How many times as long `large` takes as `small`. `small` is timed in blocks of about half the
 * length of `large`, for the reason `timesUnit` gives (DF1583).
 */
export async function timesAsLong(
  large: () => unknown,
  small: () => unknown,
  rounds = 5,
): Promise<number> {
  const [first, one] = await shortest([large, small], 1)
  const count = Math.max(1, Math.round(first! / one! / 2))
  const block = async () => {
    for (let k = 0; k < count; k++) await small()
  }
  const [a, b] = await shortest([large, block], rounds)
  return a! / (b! / count)
}
