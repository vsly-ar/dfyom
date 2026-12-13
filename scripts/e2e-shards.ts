// Splits the e2e specs over CI's `e2e` shards by measured time: the longest file first, each to the
// shard with the least time so far. Playwright's own `--shard` cuts the file list in order into
// equal numbers of tests, so the long run-* and golden-path-* files met in two shards (DF687).
// `playwright.config.ts` runs `shardOf`'s files when DFYOM_E2E_SHARD=i/n is set.
// Doc: docs/conventions/testing.md#ci-e2e-job
//
//   node scripts/e2e-shards.ts <n>                            the n shards with their expected times
//   gh run view <id> --log | node scripts/e2e-shards.ts --update    e2e/durations.json from a run
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

// from the repo root, where npm and Playwright run: no `import.meta`, Playwright loads this file as
// CommonJS
const E2E = resolve('e2e')
const DURATIONS = join(E2E, 'durations.json')

type Seconds = Readonly<Record<string, number>>

export interface Shard {
  readonly files: string[]
  seconds: number
}

/** The spec files, as paths in `e2e/`. */
export function specFiles(): string[] {
  return readdirSync(E2E, { recursive: true, encoding: 'utf8' })
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => f.endsWith('.e2e.ts'))
    .sort()
}

/** Measured seconds by spec file. */
export function measuredSeconds(): Seconds {
  return (JSON.parse(readFileSync(DURATIONS, 'utf8')) as { seconds: Seconds }).seconds
}

/**
 * `files` in `count` shards, every file in exactly one. A file without a measured time counts as
 * the mean one, so a new spec needs no entry.
 */
export function splitByTime(files: readonly string[], seconds: Seconds, count: number): Shard[] {
  const known = files.flatMap((f) => seconds[f] ?? [])
  const mean = known.length === 0 ? 1 : known.reduce((a, b) => a + b, 0) / known.length
  const timed = files
    .map((file) => ({ file, s: seconds[file] ?? mean }))
    .sort((a, b) => b.s - a.s || (a.file < b.file ? -1 : 1))
  const shards = Array.from({ length: count }, (): Shard => ({ files: [], seconds: 0 }))
  for (const { file, s } of timed) {
    const least = shards.reduce((a, b) => (b.seconds < a.seconds ? b : a))
    least.files.push(file)
    least.seconds += s
  }
  for (const shard of shards) shard.files.sort()
  return shards
}

/**
 * The spec files of shard `spec` ("2/6"); throws on anything else, so a mistyped shard fails
 * instead of running the wrong tests.
 */
export function shardOf(
  spec: string,
  files: readonly string[] = specFiles(),
  seconds: Seconds = measuredSeconds(),
): string[] {
  const m = /^(\d+)\/(\d+)$/.exec(spec)
  const [i, n] = [Number(m?.[1]), Number(m?.[2])]
  const shard = m === null || i < 1 ? undefined : splitByTime(files, seconds, n)[i - 1]
  if (shard === undefined)
    throw new Error(`DFYOM_E2E_SHARD is "<shard>/<count>", e.g. 2/6, not "${spec}"`)
  if (shard.files.length === 0) throw new Error(`no e2e spec left for shard ${spec}`)
  return shard.files
}

const UNIT: Readonly<Record<string, number>> = { ms: 0.001, s: 1, m: 60 }

/** Seconds by spec file from the `list` reporter's lines in a CI log (passed tests). */
export function secondsFromLog(log: string): Record<string, number> {
  const out: Record<string, number> = {}
  // eslint-disable-next-line no-control-regex
  const plain = log.replace(/\x1b\[[0-9;]*m/g, '')
  const line = /✓ +\d+ e2e\/(\S+\.e2e\.ts):\d+:\d+ .*\(([\d.]+)(ms|s|m)\)\s*$/gm
  for (const [, file, value, unit] of plain.matchAll(line))
    out[file!] = (out[file!] ?? 0) + Number(value) * UNIT[unit!]!
  return out
}

/** Writes e2e/durations.json from a CI log on stdin; a spec the log lacks keeps its time. */
function update(): void {
  const now = secondsFromLog(readFileSync(0, 'utf8'))
  if (Object.keys(now).length === 0) throw new Error('no passed e2e tests in the log')
  const file = JSON.parse(readFileSync(DURATIONS, 'utf8')) as { seconds: Seconds }
  const merged: Seconds = { ...file.seconds, ...now }
  const seconds = Object.fromEntries(
    specFiles().flatMap((f) =>
      merged[f] === undefined ? [] : [[f, Math.max(1, Math.round(merged[f]))]],
    ),
  )
  writeFileSync(DURATIONS, `${JSON.stringify({ ...file, seconds }, null, 2)}\n`)
  console.log(`${Object.keys(now).length} spec files timed`)
}

if (process.argv[1]?.endsWith('e2e-shards.ts') === true) {
  const arg = process.argv[2] ?? ''
  if (arg === '--update') update()
  else if (/^[1-9]\d*$/.test(arg))
    splitByTime(specFiles(), measuredSeconds(), Number(arg)).forEach((s, i) => {
      const minutes = (s.seconds / 60).toFixed(1)
      console.log(`${i + 1}/${arg}: ${minutes} min, ${s.files.length} files: ${s.files.join(' ')}`)
    })
  else {
    console.error('usage: node scripts/e2e-shards.ts <count> | --update < ci.log')
    process.exitCode = 1
  }
}
