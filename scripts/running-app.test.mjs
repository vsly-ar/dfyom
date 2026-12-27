// install:local asks whether the installed app runs by the processes' own binaries.
// Doc: docs/conventions/packaging.md#install
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { runningFrom } from './running-app.mjs'

const dirs = []
const children = []
afterEach(async () => {
  for (const c of children.splice(0)) {
    c.kill('SIGKILL')
    if (c.exitCode === null && c.signalCode === null) await once(c, 'exit')
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function start(command, args) {
  const c = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] })
  children.push(c)
  await once(c, 'spawn')
  return c.pid
}

// a program that waits for its input, under the app's name in its folder
it.skipIf(process.platform !== 'linux')(
  'finds the app itself, not a command line that names its path or a folder beside it',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'dfyom-running-'))
    dirs.push(root)
    const [app, beside] = [join(root, 'dfyom'), join(root, 'dfyom-old')]
    for (const d of [app, beside]) {
      mkdirSync(d)
      copyFileSync('/usr/bin/cat', join(d, 'dfyom'))
    }
    await start('/bin/sh', ['-c', 'cat; :', join(app, 'dfyom')])
    await start(join(beside, 'dfyom'), [])
    expect(runningFrom(app)).toEqual([])

    const pid = await start(join(app, 'dfyom'), [])
    expect(runningFrom(app)).toEqual([pid])
    // installed through a link
    symlinkSync(app, join(root, 'link'))
    expect(runningFrom(join(root, 'link'))).toEqual([pid])
  },
)

it('an app that is not installed does not run', () => {
  expect(runningFrom(join(tmpdir(), 'dfyom-not-there'))).toEqual([])
})
