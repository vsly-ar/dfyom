/**
 * What an agent reads of a refusal beside its rule: the valid values and limits the issue carries
 * as data, and what to do instead. For agents only (the session adds it): in the app the same
 * refusal stands beside a field that shows them.
 * Doc: docs/architecture/llm-api.md#refusals-with-the-next-step
 */
import { AppError, type AppErrorData, type Issue } from '../../shared/errors/app-error'
import { idSource } from '../commands/args'

/** What to do, by the rule that refused. */
const NEXT: ReadonlyMap<string, string> = new Map(
  Object.entries({
    unknownPart: 'design.part.list has the ids',
    unknownOperation: 'design.operation.list has the ids',
    unknownFeature: 'design.feature.list has the ids',
    unknownShape: 'design.shape.list has the ids',
    unknownPlane: 'design.part.get has the planes; design.plane.set adds one',
    unknownPlan: 'plan.list has the ids',
    unknownPlanOperation: "plan.operation.list has the ids (not the design operation's)",
    unknownSetup: 'plan.get has the ids (setups[].id)',
    unknownPass: 'plan.get has the ids (setups[].passes)',
    unknownPoint: "plan.get has the setup's points",
    unknownKey: 'plan.pass.types has the params of each pass type',
    unresolved:
      'plan.operation.list says why (auto); mostly the library tool has no toolMaterial (library.tool.update), else enter the value with plan.operation.update { passes: [{ type, feeds: { overrides } }] }',
    unknownVariable: 'project.variable.list has the names',
    notForBottom:
      'without bottom a drilling goes through; for a blind hole give bottom: "drillPoint" or "flat" with the depth',
    aboveStockBottom:
      'to cut through use design.profile.add, or design.drilling.add or design.hole.add with bottom: "through"',
  }),
)
/** Rules that ask for `confirm: true`: only the user's word gives it (AI6). */
const NEEDS_CONFIRM = new Set(['confirmRequired', 'confirmOverwrite', 'unsavedChanges'])
/** Rules whose id belongs to a library kind or a reference: the field says which. */
const BY_FIELD = new Set(['unknownItem', 'unknownReference'])
const MOST = 20

function next(name: string, e: AppError, i: Issue): string | undefined {
  if (NEEDS_CONFIRM.has(i.rule))
    return `ask the user first; then the confirm tool { name: "${name}", args } passes it (CLI: --confirm)`
  if (e.code === 'expression.reference')
    return i.rule === 'unknownReference'
      ? 'a formula takes surfaces of earlier operations (pocket1.floor.z), stock.side[0..3].x or .y, part.side[0..3].x or .y, part.center.x or .y, and project variables (project.variable.list)'
      : undefined
  if (BY_FIELD.has(i.rule)) {
    const source = idSource(String(i.path.at(-1) ?? ''))
    return source === undefined ? undefined : `${source} has the ids`
  }
  return NEXT.get(i.rule)
}

/** `valid: a, b` and `at most 10`, where the message does not say it. */
function facts(i: Issue): string[] {
  const p = i.params ?? {}
  const out: string[] = []
  const list = [p['allowed'], p['valid'], p['expected']].find(Array.isArray) as
    unknown[] | undefined
  if (list !== undefined && list.length > 0 && !list.some((v) => i.message.includes(String(v)))) {
    const more = list.length > MOST ? ', …' : ''
    out.push(`valid: ${list.slice(0, MOST).join(', ')}${more}`)
  }
  for (const [key, word] of [
    ['min', 'at least'],
    ['max', 'at most'],
  ] as const) {
    const v = p[key]
    if ((typeof v === 'number' || typeof v === 'string') && !i.message.includes(String(v)))
      out.push(`${word} ${v}`)
  }
  return out
}

/** Whether the message already names a function that lists the ids (`job_list lists them`). */
const says = (message: string, step: string): boolean =>
  message.includes(step) || (/\w+[._]list\b/.test(message) && /\.list has/.test(step))

/**
 * The error of `name` with every issue's valid values and next step in its message (a step that
 * several issues share is said once).
 */
export function withAdvice(name: string, e: AppError): AppError {
  let first: string | undefined
  const said = new Set<string>()
  const issues = e.issues.map((i, k) => {
    const step = next(name, e, i)
    const more = step !== undefined && !says(i.message, step) && !said.has(step) ? [step] : []
    if (step !== undefined) said.add(step)
    const extra = [...facts(i), ...more]
    if (extra.length === 0) return i
    if (k === 0) first = extra.join('; ')
    return { ...i, message: `${i.message}; ${extra.join('; ')}` }
  })
  if (issues.every((i, k) => i === e.issues[k])) return e
  // the message too: a script that catches the error often keeps only that
  const out = new AppError(e.code, first === undefined ? e.message : `${e.message}; ${first}`, {
    issues,
    cause: e.cause,
  })
  ;(out as { frames: AppError['frames'] }).frames = e.frames
  if (e.stack !== undefined) out.stack = e.stack
  return out
}

/** A failed job's error, as `job.wait` and `job.get` give it, with the same advice. */
export function withJobAdvice(value: unknown): unknown {
  const job = value as { name?: unknown; outcome?: { ok?: unknown; error?: AppErrorData } } | null
  if (typeof job?.name !== 'string' || job.outcome?.ok !== false) return value
  const { error } = job.outcome
  if (error === undefined) return value
  const advised = withAdvice(job.name, AppError.fromJSON(error))
  return {
    ...job,
    outcome: {
      ...job.outcome,
      error: { ...error, message: advised.message, issues: advised.issues },
    },
  }
}
