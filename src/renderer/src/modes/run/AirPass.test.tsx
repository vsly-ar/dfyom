// The Stock top field of a file's air pass (DF1557): it shows what the file says of a tilted setup,
// nothing where the file does not say it, and keeps what is typed while a check ends.
// Doc: docs/modes/run-air-pass.md#zeros-on-other-surfaces-df1557
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, it } from 'vitest'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { renderUi } from '../../test/render'
import { airPassFailure, AirPassSettings } from './AirPass'
import { runStoreOf, type AirPassView } from './run-store'

const AIR: AirPassView = { lift: 40, defaultLift: 40, gap: 2, low: false, lowered: 0, cut: [] }

it('shows the stock top the file says, and what is typed over it', async () => {
  const user = userEvent.setup()
  const bridge = createFakeBridge()
  const shell = createShell(bridge)
  let checked: (stockTop: number) => void = () => undefined
  function Settings(): React.JSX.Element {
    const [stockTop, setStockTop] = useState<number>()
    checked = setStockTop
    return (
      <AirPassSettings
        ofFile
        units="mm"
        manualSpindle={false}
        check={
          stockTop === undefined
            ? undefined
            : ({ state: 'done', findings: [], airPass: { ...AIR, stockTop } } as never)
        }
      />
    )
  }
  renderUi(
    <ShellProvider shell={shell}>
      <Settings />
    </ShellProvider>,
  )
  const field = () => screen.getByRole('textbox', { name: 'Stock top' })
  expect(field()).toHaveValue('')
  act(() => checked(33.262))
  expect(field()).toHaveValue('33.262')
  await user.clear(field())
  await user.type(field(), '35')
  // a check that ends meanwhile
  act(() => checked(33.5))
  expect(field()).toHaveValue('35')
  await user.keyboard('{Enter}')
  expect(field()).toHaveValue('35.000')
  expect(runStoreOf(bridge).getState().airStockTop).toBe(35)
  await user.clear(field())
  await user.keyboard('{Enter}')
  expect(runStoreOf(bridge).getState().airStockTop).toBeUndefined()
  expect(field()).toHaveValue('33.500')
})

it('says that the stock top is not known', () => {
  const issue = { path: ['airPass', 'stockTop'], rule: 'airPassStockHeight', message: 'raw' }
  expect(
    airPassFailure({ code: 'run.airPass', message: 'raw', issues: [issue], frames: [] }, 'mm'),
  ).toMatchObject({ title: 'Stock top not known' })
})
