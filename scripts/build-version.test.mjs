import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { commentLine } from '../src/core/post/grbl/format'
import { buildVersion, readCheckout } from './build-version'

const clean = { commit: '106296b5a', tags: [], modified: false }

describe('buildVersion (DU11)', () => {
  it('names the commit unless the build is a release', () => {
    expect(buildVersion({ version: '0.7.0', checkout: clean })).toBe('0.7.0+106296b5a')
    const tagged = { ...clean, tags: ['v0.7.0'] }
    expect(buildVersion({ version: '0.7.0', checkout: tagged })).toBe('0.7.0')
    expect(buildVersion({ version: '0.7.0', checkout: clean, release: true })).toBe('0.7.0')
  })

  it('takes only the tag of this version for a release', () => {
    const other = { ...clean, tags: ['v0.6.9', 'before-rewrite'] }
    expect(buildVersion({ version: '0.7.0', checkout: other })).toBe('0.7.0+106296b5a')
  })

  it('marks a modified checkout, also under a release tag or flag', () => {
    const checkout = { ...clean, tags: ['v0.7.0'], modified: true }
    for (const release of [false, true])
      expect(buildVersion({ version: '0.7.0', checkout, release })).toBe('0.7.0+106296b5a.modified')
  })

  it('says so when the commit is unknown, and marks a development run', () => {
    expect(buildVersion({ version: '0.7.0', checkout: undefined })).toBe('0.7.0+unknown')
    expect(buildVersion({ version: '0.7.0', checkout: undefined, release: true })).toBe('0.7.0')
    expect(buildVersion({ version: '0.7.0', checkout: clean, dev: true })).toBe(
      '0.7.0+106296b5a.dev',
    )
  })

  it('passes a gCode comment unchanged', () => {
    const checkout = { ...clean, modified: true }
    const text = `Generator: DFYOM ${buildVersion({ version: '0.10.100', checkout })}`
    expect(commentLine(text)).toBe(`(${text})`)
  })
})

describe('readCheckout', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dfyom-build-version-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('reads commit, tags and changes; nothing outside the top of a checkout', () => {
    expect(readCheckout(dir)).toBeUndefined()
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
    git('init', '-q')
    const as = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false']
    git(...as, 'commit', '-q', '--allow-empty', '--no-verify', '-m', 'one')
    git('tag', 'v1.0.0')
    const commit = git('rev-parse', 'HEAD').trim().slice(0, 9)
    expect(readCheckout(dir)).toEqual({ commit, tags: ['v1.0.0'], modified: false })
    writeFileSync(join(dir, 'new.ts'), '')
    expect(readCheckout(dir)).toMatchObject({ modified: true })
    mkdirSync(join(dir, 'sub'))
    expect(readCheckout(join(dir, 'sub'))).toBeUndefined()
  })
})
