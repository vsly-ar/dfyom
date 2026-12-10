// The boot step in the built (or packaged) app: a hidden run whose app fails to load exits with
// code 70 and a stderr line instead of Electron's native error box, after `--data-dir` moved the
// profile (src/main/boot.ts). No window, no dialog, never the user's own profile.
// Doc: docs/conventions/testing.md#end-to-end
import { spawn } from 'node:child_process'
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, launchEnv, SPAWN_ARGS, test } from './app.fixture'

test('a load failure in a hidden run exits without a dialog, in its own data dir @shell', async () => {
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-boot-')))
  try {
    const packaged = process.env['DFYOM_E2E_APP']
    // the `electron` package's main export is the path of its binary
    const electronBinary = (await import('electron')).default as unknown as string
    const [cmd, args] = packaged
      ? [packaged, [...SPAWN_ARGS, `--data-dir=${dataDir}`]]
      : [electronBinary, [...SPAWN_ARGS, 'out/main/index.js', `--data-dir=${dataDir}`]]
    const env = { ...launchEnv(), DFYOM_HIDE_WINDOWS: '1', DFYOM_TEST_FAIL_LOAD: '1' }
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
    const code = await new Promise<number | null>((done) => child.on('exit', done))
    expect(code).toBe(70)
    expect(stderr).toContain('forced load failure')
    // Chromium's profile went to the data dir, not the user's
    expect((await readdir(dataDir)).length).toBeGreaterThan(0)
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})
