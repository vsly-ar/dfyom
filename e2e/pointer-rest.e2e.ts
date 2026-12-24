// The fixture's pointer actions meet a target that is still coming in (hardening DF1391): an
// animation that has not begun shows Playwright two equal frames, its test for "stable".
// Doc: docs/conventions/testing.md#load-stable-tests
import { expect, test } from './app.fixture'

test('hover and click wait for a target whose animation has not begun yet @shell', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await expect(navigator.getByRole('button', { name: 'New project' })).toBeVisible()

  /** A button that comes in from 60 px above after a while; notes its place at each event. */
  const place = (id: string) =>
    page.evaluate((name) => {
      // runs in the renderer; this tsconfig has no DOM lib
      type El = {
        id: string
        textContent: string
        style: { cssText: string }
        append(e: El): void
        animate(k: object[], o: object): void
        addEventListener(n: string, f: () => void): void
        setAttribute(n: string, v: string): void
        getBoundingClientRect(): { top: number }
      }
      const doc = (
        globalThis as unknown as { document: { body: El; createElement(n: string): El } }
      ).document
      const box = doc.createElement('div')
      const button = doc.createElement('button')
      button.id = name
      button.textContent = name
      box.style.cssText = 'position: fixed; left: 300px; top: 300px; z-index: 99999'
      button.style.cssText = 'height: 20px'
      for (const event of ['mouseenter', 'click'])
        button.addEventListener(event, () =>
          button.setAttribute(`data-${event}`, String(button.getBoundingClientRect().top)),
        )
      box.append(button)
      doc.body.append(box)
      box.animate([{ transform: 'translateY(-60px)' }, { transform: 'none' }], {
        duration: 100,
        delay: 1500,
        fill: 'both',
      })
    }, id)

  await place('hovered')
  await page.locator('#hovered').hover()
  await expect(page.locator('#hovered')).toHaveAttribute('data-mouseenter', '300')

  // an action with its own time limit keeps it
  await page.mouse.move(0, 0)
  await place('clicked')
  await page.locator('#clicked').click({ timeout: 5000 })
  await expect(page.locator('#clicked')).toHaveAttribute('data-click', '300')
  await expect(page.locator('#absent').click({ timeout: 300 })).rejects.toThrow(/Timeout/)
})
