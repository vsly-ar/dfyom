#!/usr/bin/env node
// Tier audit (`npm run test:tiers -- <report.json>`): reads a Vitest JSON report
// (`npx vitest run --reporter=json --outputFile=<report.json>`) and lists the files and tests whose
// `heavy` tag disagrees with their measured time. Informational only, never a gate: timings depend
// on the machine's load, so it always exits 0. Rules: docs/conventions/testing.md#tiers
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Untagged code over this many ms idle belongs in `heavy`. */
export const SLOW_MS = 3000
/** A `heavy` file under this many ms may not need the tag (unless it spawns or seeds). */
export const FAST_MS = 500

const isHeavy = (/** @type {{ tags?: string[] }} */ t) => (t.tags ?? []).includes('heavy')

/**
 * @typedef {{ fullName: string, duration?: number | null, status: string, tags?: string[] }} Assertion
 * @typedef {{ name: string, startTime: number, endTime: number, assertionResults: Assertion[] }} FileResult
 * @typedef {{ file: string, ms: number }} FileFinding
 * @typedef {{ file: string, test: string, ms: number }} TestFinding
 */

/**
 * The tier audit of one report. A file's tests carry its file tag in the report, so a file is
 * `heavy` when all its tests are. Its untagged time is its wall time when no test is tagged, else
 * the sum of its untagged tests' durations. Tests that did not run are left out.
 * @param {{ testResults: FileResult[] }} report
 * @param {string} root paths are shown relative to it
 * @returns {{ slowUntagged: FileFinding[], slowUntaggedTests: TestFinding[], fastHeavy: FileFinding[] }}
 */
export function audit(report, root) {
  /** @type {FileFinding[]} */
  const slowUntagged = []
  /** @type {TestFinding[]} */
  const slowUntaggedTests = []
  /** @type {FileFinding[]} */
  const fastHeavy = []
  for (const r of report.testResults) {
    const file = relative(root, r.name)
    const ran = r.assertionResults.filter((a) => a.status === 'passed' || a.status === 'failed')
    if (ran.length === 0) continue
    const wall = r.endTime - r.startTime
    const untagged = ran.filter((a) => !isHeavy(a))
    if (untagged.length === 0) {
      if (wall < FAST_MS) fastHeavy.push({ file, ms: wall })
      continue
    }
    const ms =
      untagged.length === ran.length
        ? wall
        : untagged.reduce((sum, a) => sum + (a.duration ?? 0), 0)
    if (ms > SLOW_MS) slowUntagged.push({ file, ms })
    for (const a of untagged)
      if ((a.duration ?? 0) > SLOW_MS)
        slowUntaggedTests.push({ file, test: a.fullName, ms: a.duration ?? 0 })
  }
  const byMs = (/** @type {{ ms: number }} */ a, /** @type {{ ms: number }} */ b) => b.ms - a.ms
  return {
    slowUntagged: slowUntagged.sort(byMs),
    slowUntaggedTests: slowUntaggedTests.sort(byMs),
    fastHeavy: fastHeavy.sort((a, b) => a.ms - b.ms),
  }
}

/**
 * The audit as text, one finding per line.
 * @param {ReturnType<typeof audit>} a
 */
export function format(a) {
  const s = (/** @type {number} */ ms) => `${(ms / 1000).toFixed(1)} s`
  const lines = [
    `Untagged files over ${s(SLOW_MS)} (tag \`heavy\` or make them faster): ${a.slowUntagged.length}`,
    ...a.slowUntagged.map((f) => `  ${s(f.ms).padStart(7)}  ${f.file}`),
    `Untagged tests over ${s(SLOW_MS)}: ${a.slowUntaggedTests.length}`,
    ...a.slowUntaggedTests.map((t) => `  ${s(t.ms).padStart(7)}  ${t.file} > ${t.test}`),
    `\`heavy\` files under ${s(FAST_MS)} (keep only if they spawn, use worker threads or seed a corpus): ${a.fastHeavy.length}`,
    ...a.fastHeavy.map((f) => `  ${s(f.ms).padStart(7)}  ${f.file}`),
  ]
  return lines.join('\n')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const path = process.argv[2]
  if (!path) {
    console.error('usage: npm run test:tiers -- <vitest-report.json>')
  } else {
    try {
      console.log(format(audit(JSON.parse(readFileSync(path, 'utf8')), process.cwd())))
    } catch (e) {
      console.error(`test:tiers: cannot read ${path}: ${e instanceof Error ? e.message : e}`)
    }
  }
  // informational, never a gate (docs/conventions/testing.md#tiers)
  process.exitCode = 0
}
