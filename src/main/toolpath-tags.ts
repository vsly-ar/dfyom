/**
 * Toolpaths a window already holds are not sent again (hardening DF1212): after every plan edit it
 * asks for each operation's toolpath, megabytes of moves that mostly did not change. Main names
 * each toolpath object of the cache by a tag; a reply whose tag the window sent leaves it out.
 * Windows only: agents and the CLI always get the whole answer.
 * Doc: docs/architecture/commands.md#kept-per-plan-record
 */
import type { CallReply } from '../shared/preload-api'

const tags = new WeakMap<object, string>()
let next = 0

/** `reply` of `plan.toolpath.get` with its toolpath's tag; without the toolpath when `held` is it. */
export function tagToolpath(reply: CallReply, held: unknown): CallReply {
  if (!reply.ok) return reply
  const value = reply.value as { readonly toolpath?: unknown }
  const toolpath = value.toolpath
  if (typeof toolpath !== 'object' || toolpath === null) return reply
  let tag = tags.get(toolpath)
  if (tag === undefined) tags.set(toolpath, (tag = `tp${++next}`))
  return tag === held
    ? { ...reply, value: { ...value, toolpath: null }, toolpathTag: tag, toolpathKept: true }
    : { ...reply, toolpathTag: tag }
}
