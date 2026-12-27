/**
 * DF1532: values only the Experimental setting lets a command make: a stock that is not a block.
 * What a file already holds always opens, and stays editable.
 * Doc: docs/architecture/library.md#shape-df1532
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import type { Services } from '../commands/context'
import type { ItemValues, ItemValuesDTO } from './library-item'

/** Whether these values are a stock with another shape than a block. */
const shaped = (v: ItemValues | ItemValuesDTO | undefined): boolean =>
  v?.kind === 'stock' && v.shape !== 'block'

/** Refuses a stock of an experimental shape while the setting is off, unless it was one before. */
export function refuseUnlessExperimental(
  services: Pick<Services, 'experimental'>,
  values: ItemValues | ItemValuesDTO,
  was: ItemValues | ItemValuesDTO | undefined,
  where: string,
): AppResult<void> {
  if (!shaped(values) || shaped(was) || services.experimental?.() === true) return Ok(undefined)
  const message = 'a round bar is experimental: turn on Experimental in Settings first'
  return fail('input.malformed', message, {
    issues: [{ path: ['shape'], rule: 'experimental', message }],
    where,
  })
}
