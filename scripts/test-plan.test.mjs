// The change → tiers map of scripts/test-plan.mjs (docs/conventions/testing.md#when-each-tier-runs).
import { describe, expect, it } from 'vitest'
import { AREAS } from './e2e-areas.mjs'
import {
  classify,
  docsOnly,
  commandLine,
  format,
  importGraph,
  parseArgs,
  plan,
  rendererAreas,
  rendererImporters,
  versionOnlyChange,
  whyNot,
} from './test-plan.mjs'

/** The step ids of the plan for `paths`. */
const ids = (paths, opts) => plan(paths, opts).steps.map((s) => s.id)
const FULL = ['t1', 't2', 't3', 'e2e-golden', 'e2e']
const NOT_GOLDEN = ['--grep-invert', 'golden path|exit criteria']
const R = 'src/renderer/src/'
/** A small renderer import graph: file → the files importing it. */
const GRAPH = new Map([
  [`${R}modes/design/model.ts`, [`${R}modes/design/Design.tsx`, `${R}modes/plan/model.ts`]],
  [`${R}modes/design/Design.tsx`, [`${R}modes/ModePanels.tsx`]],
  [`${R}modes/run/JogPad.tsx`, [`${R}modes/run/RunDialogs.tsx`]],
  [`${R}ui/Button/Button.tsx`, [`${R}modes/design/Design.tsx`]],
])

describe('test-plan map (one case per row of the table)', () => {
  it('docs only: format:check and the docs lint test', () => {
    expect(ids(['docs/conventions/testing.md', 'README.md', 'CLAUDE.md'])).toEqual([
      'format:check',
      'docs-lint',
    ])
    expect(ids(['design/reviews/x.png', 'src/core/plan/notes.md', 'LICENSE'])).toEqual([
      'format:check',
      'docs-lint',
    ])
  })

  it('src/core and src/shared: T1 → T3 and a full T4', () => {
    expect(ids(['src/core/plan/a.ts'])).toEqual(FULL)
    expect(ids(['src/shared/result.ts'])).toEqual(FULL)
  })

  it('src/main, src/preload, workers and the build: T1 → T3 and T4', () => {
    expect(ids(['src/main/index.ts'])).toEqual(FULL)
    expect(ids(['src/preload/index.ts'])).toEqual(FULL)
    expect(ids(['src/main/workers/plan.worker.ts'])).toEqual(FULL)
    expect(ids(['electron.vite.config.ts'])).toEqual(FULL)
    expect(ids(['electron-builder.config.mjs'])).toEqual(FULL)
  })

  it('src/renderer: T1 → T3 and T4 for the touched areas; shared files a full T4', () => {
    const p = plan([`${R}modes/design/FaceInspector.tsx`], { importers: GRAPH })
    expect(p.steps.map((s) => s.id)).toEqual(['t1', 't2', 't3', 'e2e-golden', 'e2e-areas'])
    // DF666: the areas' golden paths and exit criteria first, then the rest of the areas
    expect(p.steps[3].command).toEqual([
      ...['npm', 'run', '-s', 'e2e', '--', '--pass-with-no-tests', '--grep'],
      '(golden path|exit criteria).*(@design)',
    ])
    expect(p.steps[4].command).toEqual([
      ...['npm', 'run', '-s', 'e2e', '--', '--grep', '@design'],
      ...NOT_GOLDEN,
    ])
    // two areas (a Design file Plan imports, and a Run file): one alternation, in AREAS order
    expect(
      plan([`${R}modes/run/JogPad.tsx`, `${R}modes/design/model.ts`], { importers: GRAPH }).steps[4]
        .command,
    ).toEqual(['npm', 'run', '-s', 'e2e', '--', '--grep', '@design|@plan|@run', ...NOT_GOLDEN])
    expect(ids([`${R}ui/Button/Button.tsx`], { importers: GRAPH })).toEqual(FULL)
    expect(ids([`${R}modes/plan/x.ts`, `${R}state/ui-store.ts`], { importers: GRAPH })).toEqual(
      FULL,
    )
  })

  it('e2e specs only: just the touched files; a removed one has nothing to run', () => {
    const p = plan(['e2e/plan.e2e.ts', 'e2e/run.e2e.ts', 'e2e/gone.e2e.ts'], {
      deleted: ['e2e/gone.e2e.ts'],
    })
    expect(p.steps.map((s) => s.command.join(' '))).toEqual([
      'npm run -s e2e -- e2e/plan.e2e.ts e2e/run.e2e.ts',
    ])
    expect(ids(['e2e/gone.e2e.ts'], { deleted: ['e2e/gone.e2e.ts'] })).toEqual([])
  })

  it('e2e fixtures, reporter and the Playwright config: a full T4', () => {
    expect(ids(['e2e/app.fixture.ts'])).toEqual(['e2e-golden', 'e2e'])
    expect(ids(['e2e/fixtures/a.dfyom'])).toEqual(['e2e-golden', 'e2e'])
    expect(ids(['playwright.config.ts'])).toEqual(['e2e-golden', 'e2e'])
    // a full T4: every golden path first, then the rest
    expect(plan(['playwright.config.ts']).steps.map((s) => s.command)).toEqual([
      [
        'npm',
        'run',
        '-s',
        'e2e',
        '--',
        '--pass-with-no-tests',
        '--grep',
        'golden path|exit criteria',
      ],
      ['npm', 'run', '-s', 'e2e', '--', ...NOT_GOLDEN],
    ])
  })

  it('scripts and hooks: T1; build and packaging scripts add a full T4', () => {
    expect(ids(['scripts/check.mjs', 'scripts/check.test.mjs'])).toEqual(['t1'])
    expect(ids(['.githooks/pre-commit'])).toEqual(['t1'])
    expect(ids(['scripts/third-party-notices.mjs'])).toEqual(['t1', 'e2e-golden', 'e2e'])
    expect(ids(['build/icon.png'])).toEqual(['t1', 'e2e-golden', 'e2e'])
  })

  it('vendor: like core (the WASM is the app’s 2D geometry)', () => {
    expect(ids(['vendor/cavalier-contours/cavalier_contours.wasm'])).toEqual(FULL)
  })
})

describe('test-plan map (the rest of the repo)', () => {
  it('repo-wide config runs everything', () => {
    for (const p of [
      'package.json',
      'package-lock.json',
      '.nvmrc',
      'tsconfig.web.json',
      'vitest.config.mts',
      '.github/workflows/ci.yml',
      '.gitattributes',
    ]) {
      expect(ids([p]), p).toEqual(FULL)
    }
  })

  it('a test file under src runs its tiers without e2e', () => {
    expect(ids(['src/core/plan/a.test.ts'])).toEqual(['t1', 't2', 't3'])
    expect(ids(['src/renderer/src/App.test.tsx'])).toEqual(['t1', 't2', 't3'])
  })

  it('spikes: T1 and lint; the ESLint config: lint; Prettier and ignore files: format', () => {
    expect(ids(['spikes/biarc/fit.ts'])).toEqual(['lint', 't1'])
    expect(ids(['eslint.config.mjs'])).toEqual(['lint'])
    expect(ids(['.prettierrc.json', '.gitignore'])).toEqual(['format:check'])
  })

  it('an unknown path runs everything; a symlinked node_modules is ignored', () => {
    expect(ids(['resources/icon.png'])).toEqual(FULL)
    expect(ids(['node_modules'])).toEqual([])
    expect(ids([])).toEqual([])
  })

  it('a version-only package.json change runs nothing', () => {
    expect(ids(['package.json', 'package-lock.json'], { versionOnly: ['package.json'] })).toEqual(
      FULL,
    )
    expect(
      ids(['package.json', 'package-lock.json'], {
        versionOnly: ['package.json', 'package-lock.json'],
      }),
    ).toEqual([])
  })
})

describe('test-plan mixed diffs', () => {
  it('docs + scripts: format, docs lint and T1, in that order', () => {
    expect(ids(['scripts/test-plan.mjs', 'docs/x.md'])).toEqual(['format:check', 'docs-lint', 't1'])
  })

  it('docs + core: T3 covers the format and docs lint steps', () => {
    const p = plan(['docs/x.md', 'src/core/a.ts'])
    expect(p.steps.map((s) => s.id)).toEqual(FULL)
    expect(p.steps[2].reason).toMatch(/covers format:check, docs-lint/)
  })

  it('a full T4 replaces the touched e2e files', () => {
    expect(ids(['e2e/plan.e2e.ts', 'src/renderer/src/App.tsx'])).toEqual(FULL)
  })

  it('e2e spec + spikes: lint, T1 and the spec', () => {
    expect(ids(['e2e/plan.e2e.ts', 'spikes/2d/a.ts'])).toEqual(['lint', 't1', 'e2e-files'])
  })

  it('reasons name the categories that asked for a step', () => {
    const p = plan(['scripts/a.mjs', 'src/main/b.ts', 'src/main/c.ts'])
    expect(p.steps[0]).toEqual({
      id: 't1',
      command: ['npm', 'run', '-s', 'test:t1'],
      reason: 'T1 core: src/main, src/preload, workers (2 files); scripts and hooks (1 file)',
    })
  })
})

describe('test-plan helpers', () => {
  it('classifies in category order, each path once', () => {
    const groups = classify(['src/core/a.ts', 'docs/b.md', 'src/core/a.ts', 'docs/a.md'])
    expect([...groups]).toEqual([
      ['docs', ['docs/a.md', 'docs/b.md']],
      ['core', ['src/core/a.ts']],
    ])
  })

  it('tells a version-only package change', () => {
    const pkg = (v, dep = '1') => JSON.stringify({ name: 'dfyom', version: v, deps: { a: dep } })
    expect(versionOnlyChange('package.json', pkg('0.5.1'), pkg('0.5.2'))).toBe(true)
    expect(versionOnlyChange('package.json', pkg('0.5.1'), pkg('0.5.2', '2'))).toBe(false)
    expect(versionOnlyChange('package.json', null, pkg('0.5.2'))).toBe(false)
    const lock = (v) => JSON.stringify({ version: v, packages: { '': { version: v }, a: {} } })
    expect(versionOnlyChange('package-lock.json', lock('0.5.1'), lock('0.5.2'))).toBe(true)
    expect(versionOnlyChange('src/x.json', '{}', '{}')).toBe(false)
  })

  it('tells a change of documents only, for CI (DP12)', () => {
    expect(docsOnly(['docs/plans/alpha.md', 'docs/images/run.png', 'CLAUDE.md'])).toBe(true)
    // shipped in the app, or read by tests
    for (const p of [
      'src/core/help/articles/terms/web.md',
      'docs/conventions/ui-design-system.html',
      'docs/guides/assets/enclosure-sections.svg',
      'package.json',
    ])
      expect(docsOnly(['docs/plans/alpha.md', p]), p).toBe(false)
    expect(docsOnly([])).toBe(false)
  })

  it('parses the options', () => {
    expect(parseArgs(['--staged', '--has', 't1'])).toMatchObject({ staged: true, has: 't1' })
    expect(parseArgs(['--since', 'HEAD~2', '--run'])).toMatchObject({ since: 'HEAD~2', run: true })
    expect(parseArgs(['./docs/a.md', '--json'])).toMatchObject({ paths: ['docs/a.md'], json: true })
    expect(() => parseArgs(['--staged', 'docs/a.md'])).toThrow(/one of/)
    expect(() => parseArgs(['--has', 't9'])).toThrow(/unknown step t9/)
    expect(() => parseArgs(['--since'])).toThrow(/needs a value/)
    expect(() => parseArgs(['--fast'])).toThrow(/unknown option --fast/)
  })

  it('says in one line why a step is not needed', () => {
    expect(whyNot(plan(['docs/a.md', 'docs/b.md']), 't1')).toBe('skip t1: only docs (2 files)')
    expect(whyNot(plan([]), 't1')).toBe('skip t1: no changes')
  })
})

/** A file of each area, for a graph that reaches them all. */
const AREA_FILE = {
  '@design': 'modes/design/a.ts',
  '@plan': 'modes/plan/a.ts',
  '@run': 'modes/run/a.ts',
  '@library': 'library/a.ts',
  '@import': 'modes/design/ImportHost.tsx',
  '@agent': 'shell/AgentIndicator.tsx',
  '@shell': 'help/a.ts',
}

describe('test-plan e2e areas of a renderer change', () => {
  it('a file’s own area, plus the areas of the files importing it, up to a mount', () => {
    expect(rendererAreas([`${R}modes/design/Design.tsx`], GRAPH)).toEqual(['@design'])
    expect(rendererAreas([`${R}modes/design/model.ts`], GRAPH)).toEqual(['@design', '@plan'])
    expect(rendererAreas([`${R}modes/design/ImportHost.tsx`], GRAPH)).toEqual([
      '@design',
      '@import',
    ])
    expect(rendererAreas([`${R}library/LibraryWindow.tsx`], GRAPH)).toEqual(['@library'])
    expect(rendererAreas([`${R}help/HelpWindow.tsx`], GRAPH)).toEqual(['@shell'])
    expect(rendererAreas([`${R}shell/ConnectAgentDialog.tsx`], GRAPH)).toEqual(['@agent'])
  })

  it('shared files, a mount itself, or every area: null (a full T4)', () => {
    for (const p of [
      'ui/Button/Button.tsx',
      'viewport/Scene.tsx',
      'shell/AppShell.tsx',
      'App.tsx',
    ]) {
      expect(rendererAreas([R + p], GRAPH), p).toBeNull()
    }
    const all = new Map([[`${R}modes/run/x.ts`, AREAS.map((a) => `${R}${AREA_FILE[a]}`)]])
    expect(rendererAreas([`${R}modes/run/x.ts`], all)).toBeNull()
  })

  it('resolves imports, re-exports and named imports through a barrel', () => {
    const sources = new Map([
      [
        `${R}modes/run/index.ts`,
        "export { MachineToolbar } from './MachineToolbar'\nexport { RunNavigator } from './RunNavigator'",
      ],
      [
        `${R}modes/run/MachineToolbar.tsx`,
        "import { JogPad } from './JogPad'\nimport s from './MachineToolbar.module.css'",
      ],
      [`${R}modes/run/RunNavigator.tsx`, ''],
      [`${R}modes/run/JogPad.tsx`, ''],
      [`${R}modes/run/MachineToolbar.module.css`, ''],
      [`${R}help/HelpWindow.tsx`, "import { MachineToolbar } from '../modes/run'"],
      [
        `${R}App.tsx`,
        "import * as run from './modes/run'\nconst g = lazy(() => import('./gallery/Gallery'))",
      ],
      [`${R}gallery/Gallery.tsx`, ''],
    ])
    const g = importGraph(sources)
    expect(g.get(`${R}modes/run/MachineToolbar.tsx`)?.sort()).toEqual([
      `${R}help/HelpWindow.tsx`,
      `${R}modes/run/index.ts`,
    ])
    expect(g.get(`${R}modes/run/index.ts`)).toEqual([`${R}App.tsx`])
    expect(g.get(`${R}modes/run/JogPad.tsx`)).toEqual([`${R}modes/run/MachineToolbar.tsx`])
    expect(g.get(`${R}modes/run/MachineToolbar.module.css`)).toEqual([
      `${R}modes/run/MachineToolbar.tsx`,
    ])
    expect(g.get(`${R}gallery/Gallery.tsx`)).toEqual([`${R}App.tsx`])
    // the toolbar shows in the Help window; the navigator only in Run
    expect(rendererAreas([`${R}modes/run/JogPad.tsx`], g)).toEqual(['@run', '@shell'])
    expect(rendererAreas([`${R}modes/run/RunNavigator.tsx`], g)).toEqual(['@run'])
  })

  it('on the repo: a Design-only file runs the @design tests, a ui file all of them', () => {
    const graph = rendererImporters()
    expect(graph.size).toBeGreaterThan(300)
    const p = plan([`${R}modes/design/FaceInspector.tsx`], { importers: graph })
    expect(p.steps.at(-1)?.command.slice(-3)).toEqual(['@design', ...NOT_GOLDEN])
    expect(ids([`${R}ui/Button/Button.tsx`], { importers: graph })).toEqual(FULL)
  })

  it('prints the grep quoted for a shell', () => {
    expect(commandLine(['npm', 'run', '-s', 'e2e', '--', '--grep', '@design|@plan'])).toBe(
      "npm run -s e2e -- --grep '@design|@plan'",
    )
    const p = plan([`${R}modes/plan/x.ts`], { importers: GRAPH })
    expect(format(p, 'given paths')).toContain(
      "5. npm run -s e2e -- --grep @plan --grep-invert 'golden path|exit criteria'",
    )
  })
})
