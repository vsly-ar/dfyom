import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acquire, failures, suiteOf, summary } from './queued.mjs'

/** A port nobody uses, so the test never waits for a real queue. */
function freePort() {
  return new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

const holder = (command) => ({ pid: 1, command, cwd: '/x' })

describe('the lock of the full suites (DP1)', () => {
  it('is held by one at a time, in the order of arrival', async () => {
    const port = await freePort()
    const order = []
    let inside = 0
    const first = await acquire({ port, holder: holder('first') })
    const others = []
    for (const name of ['second', 'third']) {
      let waits
      const waiting = new Promise((r) => (waits = r))
      others.push(
        acquire({
          port,
          holder: holder(name),
          onWait: (h, place) => waits([h.command, place]),
        }).then(async (lock) => {
          expect(++inside).toBe(1)
          order.push(name)
          await new Promise((r) => setTimeout(r, 20))
          inside--
          await lock.release()
        }),
      )
      expect(await waiting).toEqual(['first', others.length])
    }
    await first.release()
    await Promise.all(others)
    expect(order).toEqual(['second', 'third'])
  })

  it('is free again when its holder is killed', async () => {
    const port = await freePort()
    const code = `import { acquire } from ${JSON.stringify(join(import.meta.dirname, 'queued.mjs'))}
      await acquire({ port: ${port}, holder: { pid: process.pid, command: 'crash', cwd: '/' } })
      console.log('held')`
    const child = spawn(process.execPath, ['--input-type=module', '-e', code])
    await new Promise((r) => child.stdout.once('data', r))
    const lock = await acquire({
      port,
      holder: holder('next'),
      onWait: () => child.kill('SIGKILL'),
    })
    expect(child.killed).toBe(true)
    await lock.release()
  })
})

describe('failed test files', () => {
  const vitest = (files, extra = '') =>
    files.map((f) => ` FAIL  |core| ${f} > a > b\n FAIL  |core| ${f} > a > c\n`).join('') +
    `${extra}\n Test Files  ${files.length} failed | 3 passed (9)\n`

  it('are known for the full suites, also behind heavy', () => {
    for (const c of ['npm run check', 'npm test', 'npm run test:t2', 'npx vitest run src/core'])
      expect(suiteOf(c.split(' '))?.rerun(['a'])).toEqual(['npx', 'vitest', 'run', 'a'])
    expect(suiteOf(['/home/me/bin/heavy', 'npm', 'run', 'e2e'])?.rerun(['a'])[1]).toBe('playwright')
    for (const c of ['npm run test:plan -- --run', 'npx vitest run --config x', 'make'])
      expect(suiteOf(c.split(' '))).toBeUndefined()
  })

  it('come from the Vitest report, coloured or not, each once', () => {
    const suite = suiteOf(['npm', 'test'])
    const out = vitest(['src/a.test.ts', 'src/b.test.tsx'])
    expect(failures(suite, out)).toEqual({
      files: ['src/a.test.ts', 'src/b.test.tsx'],
      whole: true,
    })
    const red =
      ' \x1b[31mFAIL\x1b[39m  \x1b[30m|ui|\x1b[39m src/a.test.ts > x\n Test Files  1 failed (1)\n'
    expect(failures(suite, red)).toEqual({ files: ['src/a.test.ts'], whole: true })
  })

  it('are not the whole failure beside another step, an unhandled error or a lost file', () => {
    const suite = suiteOf(['npm', 'run', 'check'])
    const files = ['src/a.test.ts']
    const check = (steps) =>
      failures(suite, `${vitest(files)}check: FAILED: ${steps} (3 min 1 s)\n`)
    expect(check('test')).toEqual({ files, whole: true })
    expect(check('test, lint')).toEqual({ files, whole: false })
    expect(failures(suite, vitest(files, 'Vitest caught 1 unhandled error during'))).toMatchObject({
      whole: false,
    })
    expect(
      failures(suite, ' Test Files  2 failed (9)\n FAIL  |core| src/a.test.ts > b\n').whole,
    ).toBe(false)
    expect(failures(suite, 'out of memory')).toEqual({ files: [], whole: false })
  })

  it('come from the Playwright report', () => {
    const suite = suiteOf(['npm', 'run', 'e2e'])
    const out =
      '  1) e2e/run.e2e.ts:12:1 › a @run ───\n  2) e2e/run.e2e.ts:40:1 › b @run ───\n\n  2 failed\n'
    expect(failures(suite, `${out}  5 passed (2m)\n`)).toEqual({
      files: ['e2e/run.e2e.ts'],
      whole: true,
    })
    expect(failures(suite, `${out}  3 did not run\n`).whole).toBe(false)
  })

  it('are printed apart: failed twice, failed once', () => {
    const text = summary({
      command: ['npm', 'test'],
      code: 1,
      ms: 61_000,
      log: '/l',
      twice: ['a'],
      once: ['b'],
    })
    expect(text).toBe(
      'queued: FAILED (exit 1) in 1 min 1 s: npm test\n  failed twice:\n    a\n' +
        '  failed once, passed when run again:\n    b\n  log: /l',
    )
  })
})
