/**
 * The tool of a pass that has one of its own (roughing, decoration or slope finish, skin, floor): set to a
 * library tool, by `plan.operation.update` and, named by the operation it is machined as
 * (`<op>_slope`, DF1133), by `plan.tool.assign`.
 * Doc: docs/modes/plan-v0.4.md#replace-tool-in-a-run
 *
 * Pure and headless.
 */
import { fail, Ok, type AppResult } from '../../../shared/result'
import type { LibraryItem } from '../../library/library-item'
import { Tool } from '../../library/tool'
import { toolCopyOf, type BuildContext } from '../build'
import { cutLocked, cutTest } from '../cut'
import type { PassDTO, PlanDTO, PlanOperationDTO, SetupDTO } from '../plan.dto'
import { changeTool } from '../set-stickout'
import { cutPassLocked } from './cut-pass'
import { DECOR_TOOLS } from './decor'
import { isDecorType } from './model'
import { tidyFeeds } from './persisted'
import { machiningDTO, ownPassTarget } from './roughing'

type Copies = Pick<BuildContext, 'ids' | 'now'>

/** Sets `pass`'s own tool to a copy of `item` in `plan`; `path` is the argument that names it. */
export function setPassTool(
  plan: PlanDTO,
  pass: PassDTO,
  item: LibraryItem,
  c: Copies,
  path: readonly (string | number)[],
  where: string,
): AppResult<void> {
  // PW14: a decorative pass takes its tool types only (a flat end mill is refused)
  const v = item.values
  if (isDecorType(pass.type) && v instanceof Tool && !DECOR_TOOLS[pass.type].includes(v.type))
    return fail('plan.pass', `a ${pass.type} pass can't use a ${v.type}`, {
      issues: [
        {
          path: [...path],
          rule: 'decorTool',
          message: `a ${pass.type} takes ${DECOR_TOOLS[pass.type].join(', ')}${v.type === 'flatEndMill' ? ' (a flat end mill leaves square steps)' : ''}`,
        },
      ],
      where,
    })
  return toolCopyOf(plan, item, c)
    .mapErr((e) => e.withContext(where))
    .map((id) => changeTool(plan, pass, id))
}

/** The stored pass a machining-view operation is made from, with the operation it belongs to. */
export interface OwnPass {
  readonly setup: SetupDTO
  readonly op: PlanOperationDTO
  readonly pass: PassDTO
}

/**
 * The own-tool pass that `id` (`<op>_slope`, …) names in `plan`; undefined when it names none, or
 * one without a tool, which is not machined. A pass that is cut already is refused.
 */
export function ownPassToChange(
  plan: PlanDTO,
  id: string,
  where: string,
): AppResult<OwnPass | undefined> {
  const found = ownPassTarget(plan, id)
  if (found === undefined) return Ok(undefined)
  const setup = plan.setups[found.setup]!
  const op = setup.operations.find((o) => o.id === found.target.op)
  // a plain copy: the view is kept by its plan object, and this one may be a draft
  const view = machiningDTO({ ...plan })
  const machined = view.setups[found.setup]?.operations.find((o) => o.id === id)
  if (op === undefined || machined === undefined) return Ok(undefined)
  const own = { setup, op, pass: found.pass }
  if ((machined as PlanOperationDTO).cutPass === true) return cutPassLocked(plan, own, where)
  if (cutTest(view.design.part)(machined)) return cutLocked(plan, op, where)
  return Ok(own)
}

/**
 * `plan.tool.assign` on own-tool passes `ids`: their tool, and the preset chosen for the old one
 * goes. A pass shared by several operations changes for all of them. A skin pass that cuts with its
 * profile's tool goes on doing so when the profile (`operations`) gets the same tool.
 */
export function assignPassTools(
  plan: PlanDTO,
  ids: readonly string[],
  operations: ReadonlySet<string>,
  item: LibraryItem,
  c: Copies,
  where: string,
): AppResult<void> {
  for (const id of ids) {
    const found = ownPassTarget(plan, id)
    if (found === undefined) continue
    const { pass, target } = found
    if (pass.type === 'skin' && pass.tool === undefined && operations.has(target.op)) continue
    const before = pass.tool
    const set = setPassTool(plan, pass, item, c, ['toolLibraryItemId'], where)
    if (set.isErr()) return set
    if (pass.tool === before || pass.feeds === undefined) continue
    delete pass.feeds.presetName
    delete pass.feeds.preset
    tidyFeeds(pass)
  }
  return Ok(undefined)
}
