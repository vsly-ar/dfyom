// `npm run typecheck`: every TypeScript project at once, with build info kept between runs.
// Docs: docs/conventions/testing.md#commands. The pre-commit hook runs it with `--staged` (DF1599).
//
//   node scripts/typecheck.mjs            check every project; exit 1 on a type error
//   node scripts/typecheck.mjs --staged   only when a staged file can change a type (`touchesTypes`)
//
// The build info lies in `node_modules/.cache`, one folder per checkout: worktrees link one
// `node_modules`, and Git never sees it. It holds a hash of every file, so it cannot go stale. In CI
// (`CI` set) there is none to reuse: the projects run one after the other without it.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isCI } from './eslint.mjs'

const CACHE = 'node_modules/.cache/typecheck'
const TSC = 'node_modules/typescript7/bin/tsc'

/** The projects, as `tsc -p` takes them. */
export const PROJECTS = ['tsconfig.node.json', 'tsconfig.web.json', 'scripts']

/** Whether a changed file can change what the type check says. */
export const touchesTypes = (path) =>
  /\.[cm]?tsx?$/.test(path) ||
  /(^|\/)tsconfig[^/]*\.json$/.test(path) ||
  /^(src|e2e)\/.*\.json$/.test(path) ||
  /^package(-lock)?\.json$/.test(path)

/** `tsc`'s arguments for `project`; `dir`: the checkout, which has build info of its own. */
export function tscArgs(project, dir, env) {
  const args = [TSC, '--noEmit', '-p', project]
  if (isCI(env)) return args
  const checkout = createHash('sha256').update(dir).digest('hex').slice(0, 12)
  const info = join(CACHE, checkout, `${basename(project, '.json')}.tsbuildinfo`)
  return [...args, '--incremental', '--tsBuildInfoFile', info]
}

const children = new Set()

/** Checks one project; its output is printed when it ends, so two never mix. */
function check(project) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, tscArgs(project, process.cwd(), process.env), {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.add(child)
    const out = []
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => out.push(d))
    const done = (code) => {
      children.delete(child)
      process.stdout.write(Buffer.concat(out))
      resolve(code === 0)
    }
    child.on('error', (e) => {
      out.push(Buffer.from(`${e}\n`))
      done(1)
    })
    child.on('close', done)
  })
}

async function main() {
  if (process.argv.includes('--staged')) {
    const staged = execFileSync('git', ['diff', '--cached', '--name-only', '-z'], {
      encoding: 'utf8',
    }).split('\0')
    if (!staged.some(touchesTypes)) return
  }
  for (const s of ['SIGINT', 'SIGTERM'])
    process.on(s, () => {
      for (const c of children) c.kill(s)
      process.exitCode = 1
    })
  let ok = true
  if (isCI(process.env)) for (const p of PROJECTS) ok = (await check(p)) && ok
  else ok = (await Promise.all(PROJECTS.map(check))).every(Boolean)
  if (!ok) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
