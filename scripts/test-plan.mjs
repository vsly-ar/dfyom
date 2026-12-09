// `npm run test:plan`: which tiers and e2e tests a change needs, from its changed paths.
// Docs: docs/conventions/testing.md#when-each-tier-runs; plan: docs/plans/proposal-test-tiers.md
// (Conditional skips B, TT5). The pre-commit hook asks it whether T1 runs (`--staged --has t1`).
//
//   node scripts/test-plan.mjs                  working tree + untracked vs the merge-base with main
//   node scripts/test-plan.mjs --staged         the staged files (what the pre-commit hook uses)
//   node scripts/test-plan.mjs --since <ref>    working tree + untracked vs <ref>
//   node scripts/test-plan.mjs <path>…          the given paths
//   … --run                                     run the steps in order, stop at the first failure
//   … --json                                    the plan as JSON, for tools
//   … --has <step>                              exit 0 if the plan has the step, else print why not
//                                               and exit 1 (2 on an error)
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/**
 * The steps, in run order: cheap and fast-failing first. `t1` → `t2` → `t3` escalate (each later
 * one includes the earlier ones' tests) so a broken change fails in seconds, not minutes.
 */
export const STEPS = {
  'format:check': { command: ['npm', 'run', '-s', 'format:check'], what: 'Prettier' },
  'docs-lint': {
    command: ['npx', 'vitest', 'run', '--project', 'core', 'scripts/docs-lint.test.mjs'],
    what: 'the docs lint test',
  },
  lint: { command: ['npm', 'run', '-s', 'lint'], what: 'ESLint' },
  t1: { command: ['npm', 'run', '-s', 'test:t1'], what: 'T1 core' },
  t2: { command: ['npm', 'run', '-s', 'test:t2'], what: 'T2 app' },
  t3: {
    command: ['npm', 'run', '-s', 'check'],
    what: 'T3: typecheck, lint, format and every test',
  },
  e2e: { command: ['npm', 'run', '-s', 'e2e'], what: 'T4 e2e in full' },
  'e2e-files': { command: ['npm', 'run', '-s', 'e2e', '--'], what: 'T4: the touched e2e files' },
}
const ORDER = Object.keys(STEPS)

/** Steps that `t3` (`npm run check`) already contains. */
const IN_CHECK = ['format:check', 'docs-lint', 'lint']

const TIERS = ['t1', 't2', 't3']
const TIERS_E2E = [...TIERS, 'e2e']

/** Scripts the build or packaging runs (`package`, `install:local`, `wasm:cavalier`): full T4. */
const BUILD_SCRIPTS = [
  'scripts/third-party-notices.mjs',
  'scripts/install-local.mjs',
  'scripts/app-icon.mjs',
  'scripts/build-cavalier-wasm.mjs',
]

/** Repo-wide inputs: every tier and e2e. */
const EVERYTHING = [
  /^package(-lock)?\.json$/,
  /^\.nvmrc$/,
  /^tsconfig[^/]*\.json$/,
  /^vitest(\.perf)?\.config\.mts$/,
  /^electron\.vite\.config\.ts$/,
  /^electron-builder\.config\.mjs$/,
  /^\.github\//,
  /^\.gitattributes$/,
]

const isTest = (p) => /\.test\.[cm]?[jt]sx?$/.test(p)

/**
 * The categories, first match wins. `steps` may depend on the paths (`e2e-files`). A test file
 * under `src/` runs its area's unit tiers without e2e: tests do not ship in the app. Keep in step
 * with the table in docs/conventions/testing.md#when-each-tier-runs.
 * @type {{ id: string, label: string, match: (p: string) => boolean, steps: string[] }[]}
 */
export const CATEGORIES = [
  {
    id: 'version',
    label: 'version bump only',
    match: () => false, // assigned by `classify` from `versionOnly`
    steps: [],
  },
  {
    id: 'docs',
    label: 'docs',
    match: (p) =>
      p.startsWith('docs/') || p.startsWith('design/') || p.endsWith('.md') || p === 'LICENSE',
    steps: ['format:check', 'docs-lint'],
  },
  {
    id: 'unit-tests',
    label: 'unit tests under src',
    match: (p) => p.startsWith('src/') && isTest(p),
    steps: TIERS,
  },
  {
    id: 'core',
    label: 'src/core, src/shared',
    match: (p) => p.startsWith('src/core/') || p.startsWith('src/shared/'),
    steps: TIERS_E2E,
  },
  {
    // The vendored WASM (cavalier-contours) is the app's 2D geometry: it reaches the app like core.
    id: 'vendor',
    label: 'vendor',
    match: (p) => p.startsWith('vendor/'),
    steps: TIERS_E2E,
  },
  {
    id: 'main',
    label: 'src/main, src/preload, workers',
    match: (p) => p.startsWith('src/main/') || p.startsWith('src/preload/'),
    steps: TIERS_E2E,
  },
  {
    // TT6 adds e2e area tags: then `rendererE2e` picks `--grep @area` per touched area.
    id: 'renderer',
    label: 'src/renderer',
    match: (p) => p.startsWith('src/renderer/'),
    steps: TIERS_E2E,
  },
  {
    id: 'e2e-spec',
    label: 'e2e specs',
    match: (p) => /^e2e\/[^/]+\.e2e\.ts$/.test(p),
    steps: ['e2e-files'],
  },
  {
    id: 'e2e-infra',
    label: 'e2e fixtures and config',
    match: (p) => p.startsWith('e2e/') || p === 'playwright.config.ts',
    steps: ['e2e'],
  },
  {
    id: 'everything',
    label: 'repo config (package, lockfile, tsconfig, Vitest, build, CI)',
    match: (p) => EVERYTHING.some((re) => re.test(p)),
    steps: TIERS_E2E,
  },
  {
    id: 'build',
    label: 'build and packaging',
    match: (p) => p.startsWith('build/') || BUILD_SCRIPTS.includes(p),
    steps: ['t1', 'e2e'],
  },
  {
    id: 'scripts',
    label: 'scripts and hooks',
    match: (p) => p.startsWith('scripts/') || p.startsWith('.githooks/'),
    steps: ['t1'],
  },
  {
    // Only ESLint checks the spikes' types (typed linting of every project).
    id: 'spikes',
    label: 'spikes',
    match: (p) => p.startsWith('spikes/'),
    steps: ['t1', 'lint'],
  },
  {
    id: 'lint-config',
    label: 'ESLint config',
    match: (p) => p === 'eslint.config.mjs',
    steps: ['lint'],
  },
  {
    // Prettier also reads .gitignore.
    id: 'format-config',
    label: 'formatting and ignore files',
    match: (p) =>
      ['.prettierrc.json', '.prettierignore', '.editorconfig', '.gitignore', '.ignore'].includes(p),
    steps: ['format:check'],
  },
  {
    id: 'unknown',
    label: 'other paths (unsure, so everything)',
    match: () => true,
    steps: TIERS_E2E,
  },
]

/**
 * Paths never planned for: a symlinked `node_modules` in an agent worktree (untracked; the
 * `node_modules/` ignore rule matched folders only before TT5).
 */
const IGNORED = [/^node_modules$/]

/**
 * Group the paths by category.
 * @param {string[]} paths repo-relative, forward slashes
 * @param {{ versionOnly?: Iterable<string> }} [opts] paths whose only change is the version field
 * @returns {Map<string, string[]>} category id → its paths, in `CATEGORIES` order
 */
export function classify(paths, opts = {}) {
  const versionOnly = new Set(opts.versionOnly ?? [])
  /** @type {Map<string, string[]>} */
  const groups = new Map()
  for (const p of [...new Set(paths)].sort()) {
    if (IGNORED.some((re) => re.test(p))) continue
    const id = versionOnly.has(p) ? 'version' : CATEGORIES.find((c) => c.match(p)).id
    groups.set(id, [...(groups.get(id) ?? []), p])
  }
  return new Map(
    CATEGORIES.filter((c) => groups.has(c.id)).map((c) => [c.id, groups.get(c.id) ?? []]),
  )
}

const count = (n) => `${n} file${n === 1 ? '' : 's'}`

/**
 * The plan for a set of changed paths: the steps in run order, each with its command and a
 * one-line reason (the categories that asked for it).
 * @param {string[]} paths repo-relative changed paths
 * @param {{ versionOnly?: Iterable<string>, deleted?: Iterable<string> }} [opts]
 *   `deleted`: removed paths (a removed e2e spec has nothing left to run)
 * @returns {{ categories: { id: string, label: string, files: string[] }[], steps: { id: string, command: string[], reason: string }[] }}
 */
export function plan(paths, opts = {}) {
  const deleted = new Set(opts.deleted ?? [])
  const groups = classify(paths, opts)
  /** @type {Map<string, string[]>} step id → labels of the categories that asked for it */
  const asked = new Map()
  for (const [id, files] of groups) {
    const cat = CATEGORIES.find((c) => c.id === id)
    for (const s of cat.steps) {
      asked.set(s, [...(asked.get(s) ?? []), `${cat.label} (${count(files.length)})`])
    }
  }
  const covered = asked.has('t3') ? IN_CHECK.filter((s) => asked.has(s)) : []
  for (const s of covered) asked.delete(s)
  const specs = (groups.get('e2e-spec') ?? []).filter((p) => !deleted.has(p))
  if (asked.has('e2e') || specs.length === 0) asked.delete('e2e-files')
  const steps = ORDER.filter((s) => asked.has(s)).map((id) => {
    const step = STEPS[id]
    const command = id === 'e2e-files' ? [...step.command, ...specs] : step.command
    const also = id === 't3' && covered.length > 0 ? `; covers ${covered.join(', ')}` : ''
    const reason = `${step.what}: ${(asked.get(id) ?? []).join('; ')}${also}`
    return { id, command, reason }
  })
  const categories = [...groups].map(([id, files]) => ({
    id,
    label: CATEGORIES.find((c) => c.id === id)?.label ?? id,
    files,
  }))
  return { categories, steps }
}

/**
 * Whether a package.json or package-lock.json changed only in its own version (the automatic
 * patch bump, docs/conventions/versioning.md), so it does not ask for every tier.
 * @param {string} path
 * @param {string | null} before text at the base, null if new
 * @param {string | null} after text now, null if deleted
 */
export function versionOnlyChange(path, before, after) {
  if (!/^package(-lock)?\.json$/.test(path) || before == null || after == null) return false
  const strip = (text) => {
    try {
      const j = JSON.parse(text)
      delete j.version
      if (j.packages?.['']) delete j.packages[''].version
      return JSON.stringify(j)
    } catch {
      return null
    }
  }
  const a = strip(before)
  return a !== null && a === strip(after)
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  const opts = {
    staged: false,
    since: /** @type {string | null} */ (null),
    run: false,
    json: false,
    has: /** @type {string | null} */ (null),
    help: false,
    paths: /** @type {string[]} */ ([]),
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--staged') opts.staged = true
    else if (a === '--run') opts.run = true
    else if (a === '--json') opts.json = true
    else if (a === '--help' || a === '-h') opts.help = true
    else if (a === '--since' || a === '--has') {
      const v = argv[++i]
      if (!v || v.startsWith('--')) throw new Error(`test-plan: ${a} needs a value`)
      if (a === '--since') opts.since = v
      else opts.has = v
    } else if (a.startsWith('--')) throw new Error(`test-plan: unknown option ${a} (see --help)`)
    else opts.paths.push(a.replace(/\\/g, '/').replace(/^\.\//, ''))
  }
  const sources = [opts.staged, opts.since !== null, opts.paths.length > 0].filter(Boolean)
  if (sources.length > 1) throw new Error('test-plan: use one of --staged, --since or paths')
  if (opts.has && !STEPS[opts.has]) {
    throw new Error(`test-plan: unknown step ${opts.has} (${ORDER.join(', ')})`)
  }
  return opts
}

/**
 * The plan as text: what changed, then the numbered steps.
 * @param {ReturnType<typeof plan>} p
 * @param {string} source what the paths were compared with
 */
export function format(p, source) {
  const files = p.categories.reduce((n, c) => n + c.files.length, 0)
  const lines = [`test-plan: ${count(files)} changed (${source})`]
  for (const c of p.categories) {
    const shown = c.files.slice(0, 4).join(', ') + (c.files.length > 4 ? ', …' : '')
    lines.push(`  ${c.label}: ${shown}`)
  }
  if (p.steps.length === 0) {
    lines.push('Nothing to run.')
    return lines.join('\n')
  }
  lines.push('Steps:')
  p.steps.forEach((s, i) => {
    lines.push(`  ${i + 1}. ${s.command.join(' ')}`)
    lines.push(`     ${s.reason}`)
  })
  if (!p.steps.some((s) => s.id === 't3')) {
    lines.push('Merging or pushing to main still needs `npm run check`.')
  }
  return lines.join('\n')
}

/**
 * The one-line answer to `--has <step>` when the plan lacks it (the hook prints it).
 * @param {ReturnType<typeof plan>} p
 * @param {string} step
 */
export function whyNot(p, step) {
  if (p.categories.length === 0) return `skip ${step}: no changes`
  const what = p.categories.map((c) => `${c.label} (${count(c.files.length)})`).join('; ')
  return `skip ${step}: only ${what}`
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

/** `git … --name-status -z` → paths and the deleted ones. */
function nameStatus(out) {
  const parts = out.split('\0').filter(Boolean)
  const paths = []
  const deleted = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    paths.push(parts[i + 1])
    if (parts[i].startsWith('D')) deleted.push(parts[i + 1])
  }
  return { paths, deleted }
}

const showOrNull = (spec) => {
  try {
    return git('show', spec)
  } catch {
    return null
  }
}

/** The changed paths from git, per the options. */
function changes(opts) {
  if (opts.paths.length > 0) {
    return { source: 'given paths', paths: opts.paths, deleted: [], versionOnly: [] }
  }
  let base
  let source
  if (opts.staged) {
    base = 'HEAD'
    source = 'staged'
  } else if (opts.since) {
    base = opts.since
    source = `working tree vs ${opts.since}`
  } else {
    for (const ref of ['main', 'origin/main']) {
      try {
        base = git('merge-base', 'HEAD', ref).trim()
        source = `working tree vs the merge-base with ${ref}, ${base.slice(0, 8)}`
        break
      } catch {
        // try the next
      }
    }
    if (!base) throw new Error('test-plan: no main or origin/main to compare with; use --since')
  }
  const diff = opts.staged
    ? git('diff', '--cached', '--name-status', '--no-renames', '-z')
    : git('diff', '--name-status', '--no-renames', '-z', base)
  const { paths, deleted } = nameStatus(diff)
  if (!opts.staged) {
    paths.push(
      ...git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean),
    )
  }
  const versionOnly = paths.filter((p) => {
    if (!/^package(-lock)?\.json$/.test(p)) return false
    const before = showOrNull(`${base}:${p}`)
    const after = opts.staged ? showOrNull(`:${p}`) : existsSync(p) ? readFileSync(p, 'utf8') : null
    return versionOnlyChange(p, before, after)
  })
  return { source, paths, deleted, versionOnly }
}

/** Run the steps one after the other, output streamed; stop at the first failure. */
async function runSteps(steps) {
  for (const [i, s] of steps.entries()) {
    console.log(`\ntest-plan: ${i + 1}/${steps.length} ${s.command.join(' ')}`)
    const start = Date.now()
    const code = await new Promise((done) => {
      const [cmd, ...args] = s.command
      const child = spawn(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' })
      child.on('error', () => done(1))
      child.on('close', (c) => done(c ?? 1))
    })
    const secs = ((Date.now() - start) / 1000).toFixed(1)
    if (code !== 0) {
      console.log(`test-plan: FAILED at ${s.id} after ${secs} s (exit ${code})`)
      return 1
    }
    console.log(`test-plan: ${s.id} ok in ${secs} s`)
  }
  console.log(`\ntest-plan: all ${steps.length} steps passed`)
  return 0
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\nimport')[0])
    return
  }
  process.chdir(git('rev-parse', '--show-toplevel').trim())
  const c = changes(opts)
  const p = plan(c.paths, { deleted: c.deleted, versionOnly: c.versionOnly })
  if (opts.has) {
    if (p.steps.some((s) => s.id === opts.has)) return
    console.log(whyNot(p, opts.has))
    process.exitCode = 1
    return
  }
  if (opts.json) console.log(JSON.stringify({ source: c.source, ...p }, null, 2))
  else console.log(format(p, c.source))
  if (opts.run && p.steps.length > 0) process.exitCode = await runSteps(p.steps)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exitCode = 2
  })
}
