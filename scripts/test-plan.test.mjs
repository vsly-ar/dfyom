// The change → tiers map of scripts/test-plan.mjs (docs/conventions/testing.md#when-each-tier-runs).
import { describe, expect, it } from 'vitest'
import { classify, parseArgs, plan, versionOnlyChange, whyNot } from './test-plan.mjs'

/** The step ids of the plan for `paths`. */
const ids = (paths, opts) => plan(paths, opts).steps.map((s) => s.id)
const FULL = ['t1', 't2', 't3', 'e2e']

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

  it('src/renderer: T1, T2 → T3 and T4 (in full until the TT6 area tags)', () => {
    expect(ids(['src/renderer/src/modes/design/Inspector.tsx'])).toEqual(FULL)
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
    expect(ids(['e2e/app.fixture.ts'])).toEqual(['e2e'])
    expect(ids(['e2e/fixtures/a.dfyom'])).toEqual(['e2e'])
    expect(ids(['playwright.config.ts'])).toEqual(['e2e'])
  })

  it('scripts and hooks: T1; build and packaging scripts add a full T4', () => {
    expect(ids(['scripts/check.mjs', 'scripts/check.test.mjs'])).toEqual(['t1'])
    expect(ids(['.githooks/pre-commit'])).toEqual(['t1'])
    expect(ids(['scripts/third-party-notices.mjs'])).toEqual(['t1', 'e2e'])
    expect(ids(['build/icon.png'])).toEqual(['t1', 'e2e'])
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
