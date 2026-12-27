// Hardening DF291: the setup-change prompt's zero and tilt words from the export's header
// (`planSetupHeader`, the same data the program's header comments are written from), so the
// cards, the facts and the picture's label say what the program says. Pure.
// Doc: docs/modes/run.md#tool-and-setup-change-dialogs-df206
import { heightLeftOf } from '../../../../core/plan/setup-header'
import type { SetupHeader } from '../../../../core/post/program'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { runMessages, type SetupTiltStep, type SetupZero } from '../../messages/run'
import { angleText } from '../design/plane-view'
import { formatLength } from './machine-state'

/** A length as the header writes it ("15.529 mm"). */
const lengthText = (mm: number, units: UnitSystem): string =>
  `${formatLength(mm, units)} ${runMessages.dro.units[units]}`

/** The zero to set and a tilted setup's first step, from the setup's header. */
export function setupChangeWords(
  header: SetupHeader,
  setup: Pick<SetupDTO, 'fixture'> | undefined,
  units: UnitSystem,
  onPlane?: { readonly below?: number },
): { readonly zero: SetupZero; readonly tilt?: SetupTiltStep } {
  const t = header.tilt
  // DF1562: what earlier cuts left above the plane, as the program's header says it
  const left =
    (t === undefined || onPlane === undefined ? undefined : heightLeftOf(onPlane, t.top).left) ??
    t?.top ??
    'unknown'
  const zero: SetupZero = {
    up: header.up,
    corner: header.corner,
    ...(header.zero === undefined
      ? {}
      : { offset: [lengthText(header.zero[0], units), lengthText(header.zero[1], units)] }),
    ...(header.zeroOn === undefined ? {} : { point: header.zeroOn }),
    ...(header.zeroPart === undefined ? {} : { part: header.zeroPart }),
    ...(t === undefined
      ? {}
      : {
          tilt: {
            ...(left === 'unknown' ? {} : { below: lengthText(left, units) }),
            ...(t.zeroEnd === undefined ? {} : { end: t.zeroEnd }),
          },
        }),
  }
  if (t === undefined) return { zero }
  return {
    zero,
    tilt: {
      fixture: setup?.fixture ?? 'wedge',
      angle: angleText(t.angle),
      edge: t.hinge,
      side: t.side,
    },
  }
}
