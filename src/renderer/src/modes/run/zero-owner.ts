// Which setup the present work zero belongs to (hardening DF1484): each axis was set, or said to be
// right, for one setup of a plan. A start of another setup asks, however the user got there (Stop
// and the navigator, a reconnect, another plan or a gCode file in between). After a restart of the
// app the last run's record says it (`OperationRecord.workZero`), when the controller's G54 is
// still that run's; else it is not known, which asks too on a real machine.
// Doc: docs/modes/run.md#the-work-zero-of-another-setup-df1484
import type { RunStatus } from '../../../../core/run/service'

export const ZERO_AXES = ['x', 'y', 'z'] as const
export type ZeroAxis = (typeof ZERO_AXES)[number]

/** A plan's setup; both undefined: a gCode file's or manual control's. */
export interface ZeroFor {
  readonly planId: string | undefined
  readonly setupId: string | undefined
}

export interface ZeroOwner extends ZeroFor {
  /** The axis's G54 (machine mm) it was set to: another value says nothing. */
  readonly at: number
  readonly target: RunStatus['connection']['target']
}

export type ZeroOwners = readonly (ZeroOwner | undefined)[]

export const NO_ZERO_OWNERS: ZeroOwners = [undefined, undefined, undefined]

/** GRBL reports G54 to 0.001 mm. */
const same = (a: number, b: number): boolean => Math.abs(a - b) < 5e-4

/** The owners once `axes` were set, or said to be right, for `of` at the status's G54. */
export function ownZero(
  owners: ZeroOwners,
  status: Pick<RunStatus, 'connection' | 'workZero'>,
  axes: readonly string[],
  of: ZeroFor,
): ZeroOwners {
  return ZERO_AXES.map((a, i) =>
    axes.includes(a)
      ? {
          planId: of.planId,
          setupId: of.setupId,
          at: status.workZero[i]!,
          target: status.connection.target,
        }
      : owners[i],
  )
}

/** Per axis whose zero it is: this setup's, another's, or not known. */
export function zeroOwnership(
  owners: ZeroOwners,
  status: Pick<RunStatus, 'connection' | 'workZero' | 'operationRecord'>,
  of: ZeroFor,
): readonly ('own' | 'other' | 'unknown')[] {
  const { target } = status.connection
  const record = status.operationRecord
  return ZERO_AXES.map((_, i) => {
    const at = status.workZero[i]!
    const o = owners[i]
    if (o !== undefined && o.target === target && same(o.at, at))
      return o.planId === of.planId && o.setupId === of.setupId ? 'own' : 'other'
    const ran = record?.workZero
    if (ran !== undefined && same(ran[i]!, at) && (record?.real === true) === (target === 'serial'))
      return record?.plan?.planId === of.planId && record?.plan?.setupId === of.setupId
        ? 'own'
        : 'other'
    return 'unknown'
  })
}

/**
 * The axes a start of this setup asks about. A simulation starts without a zero, so one of unknown
 * origin there is what an agent laid out for the plan: not asked about.
 */
export function foreignZero(
  owners: ZeroOwners,
  status: Pick<RunStatus, 'connection' | 'workZero' | 'operationRecord'>,
  of: ZeroFor,
): { readonly axes: readonly ZeroAxis[]; readonly known: boolean } {
  const got = zeroOwnership(owners, status, of)
  const asks = (o: 'own' | 'other' | 'unknown') =>
    o === 'other' || (o === 'unknown' && status.connection.target === 'serial')
  return { axes: ZERO_AXES.filter((_, i) => asks(got[i]!)), known: got.includes('other') }
}
