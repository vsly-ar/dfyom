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
//   … --docs-only                               exit 0 if only documents changed (CI), else 1
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AREAS } from './e2e-areas.mjs'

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
  'e2e-golden': {
    // an area no golden path walks (@shell, @agent) selects none: not a failure
    command: ['npm', 'run', '-s', 'e2e', '--', '--pass-with-no-tests', '--grep'],
    what: 'T4 first: the golden paths and exit criteria of the touched areas (touched specs never replace it)',
  },
  e2e: { command: ['npm', 'run', '-s', 'e2e'], what: 'T4 e2e in full' },
  'e2e-areas': {
    command: ['npm', 'run', '-s', 'e2e', '--', '--grep'],
    what: 'T4: the touched areas’ e2e tests, a full T4 before merging',
  },
  'e2e-files': { command: ['npm', 'run', '-s', 'e2e', '--'], what: 'T4: the touched e2e files' },
}
const ORDER = Object.keys(STEPS)

/**
 * The golden paths and exit criteria (their titles): the app's main flows end to end, through
 * every area. Any change asking for T4 runs them first (`e2e-golden`), and the area or full run
 * after leaves them out (`--grep-invert`). A UI change that a narrow spec follows can still break
 * one (hardening DF666: EB2's Chamfer in the v0.4 golden path, only the touched specs were run).
 */
export const GOLDEN = 'golden path|exit criteria'

/** Steps that `t3` (`npm run check`) already contains. */
const IN_CHECK = ['format:check', 'docs-lint', 'lint']

const TIERS = ['t1', 't2', 't3']
const TIERS_E2E = [...TIERS, 'e2e']

/** Scripts the build or packaging runs (`build`, `package`, `install:local`, `wasm:cavalier`): full T4. */
const BUILD_SCRIPTS = [
  'scripts/third-party-notices.mjs',
  'scripts/install-local.mjs',
  'scripts/copy-app-data.mjs',
  'scripts/running-app.mjs',
  'scripts/packaged-app.mjs',
  'scripts/smoke-packaged.mjs',
  'scripts/app-icon.mjs',
  'scripts/build-cavalier-wasm.mjs',
  'scripts/build-version.ts',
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
    label: 'version only',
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
    // `plan` narrows the full T4 to `e2e-areas` when every renderer path maps to e2e areas
    // (`rendererAreas`).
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

const RENDERER = 'src/renderer/src/'

/**
 * Renderer files owned by e2e areas (`e2e/areas.json`), first match wins. Anything else is shared
 * (`ui`, `viewport`, `state`, `messages`, most of `shell`, the entry files) and runs a full T4.
 * Keep in step with docs/conventions/testing.md#area-tags.
 * @type {[RegExp, string[]][]}
 */
export const RENDERER_AREAS = [
  [/^src\/renderer\/src\/modes\/design\/(Import|ModelImport|DxfLayer)/, ['@design', '@import']],
  [/^src\/renderer\/src\/modes\/design\//, ['@design']],
  [/^src\/renderer\/src\/modes\/plan\//, ['@plan']],
  [/^src\/renderer\/src\/modes\/run\//, ['@run']],
  [/^src\/renderer\/src\/library\//, ['@library']],
  [/^src\/renderer\/src\/help\//, ['@shell']],
  [/^src\/renderer\/src\/shell\/(ConnectAgentDialog|AgentIndicator)\b/, ['@agent']],
  [/^src\/renderer\/src\/shell\/(SettingsDialog|ShortcutsDialog)\b/, ['@shell']],
]

/**
 * Files that mount others (the app root, the shell's frame and viewport, the mode switch, the
 * dev-only gallery): being imported by one adds no area, since the mounted file's own area tests
 * reach it. A change to a mount itself is shared.
 */
const MOUNTS = new Set([
  `${RENDERER}main.tsx`,
  `${RENDERER}App.tsx`,
  `${RENDERER}shell/AppShell.tsx`,
  `${RENDERER}shell/ShellViewport.tsx`,
  `${RENDERER}modes/ModePanels.tsx`,
])
const isMount = (p) => MOUNTS.has(p) || p.startsWith(`${RENDERER}gallery/`)

const SOURCE = /\.(tsx?|css)$/
/** Relative static, dynamic and side-effect imports and re-exports; a `?url` query is dropped. */
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"?]+)(?:\?[^'"]*)?['"]/g
/** `import { a, b as c } from './x'`: resolved through a barrel to the files that define them. */
const NAMED_IMPORT = /\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"?]+)['"]/g
/** `export { a, b } from './x'`: a barrel's (`modes/run/index.ts`) re-exports. */
const RE_EXPORT = /\bexport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"?]+)['"]/g
/** Files that never ship: their imports do not count. */
const testOnly = (p) =>
  isTest(p) || /\.(fixture|testing)\.tsx?$/.test(p) || p.startsWith(`${RENDERER}test/`)

/** `a, type b, c as d` → `['a', 'b', 'c']` (the exported names). */
const names = (list) =>
  list
    .split(',')
    .map(
      (n) =>
        n
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0],
    )
    .filter(Boolean)

/**
 * Who imports each file, from the sources' relative imports. A named import from a barrel counts
 * as an import of the files that define those names (every window mounts `MachineToolbar` from
 * `modes/run`, which must not make all of Run's files reach every window).
 * @param {Map<string, string>} sources repo-relative path → text, shipping files only
 * @param {Iterable<string>} [known] every resolvable path (default: the sources' paths)
 * @returns {Map<string, string[]>} file → the files that import it
 */
export function importGraph(sources, known = sources.keys()) {
  const exists = new Set(known)
  const resolve = (from, spec) => {
    const base = posix.join(posix.dirname(from), spec)
    return ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
      .map((e) => base + e)
      .find((c) => exists.has(c))
  }
  /** @type {Map<string, Map<string, string>>} barrel → exported name → defining file */
  const reExports = new Map()
  for (const [f, text] of sources) {
    for (const m of text.matchAll(RE_EXPORT)) {
      const target = resolve(f, m[2])
      if (!target) continue
      const map = reExports.get(f) ?? new Map()
      for (const n of names(m[1])) map.set(n, target)
      reExports.set(f, map)
    }
  }
  /** @type {Map<string, string[]>} */
  const importers = new Map()
  const add = (target, f) => {
    const list = importers.get(target) ?? []
    if (!list.includes(f)) importers.set(target, [...list, f])
  }
  for (const [f, text] of sources) {
    /** Statement starts already resolved through a barrel. */
    const viaBarrel = new Set()
    for (const m of text.matchAll(NAMED_IMPORT)) {
      const target = resolve(f, m[2])
      const map = target && reExports.get(target)
      const defs = map && names(m[1]).map((n) => map.get(n))
      if (!defs || defs.some((d) => !d)) continue
      for (const d of defs) add(/** @type {string} */ (d), f)
      viaBarrel.add(m.index + m[0].length)
    }
    for (const m of text.matchAll(IMPORT)) {
      if (viaBarrel.has(m.index + m[0].length)) continue
      const target = resolve(f, m[1])
      if (target) add(target, f)
    }
  }
  return importers
}

/**
 * Who imports each renderer file, from the sources on disk (shipping files only).
 * @param {string} [root] the repo root
 * @returns {Map<string, string[]>} repo-relative file → the files that import it
 */
export function rendererImporters(root = fileURLToPath(new URL('..', import.meta.url))) {
  const files = readdirSync(posix.join(root, RENDERER), { recursive: true, encoding: 'utf8' })
    .map((f) => RENDERER + f.replace(/\\/g, '/'))
    .filter((f) => SOURCE.test(f))
  const sources = new Map(
    files.filter((f) => !testOnly(f)).map((f) => [f, readFileSync(posix.join(root, f), 'utf8')]),
  )
  return importGraph(sources, files)
}

/**
 * The e2e areas a renderer change reaches: the changed files' own areas and those of every file
 * importing them, transitively, up to a mount. Null when any of them is shared (not in
 * `RENDERER_AREAS`), or when the areas are all of them: then the change needs a full T4.
 * @param {string[]} paths renderer paths
 * @param {Map<string, string[]>} importers from `rendererImporters`
 * @returns {string[] | null} area tags in `AREAS` order
 */
export function rendererAreas(paths, importers) {
  const tags = new Set()
  const seen = new Set()
  const todo = [...paths]
  while (todo.length > 0) {
    const f = /** @type {string} */ (todo.pop())
    if (seen.has(f)) continue
    seen.add(f)
    if (isMount(f) && !paths.includes(f)) continue
    const own = RENDERER_AREAS.find(([re]) => re.test(f))?.[1]
    if (!own) return null
    for (const t of own) tags.add(t)
    todo.push(...(importers.get(f) ?? []))
  }
  const areas = AREAS.filter((a) => tags.has(a))
  return areas.length === 0 || areas.length === AREAS.length ? null : areas
}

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
 * @param {{ versionOnly?: Iterable<string>, deleted?: Iterable<string>, importers?: Map<string, string[]> }} [opts]
 *   `deleted`: removed paths (a removed e2e spec has nothing left to run); `importers`: the
 *   renderer import graph (default: `rendererImporters()` from disk, read only for renderer paths)
 * @returns {{ categories: { id: string, label: string, files: string[] }[], steps: { id: string, command: string[], reason: string }[] }}
 */
export function plan(paths, opts = {}) {
  const deleted = new Set(opts.deleted ?? [])
  const groups = classify(paths, opts)
  /** @type {Map<string, string[]>} step id → labels of the categories that asked for it */
  const asked = new Map()
  /** @type {string[] | null} */
  let areas = null
  for (const [id, files] of groups) {
    const cat = CATEGORIES.find((c) => c.id === id)
    let steps = cat.steps
    if (id === 'renderer') {
      // A deleted file's importers changed too (they are in the diff), so it adds no areas itself.
      const kept = files.filter((p) => !deleted.has(p))
      areas = rendererAreas(kept, opts.importers ?? rendererImporters())
      if (areas) steps = steps.map((s) => (s === 'e2e' ? 'e2e-areas' : s))
    }
    for (const s of steps) {
      asked.set(s, [...(asked.get(s) ?? []), `${cat.label} (${count(files.length)})`])
    }
  }
  const covered = asked.has('t3') ? IN_CHECK.filter((s) => asked.has(s)) : []
  for (const s of covered) asked.delete(s)
  const specs = (groups.get('e2e-spec') ?? []).filter((p) => !deleted.has(p))
  if (asked.has('e2e') || specs.length === 0) asked.delete('e2e-files')
  if (asked.has('e2e')) asked.delete('e2e-areas')
  const t4 = asked.get('e2e') ?? asked.get('e2e-areas')
  if (t4) asked.set('e2e-golden', t4)
  const steps = ORDER.filter((s) => asked.has(s)).map((id) => {
    const step = STEPS[id]
    const command =
      id === 'e2e-files'
        ? [...step.command, ...specs]
        : id === 'e2e-golden'
          ? [...step.command, areas ? `(${GOLDEN}).*(${areas.join('|')})` : GOLDEN]
          : id === 'e2e-areas'
            ? [...step.command, areas.join('|'), '--grep-invert', GOLDEN]
            : id === 'e2e'
              ? [...step.command, '--', '--grep-invert', GOLDEN]
              : step.command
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
 * Whether a package.json or package-lock.json changed only in its own version (a
 * release, docs/conventions/versioning.md), so it does not ask for every tier.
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

/**
 * Whether the paths are documents alone, which no build or test reads but the docs lint: Markdown
 * and pictures under docs/ and design/, Markdown at the top. Narrower than the `docs` category:
 * the help articles under src/ ship in the app, and tests read some other files of docs/.
 * @param {string[]} paths
 */
export function docsOnly(paths) {
  return (
    paths.length > 0 &&
    paths.every((p) => /^(docs|design)\/.*\.(md|png)$/.test(p) || /^[^/]+\.md$/.test(p))
  )
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  const opts = {
    staged: false,
    since: /** @type {string | null} */ (null),
    run: false,
    json: false,
    has: /** @type {string | null} */ (null),
    docsOnly: false,
    help: false,
    paths: /** @type {string[]} */ ([]),
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--staged') opts.staged = true
    else if (a === '--run') opts.run = true
    else if (a === '--json') opts.json = true
    else if (a === '--docs-only') opts.docsOnly = true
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

/** A command as a line to paste into a shell (`--grep '@design|@import'` quoted). */
export const commandLine = (command) =>
  command.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ')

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
    lines.push(`  ${i + 1}. ${commandLine(s.command)}`)
    lines.push(`     ${s.reason}`)
  })
  if (!p.steps.some((s) => s.id === 't3')) {
    lines.push('Before main moves the branch is green in CI, or `npm run check` passes.')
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
    console.log(`\ntest-plan: ${i + 1}/${steps.length} ${commandLine(s.command)}`)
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
  if (opts.docsOnly) {
    const only = docsOnly(c.paths)
    console.log(only ? 'documents only' : 'more than documents')
    process.exitCode = only ? 0 : 1
    return
  }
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
