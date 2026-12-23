// "Touch off Z" among a dialog's facts (DF978, DF1132): the place on the stock top, what it is not
// and how uneven it is, more behind the (i). The Setup change prompt shows it always, the
// pre-flight on an uneven stock. Doc: docs/modes/z-reference.md#an-uneven-stock-df1132
import { runMessages, runTip, type TopPlace } from '../../messages/run'
import { Info } from '../../ui'

const m = runMessages.setupChange

export function TouchOffFact({
  top,
  spot,
}: {
  top: TopPlace
  spot: string | undefined
}): React.JSX.Element {
  const info = m.touchOffInfo(top, spot)
  return (
    <>
      <dt>{m.touchOff}</dt>
      <dd data-touch-off="">
        {m.touchOffValue(top, spot)}
        {info === '' ? null : (
          <>
            {' '}
            <Info label={runMessages.about(m.touchOff)} align="start">
              {runTip('workZero', info)}
            </Info>
          </>
        )}
      </dd>
    </>
  )
}
