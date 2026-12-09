// CI `merge` job: checks that the Vitest blob reports of every shard arrived before
// `vitest --merge-reports` joins them. Without it a shard that died before writing its report would
// leave its files out of the merged run, which would then pass on the rest.
// Docs: docs/conventions/testing.md#ci; plan: docs/plans/proposal-test-tiers.md (TT7, S8).
//
//   node scripts/ci-blobs.mjs <dir>     exit 1 unless <dir> holds blob-1-N.json … blob-N-N.json
import { readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const BLOB = /^blob-(\d+)-(\d+)\.json$/

/**
 * What is wrong with a set of blob file names (Vitest names them `blob-<index>-<count>.json`), or
 * `undefined` when they are exactly one report per shard of one shard count.
 * @param {readonly string[]} names
 * @returns {string | undefined}
 */
export function blobProblem(names) {
  const blobs = names.map((n) => BLOB.exec(n))
  if (blobs.length === 0) return 'no blob reports'
  const stray = names.filter((_, i) => blobs[i] === null)
  if (stray.length > 0) return `not a shard's blob report: ${stray.join(', ')}`
  const counts = new Set(blobs.map((m) => Number(m?.[2])))
  if (counts.size > 1) return `blob reports of different shard counts: ${[...counts].join(', ')}`
  const count = Number(blobs[0]?.[2])
  const have = new Set(blobs.map((m) => Number(m?.[1])))
  const missing = []
  for (let i = 1; i <= count; i++) if (!have.has(i)) missing.push(i)
  if (missing.length > 0)
    return `missing the blob report of shard ${missing.join(', ')} of ${count}`
  return undefined
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2]
  if (!dir) {
    console.error('usage: node scripts/ci-blobs.mjs <dir>')
    process.exit(2)
  }
  let names = []
  try {
    names = readdirSync(dir)
  } catch {
    // No directory: no reports.
  }
  const problem = blobProblem(names)
  if (problem) {
    console.error(`ci-blobs: ${problem} in ${dir}`)
    process.exitCode = 1
  } else console.log(`ci-blobs: ${names.length} shard report(s) in ${dir}`)
}
