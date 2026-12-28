// The type check of the commit hook (hardening DF1599): which files ask for it, where its build
// info goes, and the hook itself in a linked worktree: a type error stops the commit, a clean one
// passes, and Git sees no new file. Doc: docs/conventions/testing.md#when-each-tier-runs
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PROJECTS, touchesTypes, tscArgs } from './typecheck.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('type check of a commit', () => {
  it('runs for what can change a type, e2e specs included', () => {
    const yes = ['src/a.ts', 'src/b.test.tsx', 'e2e/x.e2e.ts', 'vitest.config.mts', 'package.json']
    expect(
      [...yes, 'tsconfig.web.json', 'src/data/x.json'].filter((p) => !touchesTypes(p)),
    ).toEqual([])
    const no = ['docs/a.md', 'scripts/check.mjs', 'src/a.css', '.githooks/pre-commit', 'x.json']
    expect(no.filter(touchesTypes)).toEqual([])
  })

  it('keeps build info per checkout in node_modules, none in CI', () => {
    const info = (dir) => tscArgs('scripts', dir, {}).at(-1)
    expect(info('/a')).toMatch(/^node_modules[\\/]\.cache[\\/]typecheck[\\/]/)
    expect(info('/a')).not.toBe(info('/b'))
    expect(tscArgs('scripts', '/a', { CI: 'true' })).not.toContain('--incremental')
  })
})

describe.skipIf(process.platform === 'win32')('pre-commit hook', () => {
  let dir
  // the hook's own environment, not that of a commit this test may run in
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(GIT_|CI$)/.test(k)),
  )
  const git = (...args) => execFileSync('git', args, { cwd: join(dir, 'tree'), env, stdio: 'pipe' })
  const commit = () => {
    git('add', '-A')
    return spawnSync('git', ['commit', '-m', 'x'], {
      cwd: join(dir, 'tree'),
      env: { ...env, SKIP_T1: '1' },
      encoding: 'utf8',
    })
  }

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'dfyom-hook-'))
    const main = join(dir, 'main')
    mkdirSync(join(main, 'scripts'), { recursive: true })
    // node_modules is linked, as in a worktree; its cache is this test's own
    mkdirSync(join(dir, 'modules'))
    symlinkSync(join(root, 'node_modules/typescript7'), join(dir, 'modules/typescript7'))
    cpSync(join(root, '.githooks'), join(main, '.githooks'), { recursive: true })
    for (const f of ['typecheck.mjs', 'eslint.mjs'])
      cpSync(join(root, 'scripts', f), join(main, 'scripts', f))
    const config = JSON.stringify({
      compilerOptions: { strict: true, types: [] },
      include: ['*.ts'],
    })
    for (const p of PROJECTS)
      writeFileSync(join(main, p.endsWith('.json') ? p : `${p}/tsconfig.json`), config)
    writeFileSync(join(main, 'scripts/s.ts'), 'export const s = 1\n')
    writeFileSync(join(main, 'a.ts'), 'export const a: number = 1\n')
    writeFileSync(join(main, '.gitignore'), 'node_modules\n')
    const inMain = (...args) => execFileSync('git', args, { cwd: main, env, stdio: 'pipe' })
    inMain('init', '-q')
    inMain('config', 'user.name', 'test')
    inMain('config', 'user.email', 'test@example.invalid')
    inMain('add', '-A')
    inMain('commit', '-q', '-m', 'start')
    inMain('config', 'core.hooksPath', '.githooks')
    inMain('worktree', 'add', '-q', join(dir, 'tree'))
    symlinkSync(join(dir, 'modules'), join(dir, 'tree/node_modules'))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('stops a commit with a type error and lets the mended one through', () => {
    writeFileSync(join(dir, 'tree/a.ts'), "export const a: number = 'one'\n")
    const bad = commit()
    expect(bad.status, bad.stderr).not.toBe(0)
    expect(bad.stderr).toMatch(/a\.ts.*TS2322/)
    expect(bad.stderr).toContain('type check failed')
    // the build info remembers the error, too
    expect(commit().status).not.toBe(0)
    writeFileSync(join(dir, 'tree/a.ts'), 'export const a: number = 2\n')
    const good = commit()
    expect(good.status, good.stderr).toBe(0)
    expect(String(git('status', '--porcelain'))).toBe('')
  })

  it('does not check a commit of documents', () => {
    writeFileSync(join(dir, 'tree/a.ts'), "export const a: number = 'one'\n")
    git('add', '-A')
    git('commit', '--no-verify', '-q', '-m', 'broken')
    writeFileSync(join(dir, 'tree/a.md'), 'text\n')
    expect(commit().status).toBe(0)
  })
})
