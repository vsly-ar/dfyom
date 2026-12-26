import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { format, remove, survey } from './worktrees.mjs'

let dir
let repo
const git = (at, ...args) => execFileSync('git', ['-C', at, ...args], { encoding: 'utf8' })
const commit = (at, message) =>
  git(
    at,
    ...['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'],
    ...['commit', '-q', '--allow-empty', '--no-verify', '-m', message],
  )
/** A day and a bit later, with no process running, unless the test says otherwise. */
const later = (more = {}) => ({ now: Date.now() + 25 * 3600_000, running: [], ...more })
const add = (name) => {
  const path = join(dir, name)
  git(repo, 'worktree', 'add', '-q', '-b', name, path)
  return path
}
const keeps = (opts) => {
  const s = survey(repo, opts)
  return Object.fromEntries(s.worktrees.map((w) => [w.branch, w.keep]))
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'dfyom-worktrees-')))
  repo = join(dir, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, '.gitignore'), 'node_modules\nout/\ntemp/\n')
  writeFileSync(join(repo, 'a.txt'), 'a')
  git(repo, 'add', '.')
  commit(repo, 'one')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('says why a worktree stays (DP10)', () => {
  commit(add('ahead'), 'work')
  writeFileSync(join(add('changed'), 'a.txt'), 'b')
  writeFileSync(join(add('untracked'), 'notes.md'), '')
  mkdirSync(join(add('ignored'), 'temp'))
  writeFileSync(join(dir, 'ignored', 'temp', 'part.dfyom'), '')
  const busy = add('busy')
  mkdirSync(join(add('built'), 'out'))
  writeFileSync(join(dir, 'built', 'out', 'x.js'), '')
  const running = [{ pid: '7', cwd: join(busy, 'src'), command: '' }]
  expect(keeps(later({ running }))).toEqual({
    ahead: ['not in main'],
    changed: ['changed files: a.txt'],
    untracked: ['untracked files: notes.md'],
    ignored: ['ignored files: temp/'],
    busy: ['in use by process 7'],
    built: [],
  })
  expect(keeps({ running: [] }).built).toEqual(['used in the last 24 hours'])
})

it('removes only the safe ones, and never what a linked node_modules points to', () => {
  const modules = join(dir, 'modules')
  mkdirSync(modules)
  writeFileSync(join(modules, 'x'), 'kept')
  symlinkSync(modules, join(add('done'), 'node_modules'))
  commit(add('ahead'), 'work')
  git(repo, 'branch', 'old')

  const before = survey(repo, later())
  expect(format(before)).toContain('Worktrees safe to remove: 1')
  expect(before.branches.filter((b) => b.keep.length === 0).map((b) => b.name)).toEqual([
    'done',
    'old',
  ])
  expect(existsSync(join(dir, 'done'))).toBe(true)

  remove(repo, later(), () => {})
  expect(existsSync(join(dir, 'done'))).toBe(false)
  expect(readFileSync(join(modules, 'x'), 'utf8')).toBe('kept')
  expect(git(repo, 'branch', '--format=%(refname:short)').trim().split('\n')).toEqual([
    'ahead',
    'main',
  ])
})
