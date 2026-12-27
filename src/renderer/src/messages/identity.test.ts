// EX6: the window's own uses of the app's name follow the one place.
// Doc: docs/conventions/packaging.md#app-identity
import { afterEach, expect, it, vi } from 'vitest'

async function texts() {
  vi.resetModules()
  const { shellMessages: m } = await import('./shell')
  return [m.appName, m.about.title]
}

afterEach(() => {
  vi.doUnmock('../../../shared/identity')
  vi.resetModules()
})

it('the title and the About dialog are named after the app', async () => {
  expect(await texts()).toEqual(['DFYOM', 'About DFYOM'])
  vi.doMock('../../../shared/identity', () => ({ APP_NAME: 'OTHER', APP_ID: 'other' }))
  expect(await texts()).toEqual(['OTHER', 'About OTHER'])
})
