#!/usr/bin/env node
// `npm run worktrees`: which git worktrees and local branches are left over and safe to remove.
// Doc: docs/conventions/testing.md#leftover-worktrees-and-branches
//
//   npm run worktrees                 the list, with the reason for each one that stays; removes nothing
//   npm run worktrees -- --remove     removes the safe ones, each checked again just before
//
// Safe: everything committed in it is in main, no changed or untracked files, no ignored files but
// the ones a build makes again, no process working in it, unused for a day.
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { basename, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Ignored files that a build, a test run or `npm install` makes again. */
const REMADE = [
  /^node_modules\/?$/,
  /^(out|dist|release|coverage|playwright-report|\.vitest|\.vite)\/$/,
  /(^|\/)\.eslintcache$/,
  /\.tsbuildinfo$/,
]
const DAY_MS = 24 * 3600_000

/** @param {string[]} args */
const git = (dir, ...args) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

const isMerged = (dir, commit, main) => {
  try {
    git(dir, 'merge-base', '--is-ancestor', commit, main)
    return true
  } catch (e) {
    // 1 = no; anything else is an error, which must not read as an answer
    if (e.status === 1) return false
    throw e
  }
}

/** `git worktree list --porcelain -z` → records; the first is the main checkout. */
export function parseWorktrees(out) {
  return out
    .split('\0\0')
    .filter((r) => r.trim() !== '')
    .map((record) => {
      const fields = new Map(
        record
          .split('\0')
          .filter(Boolean)
          .map((l) => {
            const i = l.indexOf(' ')
            return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]
          }),
      )
      return {
        path: fields.get('worktree') ?? '',
        head: fields.get('HEAD') ?? '',
        branch: fields.get('branch')?.replace('refs/heads/', ''),
        locked: fields.has('locked'),
        missing: fields.has('prunable'),
      }
    })
}

/**
 * The folders processes work in, and their command lines; undefined where the system does not
 * tell, which counts as "in use".
 */
function processes() {
  if (existsSync('/proc/self/cwd')) {
    const found = []
    for (const pid of readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
      if (Number(pid) === process.pid) continue
      const read = (f) => {
        try {
          return f()
        } catch {
          return '' // ended meanwhile, or another user's
        }
      }
      found.push({
        pid,
        cwd: read(() => readlinkSync(`/proc/${pid}/cwd`)),
        command: read(() => readFileSync(`/proc/${pid}/cmdline`, 'utf8')).replaceAll('\0', ' '),
      })
    }
    return found
  }
  try {
    const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-F', 'pn'], { encoding: 'utf8' })
    const found = []
    let pid = ''
    for (const l of out.split('\n')) {
      if (l.startsWith('p')) pid = l.slice(1)
      else if (l.startsWith('n')) found.push({ pid, cwd: l.slice(1), command: '' })
    }
    return found
  } catch {
    return undefined
  }
}

/** When git last did something in the worktree: a commit, a checkout, an add. */
function lastUse(dir) {
  const gitDir = git(dir, 'rev-parse', '--absolute-git-dir').trim()
  const times = [dir, join(gitDir, 'index'), join(gitDir, 'HEAD'), join(gitDir, 'logs', 'HEAD')]
    .filter((p) => existsSync(p))
    .map((p) => statSync(p).mtimeMs)
  return Math.max(...times)
}

const some = (list) => list.slice(0, 3).join(', ') + (list.length > 3 ? `, … (${list.length})` : '')

/** Why a worktree stays; empty = safe to remove. */
export function whyKeep(w, { main, here, running = processes(), now = Date.now() }) {
  if (w.missing) return []
  const reasons = []
  const root = realpathSync(w.path)
  const inside = (p) => p === root || p.startsWith(root + sep)
  if (inside(here)) reasons.push('this script runs here')
  if (w.locked) reasons.push('locked')
  if (!isMerged(w.path, w.head, main)) reasons.push(`not in ${main}`)

  const changed = []
  const untracked = []
  const ignored = []
  for (const l of git(w.path, 'status', '--porcelain', '-z', '--no-renames', '--ignored')
    .split('\0')
    .filter(Boolean)) {
    const name = l.slice(3)
    if (l.startsWith('??')) untracked.push(name)
    else if (!l.startsWith('!!')) changed.push(name)
    else if (!REMADE.some((re) => re.test(name))) ignored.push(name)
  }
  if (changed.length > 0) reasons.push(`changed files: ${some(changed)}`)
  if (untracked.length > 0) reasons.push(`untracked files: ${some(untracked)}`)
  if (ignored.length > 0) reasons.push(`ignored files: ${some(ignored)}`)

  const users = running?.filter((p) => inside(p.cwd) || p.command.includes(root + sep))
  if (users === undefined) reasons.push('running processes unknown')
  else if (users.length > 0) reasons.push(`in use by process ${some(users.map((p) => p.pid))}`)
  if (now - lastUse(w.path) < DAY_MS) reasons.push('used in the last 24 hours')
  return reasons
}

/** Every worktree but the main checkout, and every branch but main, with why it stays. */
export function survey(dir, { main = 'main', ...opts } = {}) {
  const here = realpathSync(process.cwd())
  const [checkout, ...others] = parseWorktrees(git(dir, 'worktree', 'list', '--porcelain', '-z'))
  const running = opts.running ?? processes()
  const worktrees = others.map((w) => ({
    ...w,
    keep: whyKeep(w, { main, here, ...opts, running }),
  }))
  const branches = git(dir, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split(' '))
    .filter(([name]) => name !== main)
    .map(([name, commit]) => {
      const keep = []
      if (!isMerged(dir, commit, main)) keep.push(`not in ${main}`)
      const at = worktrees.find((w) => w.branch === name && w.keep.length > 0)
      if (checkout.branch === name) keep.push('checked out in the main checkout')
      else if (at) keep.push(`checked out in ${basename(at.path)}, which stays`)
      return { name, commit, keep }
    })
  return { root: checkout.path, worktrees, branches }
}

export function format({ root, worktrees, branches }) {
  const name = (w) => (w.path.startsWith(root + sep) ? w.path.slice(root.length + 1) : w.path)
  const line = (text, commit, keep) =>
    `  ${text}  ${commit.slice(0, 9)}${keep.length > 0 ? `  ${keep.join('; ')}` : ''}`
  const part = (title, items) => [`${title}: ${items.length}`, ...items]
  const wt = (safe) =>
    worktrees
      .filter((w) => (w.keep.length === 0) === safe)
      .map((w) =>
        line(
          `${name(w)} [${w.branch ?? 'no branch'}]${w.missing ? ' (folder gone)' : ''}`,
          w.head,
          w.keep,
        ),
      )
  const br = (safe) =>
    branches
      .filter((b) => (b.keep.length === 0) === safe)
      .map((b) => line(b.name, b.commit, b.keep))
  return [
    ...part('Worktrees safe to remove', wt(true)),
    ...part('Worktrees that stay', wt(false)),
    ...part('Branches safe to remove', br(true)),
    ...part('Branches that stay', br(false)),
  ].join('\n')
}

/** Removes what is safe; every worktree is looked at again first. */
export function remove(dir, opts = {}, say = console.log) {
  const first = survey(dir, opts)
  const attempt = (what, commit, run) => {
    try {
      run()
      say(`removed ${what} (${commit.slice(0, 9)})`)
    } catch (e) {
      say(`kept ${what}: ${String(e.stderr || e.message).trim()}`)
    }
  }
  for (const { path, keep } of first.worktrees) {
    if (keep.length > 0) continue
    const now = survey(dir, opts).worktrees.find((w) => w.path === path)
    if (!now || now.keep.length > 0) continue
    attempt(`worktree ${path}`, now.head, () => {
      // without --force: git refuses changed and untracked files by itself
      if (now.missing) git(dir, 'worktree', 'prune')
      else git(dir, 'worktree', 'remove', path)
    })
  }
  for (const b of survey(dir, opts).branches)
    if (b.keep.length === 0)
      // deletes the ref only while it still points at the commit that was looked at
      attempt(`branch ${b.name}`, b.commit, () =>
        git(dir, 'update-ref', '-d', `refs/heads/${b.name}`, b.commit),
      )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  if (args.some((a) => a !== '--remove')) {
    console.error('usage: npm run worktrees [-- --remove]')
    process.exitCode = 2
  } else if (args.length > 0) remove(process.cwd())
  else console.log(`${format(survey(process.cwd()))}\nNothing was removed (-- --remove does it).`)
}
