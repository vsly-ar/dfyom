/**
 * Reading a pass's params in a generator (proposal PW2): the kind a generator needs, and the
 * `walls` pass a rough or profile pass carries (one generator call cuts both today).
 */
import { Ok, fail, type AppResult } from '../../../shared/result'
import type { DerivedPass, PassOfType, WallsParams } from '../../plan/passes/model'
import { WHERE } from './context'

type ParamsWithKind = Extract<DerivedPass['params'], { kind: string }>

/** The pass's params when they are of `kind` (the generator's operation kind); else a mapper bug. */
export function paramsOf<K extends ParamsWithKind['kind']>(
  pass: DerivedPass,
  kind: K,
  planOperationId: string,
): AppResult<Extract<ParamsWithKind, { kind: K }>> {
  const p = pass.params as ParamsWithKind
  return p.kind === kind
    ? Ok(p as Extract<ParamsWithKind, { kind: K }>)
    : fail('internal.unexpected', `a ${pass.type} pass without ${kind} params`, {
        where: WHERE,
        data: { planOperationId, pass: pass.id },
      })
}

/** The operation's enabled `floor` pass (PW6), if any. */
export function floorOf(passes: readonly DerivedPass[]): PassOfType<'floor'> | undefined {
  const floor = passes.find((p) => p.type === 'floor' && p.enabled)
  return floor?.type === 'floor' ? floor : undefined
}

/**
 * The finishing the operation's `walls` pass asks for: its params, a finishing allowance of 0
 * when it is disabled. Pockets and profiles always derive one.
 */
export function wallsOf(
  passes: readonly DerivedPass[],
  planOperationId: string,
): AppResult<WallsParams> {
  const walls = passes.find((p) => p.type === 'walls')
  if (walls?.type !== 'walls')
    return fail('internal.unexpected', 'a pocket or profile without a walls pass', {
      where: WHERE,
      data: { planOperationId },
    })
  return Ok(walls.enabled ? walls.params : { ...walls.params, finishAllowance: 0 })
}
