// EX6: what the app, the CLI and the agent connection are called, as it was before the names came
// from one place; and that all of them follow it. The
// window's texts: src/renderer/src/messages/identity.test.ts. Doc: docs/conventions/packaging.md#app-identity
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const PACKAGED = {
  packaged: true,
  platform: 'linux',
  resourcesPath: '/opt/app/resources',
  execPath: '/opt/app/app',
  mainDir: '/opt/app/resources/app.asar/out/main',
} as const

/** Everything named after the app, loaded with `identity` in place (undefined: the real one). */
async function names(identity?: { APP_NAME: string; APP_ID: string }) {
  vi.resetModules()
  if (identity !== undefined) vi.doMock('../shared/identity', () => identity)
  const { defaultAppData } = await import('./persistence/paths')
  const { connectInfo } = await import('./connect-agent')
  const { SERVER_NAME } = await import('./mcp/server')
  const { USAGE } = await import('./cli/main')
  const { windowTitle } = await import('./window-state')
  return {
    folders: [
      defaultAppData('linux', {}, '/h'),
      defaultAppData('linux', { XDG_CONFIG_HOME: '/x' }, '/h'),
      defaultAppData('darwin', {}, '/h'),
      defaultAppData('win32', { APPDATA: '/A' }, '/h'),
    ],
    connect: connectInfo(PACKAGED, true).connect,
    server: SERVER_NAME,
    usage: USAGE.split('\n')
      .filter((l) => /^ {2}\S/.test(l))
      .map((l) => l.trim().split(' ')[0]),
    title: windowTitle('', '1.0'),
  }
}

afterEach(() => {
  vi.doUnmock('../shared/identity')
  vi.resetModules()
})

describe('app identity', () => {
  it('the present app keeps every name and folder', async () => {
    const n = await names()
    expect(n).toEqual({
      folders: [
        '/h/.config/DFYOM',
        '/x/DFYOM',
        '/h/Library/Application Support/DFYOM',
        '/A/DFYOM',
      ].map((p) => join(p)),
      connect: 'claude mcp add --scope user dfyom -- /opt/app/resources/bin/dfyom mcp --connect',
      server: 'dfyom',
      usage: Array.from({ length: 9 }, () => 'dfyom'),
      title: 'DFYOM 1.0',
    })
    // the title before the window has loaded
    const html = readFileSync(join(import.meta.dirname, '../renderer/index.html'), 'utf8')
    expect(html).toContain('<title>DFYOM</title>')
  })

  it('all of them follow the one place', async () => {
    const n = await names({ APP_NAME: 'OTHER', APP_ID: 'other' })
    expect(JSON.stringify(n)).not.toMatch(/dfyom/i)
    expect(n.folders[0]).toBe(join('/h/.config/OTHER'))
    expect(n.connect).toContain(' other -- /opt/app/resources/bin/other ')
  })
})
