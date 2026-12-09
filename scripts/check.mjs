// `npm run check`: typecheck, lint and format:check beside the tests, each step's output buffered.
// Docs: docs/conventions/testing.md#commands; plan: docs/plans/proposal-test-tiers.md (TT2, S1).
//
//   node scripts/check.mjs            all steps at once; a status line per step as it ends, then
//                                     the full output of each failed step; exit 1 if any failed
//   node scripts/check.mjs --serial   the old behaviour: one step after the other, output streamed,
//                                     stop at the first failure
//   node scripts/check.mjs --skip test
//                                     leave steps out (comma-separated): CI's `static` job runs the
//                                     rest and shards the tests over jobs of their own (TT7, S8)
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

/**
 * The steps, each an npm script. In parallel mode the test step starts first: it is the long pole
 * (≈ 6 min against ≈ 2 min for the rest together). In serial mode they run in `SERIAL_ORDER`, the
 * cheap ones first, as `check` did before TT2.
 */
export const STEPS = ['test', 'typecheck', 'lint', 'format:check']
export const SERIAL_ORDER = ['typecheck', 'lint', 'format:check', 'test']

/** @param {string[]} argv */
export function parseArgs(argv) {
  /** @type {{ serial: boolean, help: boolean, skip: string[] }} */
  const opts = { serial: false, help: false, skip: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--serial') opts.serial = true
    else if (a === '--help' || a === '-h') opts.help = true
    else if (a === '--skip' || a.startsWith('--skip=')) {
      const value = a === '--skip' ? argv[++i] : a.slice('--skip='.length)
      if (!value) throw new Error('check: --skip needs a step name')
      for (const name of value.split(',')) {
        if (!STEPS.includes(name))
          throw new Error(`check: --skip: unknown step ${name} (steps: ${STEPS.join(', ')})`)
        opts.skip.push(name)
      }
    } else throw new Error(`check: unknown option ${a} (use --serial, --skip <steps> or --help)`)
  }
  return opts
}

/**
 * The steps to run, in `order`, without the skipped ones.
 * @param {readonly string[]} order
 * @param {readonly string[]} skip
 */
export function selectSteps(order, skip) {
  return order.filter((s) => !skip.includes(s))
}

/** @param {number} ms */
export function formatDuration(ms) {
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)} s`
  const m = Math.floor(s / 60)
  return `${m} min ${Math.round(s - m * 60)} s`
}

/**
 * One status line: `check: lint        ok      1 min 54 s`.
 * @param {{ name: string, code: number | null, signal?: string | null, stopped?: boolean, ms: number }} r
 */
export function statusLine(r) {
  const name = r.name.padEnd(Math.max(...STEPS.map((s) => s.length)))
  const state =
    r.code === 0
      ? 'ok'
      : r.stopped
        ? 'stopped'
        : r.signal
          ? `killed (${r.signal})`
          : `FAILED (exit ${r.code})`
  return `check: ${name}  ${state.padEnd(18)}${formatDuration(r.ms)}`
}

/**
 * The text printed after all steps ended: the full output of each failed step, then a summary.
 * @param {{ name: string, code: number | null, signal?: string | null, ms: number, output: string }[]} results
 * @param {number} wallMs
 */
export function report(results, wallMs) {
  const failed = results.filter((r) => r.code !== 0)
  const parts = failed.map(
    (r) => `\n===== ${r.name}: output =====\n${r.output.trimEnd()}\n===== end of ${r.name} =====\n`,
  )
  const names = failed.map((r) => r.name).join(', ')
  parts.push(
    failed.length === 0
      ? `check: all ${results.length} steps passed in ${formatDuration(wallMs)}`
      : `check: FAILED: ${names} (${formatDuration(wallMs)})`,
  )
  return parts.join('\n')
}

/** Exit code for the results: 0 when every step passed. */
export function exitCode(results) {
  return results.every((r) => r.code === 0) ? 0 : 1
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
/** @type {Set<import('node:child_process').ChildProcess>} */
const children = new Set()
/** Set once Ctrl-C (or SIGTERM) arrived: steps ending after it were stopped, not failed. */
let interrupted = false

/**
 * Kill a step and everything it started: its process group (it is the leader, `detached`). Also
 * after the leader (npm) exited: until the step's pipes close (`close`, which removes it from
 * `children`), some of the group still runs (tsgo outlives an interrupted npm).
 */
function killTree(child, signal) {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'])
    else process.kill(-child.pid, signal)
  } catch {
    // Already gone.
  }
}

/**
 * Run one npm script. `buffer`: collect stdout and stderr in one string (parallel mode); otherwise
 * inherit the terminal (serial mode).
 * @returns {Promise<{ name: string, code: number | null, signal: string | null, ms: number, output: string }>}
 */
function runStep(name, buffer, env) {
  const start = Date.now()
  return new Promise((resolveStep) => {
    const child = spawn(npm, ['run', '--silent', name], {
      stdio: buffer ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      // Its own process group, so Ctrl-C reaches the whole tree through `killTree` (Vitest workers,
      // ESLint's child Node) and leaves no orphans.
      detached: process.platform !== 'win32',
      env,
      shell: process.platform === 'win32',
    })
    children.add(child)
    const chunks = []
    child.stdout?.on('data', (d) => chunks.push(d))
    child.stderr?.on('data', (d) => chunks.push(d))
    const done = (code, signal) => {
      children.delete(child)
      resolveStep({
        name,
        code,
        signal,
        stopped: interrupted,
        ms: Date.now() - start,
        output: Buffer.concat(chunks).toString('utf8'),
      })
    }
    child.on('error', (e) => {
      chunks.push(Buffer.from(String(e)))
      done(1, null)
    })
    child.on('close', done)
  })
}

function onInterrupt(signal) {
  if (interrupted) return
  interrupted = true
  process.stderr.write(`\ncheck: ${signal}, stopping ${children.size} step(s)\n`)
  for (const c of children) killTree(c, 'SIGTERM')
  // A step that ignores SIGTERM gets SIGKILL; the timer must not keep us alive otherwise.
  setTimeout(() => {
    for (const c of children) killTree(c, 'SIGKILL')
    process.exit(130)
  }, 3000).unref()
  const wait = () => (children.size === 0 ? process.exit(130) : setTimeout(wait, 50))
  wait()
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(
      'usage: node scripts/check.mjs [--serial] [--skip <step>[,<step>]]  (docs/conventions/testing.md#commands)',
    )
    return
  }
  process.on('SIGINT', () => onInterrupt('SIGINT'))
  process.on('SIGTERM', () => onInterrupt('SIGTERM'))
  // Our own exit (an uncaught error) must not leave the detached steps running either.
  process.on('exit', () => {
    for (const c of children) killTree(c, 'SIGKILL')
  })
  const start = Date.now()

  if (opts.serial) {
    const steps = selectSteps(SERIAL_ORDER, opts.skip)
    for (const name of steps) {
      console.log(`check: ${name}`)
      const r = await runStep(name, false, process.env)
      console.log(statusLine(r))
      if (r.code !== 0) {
        console.log(`check: FAILED: ${name} (${formatDuration(Date.now() - start)})`)
        process.exitCode = 1
        return
      }
    }
    console.log(`check: all ${steps.length} steps passed in ${formatDuration(Date.now() - start)}`)
    return
  }

  // Buffered output is not a terminal; keep the colours the steps would show in one.
  const env = process.stdout.isTTY ? { ...process.env, FORCE_COLOR: '1' } : process.env
  const steps = selectSteps(STEPS, opts.skip)
  const skipped = opts.skip.length > 0 ? `, skipping ${opts.skip.join(', ')}` : ''
  console.log(
    `check: running ${steps.join(', ')} in parallel${skipped} (--serial for one after the other)`,
  )
  const results = await Promise.all(
    steps.map((name) =>
      runStep(name, true, env).then((r) => {
        console.log(statusLine(r))
        return r
      }),
    ),
  )
  console.log(report(results, Date.now() - start))
  process.exitCode = exitCode(results)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exitCode = 1
  })
}
