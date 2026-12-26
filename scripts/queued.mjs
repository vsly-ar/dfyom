#!/usr/bin/env node
// `npm run queued -- <command>`: one full suite at a time on this machine, for all worktrees and
// agents. Waits its turn, runs the command, blocks until it ends, then prints a short result.
// Docs: docs/conventions/testing.md#full-suites-one-at-a-time
//
//   npm run queued -- npm run check
//   npm run queued -- npm run e2e
//
// - The output goes to a log file, whose path is printed first and last; exit code = the command's.
// - Failed test files of a Vitest or Playwright run (`SUITES`) run once more. The exit code turns 0
//   only when they were the whole failure and all of them pass; "failed twice" is listed apart.
// - The lock is a TCP port on 127.0.0.1: the system frees it when its holder dies, however it
//   dies. Waiters hold a connection to the holder and notice its end at once.
// - `heavy` (a user's wrapper that limits CPUs) is put in front when it is installed.
import { spawn } from 'node:child_process'
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { connect, createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { formatDuration } from './check.mjs'

/** Below the ports a system gives to outgoing connections (Linux: from 32768). */
const PORT = Number(process.env.DFYOM_QUEUE_PORT ?? 29653)
/** Set for the command: a queued command inside it runs at once instead of waiting for itself. */
const HELD = 'DFYOM_QUEUE_HELD'
const APP = 'dfyom-queue'
/** More failed files than this are no flakes: not run again. */
export const MAX_RERUN = 20
const KEEP_LOGS_MS = 7 * 24 * 3600_000

// --- the lock ---------------------------------------------------------------------------------

const line = (value) => `${JSON.stringify(value)}\n`

/** Calls `onMessage` for each JSON line of a socket. */
function readLines(socket, onMessage) {
  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const l of lines) {
      try {
        onMessage(JSON.parse(l))
      } catch {
        onMessage(null)
      }
    }
  })
}

/** Holds the port and tells every waiter who holds it and its place; null when it is taken. */
function tryHold(port, holder) {
  return new Promise((resolve, reject) => {
    /** @type {{ socket: import('node:net').Socket, arrived: number }[]} */
    let waiters = []
    const places = () =>
      waiters.forEach((w, i) => w.socket.write(line({ app: APP, holder, place: i + 1 })))
    const server = createServer((socket) => {
      socket.on('error', () => {})
      socket.on('close', () => {
        waiters = waiters.filter((w) => w.socket !== socket)
        places()
      })
      readLines(socket, (m) => {
        if (typeof m?.arrived !== 'number') return socket.destroy()
        waiters.push({ socket, arrived: m.arrived })
        waiters.sort((a, b) => a.arrived - b.arrived)
        places()
      })
    })
    server.on('error', (e) => (e.code === 'EADDRINUSE' ? resolve(null) : reject(e)))
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () =>
      resolve({
        release: () =>
          new Promise((done) => {
            server.close(() => done())
            const open = waiters
            waiters = []
            for (const w of open) w.socket.destroy()
          }),
      }),
    )
  })
}

/** Resolves with the last known place in the line once the holder is gone. */
function waitForHolder(port, arrived, onHolder) {
  return new Promise((resolve, reject) => {
    let place = 1
    let known = false
    const socket = connect({ port, host: '127.0.0.1' })
    const stranger = () => {
      socket.destroy()
      reject(new Error(`port ${port} belongs to another program: set DFYOM_QUEUE_PORT`))
    }
    const timer = setTimeout(stranger, 30_000)
    socket.on('connect', () => socket.write(line({ arrived })))
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(timer)
      resolve(place)
    })
    readLines(socket, (m) => {
      if (m?.app !== APP) return stranger()
      clearTimeout(timer)
      place = m.place
      if (!known) onHolder(m.holder, m.place)
      known = true
    })
  })
}

/**
 * Waits for the lock; `onWait(holder, place)` is called for each holder waited for. First come,
 * first served: when the holder ends, the waiters try in the order of their arrival.
 */
export async function acquire({ port = PORT, holder, onWait = () => {} }) {
  const arrived = Date.now()
  for (;;) {
    const lock = await tryHold(port, holder)
    if (lock) return lock
    const place = await waitForHolder(port, arrived, onWait)
    await new Promise((done) => setTimeout(done, (place - 1) * 300))
  }
}

// --- what failed ------------------------------------------------------------------------------

const vitest = {
  /** The failed files, or null when the output shows a failure beyond them. */
  failedFiles(output) {
    const files = [
      ...output.matchAll(/^\s*FAIL\s+(?:\|[^|]+\|\s+)?(\S+\.test\.[cm]?[jt]sx?)(?=\s|$)/gm),
    ].map((m) => m[1])
    const unique = [...new Set(files)]
    const count = Number(/^\s*Test Files\s+(\d+) failed/m.exec(output)?.[1] ?? 0)
    if (count !== unique.length || /^\s*Vitest caught \d+ unhandled error/m.test(output))
      return null
    return unique
  },
  rerun: (files) => ['npx', 'vitest', 'run', ...files],
}

const playwright = {
  failedFiles(output) {
    const tests = [...output.matchAll(/^\s+\d+\) (?:\[[^\]]+\] › )?(\S+\.e2e\.ts):\d+:\d+ › /gm)]
    const count = Number(/^\s+(\d+) failed$/m.exec(output)?.[1] ?? 0)
    if (count !== tests.length || /^\s+\d+ (did not run|interrupted)$/m.test(output)) return null
    return [...new Set(tests.map((m) => m[1]))]
  },
  rerun: (files) => ['npx', 'playwright', 'test', ...files],
}

/** The commands whose failed test files run again; others only report their exit code. */
export const SUITES = [
  {
    match: /^npm (run (-s |--silent )?check|run (-s |--silent )?test(:t[12])?|(-s )?test)$/,
    ...vitest,
  },
  { match: /^npx vitest run(?!.*\s(--config|-c)\b)/, ...vitest },
  { match: /^npm run (-s |--silent )?e2e( |$)/, ...playwright },
  { match: /^npx playwright test/, ...playwright },
]

/** @param {string[]} command */
export function suiteOf(command) {
  const text = command.filter((a, i) => i > 0 || basename(a) !== 'heavy').join(' ')
  return SUITES.find((s) => s.match.test(text))
}

/**
 * The failed test files of a run, and whether they are all that failed (`check` names its failed
 * steps; a run that crashed or lost tests prints other counts).
 */
export function failures(suite, output) {
  // eslint-disable-next-line no-control-regex
  const text = output.replace(/\x1b\[[0-9;]*m/g, '')
  const files = suite.failedFiles(text)
  const steps = /^check: FAILED: (.*) \(/m.exec(text)?.[1]
  return {
    files: files ?? [],
    whole: files !== null && files.length > 0 && (steps === undefined || steps === 'test'),
  }
}

/** The result as printed. */
export function summary({ command, code, ms, log, twice, once, tail }) {
  const state = code === 0 ? 'passed' : `FAILED (exit ${code})`
  const lines = [`queued: ${state} in ${formatDuration(ms)}: ${command.join(' ')}`]
  const list = (title, files) => {
    if (files.length > 0) lines.push(`  ${title}:`, ...files.map((f) => `    ${f}`))
  }
  list('failed twice', twice)
  list('failed once, passed when run again', once)
  if (tail) lines.push(...tail.split('\n').map((l) => `  | ${l}`))
  lines.push(`  log: ${log}`)
  return lines.join('\n')
}

// --- running ----------------------------------------------------------------------------------

/** Path of the user's `heavy`, if any: on the PATH or in ~/.local/bin. */
function heavy() {
  const dirs = [...(process.env.PATH ?? '').split(delimiter), join(homedir(), '.local', 'bin')]
  return dirs
    .map((d) => join(d, 'heavy'))
    .find((p) => {
      try {
        accessSync(p, constants.X_OK)
        return statSync(p).isFile()
      } catch {
        return false
      }
    })
}

/** On disk, not in a memory-backed /tmp; old logs go. */
function logFile() {
  const dir = existsSync('node_modules')
    ? join('node_modules', '.cache', 'queued')
    : join(tmpdir(), APP)
  mkdirSync(dir, { recursive: true })
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    try {
      if (Date.now() - statSync(path).mtimeMs > KEEP_LOGS_MS) rmSync(path, { force: true })
    } catch {
      // another run removed it
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return join(process.cwd(), relative(process.cwd(), dir), `${stamp}-${process.pid}.log`)
}

/** @type {import('node:child_process').ChildProcess | undefined} */
let child

function killChild(signal) {
  if (child?.pid === undefined) return
  try {
    // its own group: npm, the shell and the test workers
    if (process.platform === 'win32') child.kill(signal)
    else process.kill(-child.pid, signal)
  } catch {
    // already gone
  }
}

/** The exit code once a signal arrived. */
let stopped = 0

/** Runs the command with its output in the log; resolves with the exit code. */
function run(command, log) {
  const wrapper = basename(command[0]) === 'heavy' ? undefined : heavy()
  const [file, ...args] = wrapper ? [wrapper, ...command] : command
  const fd = openSync(log, 'a')
  return new Promise((resolve) => {
    child = spawn(file, args, {
      stdio: ['ignore', fd, fd],
      detached: process.platform !== 'win32',
      shell: process.platform === 'win32',
      env: { ...process.env, [HELD]: '1' },
    })
    closeSync(fd)
    child.on('error', (e) => {
      console.error(`queued: ${e.message}`)
      child = undefined
      resolve(127)
    })
    child.on('close', (code) => {
      child = undefined
      if (stopped) process.exit(stopped)
      resolve(code ?? 1)
    })
  })
}

async function main() {
  const command = process.argv.slice(2)
  if (command.length === 0 || command[0] === '--help' || command[0] === '-h') {
    console.log('usage: npm run queued -- <command>  (docs/conventions/testing.md)')
    return command.length === 0 ? 2 : 0
  }
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ])
    process.on(signal, () => {
      stopped = code
      if (!child) process.exit(code)
      killChild('SIGTERM')
      // what ignores it is killed on exit
      setTimeout(() => process.exit(code), 3000)
    })
  process.on('exit', () => killChild('SIGKILL'))

  const text = command.join(' ')
  const lock =
    process.env[HELD] === '1'
      ? undefined
      : await acquire({
          holder: { pid: process.pid, command: text, cwd: process.cwd() },
          onWait: (h, place) =>
            console.log(
              `queued: waiting, number ${place} in line, for "${h.command}" ` +
                `(pid ${h.pid}, ${h.cwd})`,
            ),
        })
  try {
    const log = logFile()
    console.log(`queued: running ${text}\n  log: ${log}`)
    const start = Date.now()
    let code = await run(command, log)
    let twice = []
    let once = []
    const suite = suiteOf(command)
    const failed = code === 0 || !suite ? undefined : failures(suite, readFileSync(log, 'utf8'))
    if (failed && failed.files.length > 0 && failed.files.length <= MAX_RERUN) {
      console.log(`queued: running ${failed.files.length} failed test file(s) again`)
      const before = statSync(log).size
      const again = await run(suite.rerun(failed.files), log)
      const second = failures(suite, readFileSync(log).subarray(before).toString('utf8'))
      // a rerun that failed without naming files proves nothing for any of them
      twice = again === 0 ? [] : second.files.length > 0 ? second.files : failed.files
      once = failed.files.filter((f) => !twice.includes(f))
      if (again === 0 && failed.whole) code = 0
    }
    const tail =
      code !== 0 && twice.length === 0
        ? readFileSync(log, 'utf8').trimEnd().split('\n').slice(-15).join('\n')
        : undefined
    console.log(summary({ command, code, ms: Date.now() - start, log, twice, once, tail }))
    return code
  } finally {
    await lock?.release()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`queued: ${e instanceof Error ? e.message : e}`)
      process.exit(2)
    },
  )
}
