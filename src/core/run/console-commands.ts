/**
 * `run.console.send` and `run.console.check` (hardening DF1205): one gCode or `$` line to the
 * controller, as typed in Run's Console. Machine commands: the UI on every connection, agents and
 * the CLI on the virtual machine only (docs/modes/run.md#2-who-may-command-a-real-connection-q50).
 * The host classifies and checks the line itself; nothing here lets one through.
 * Doc: docs/modes/run-console.md#data-and-commands
 */
import { z } from 'zod'
import { parseWith } from '../../shared/parse'
import { Err, Ok } from '../../shared/result'
import { defineCommand, defineQuery } from '../commands/define'
import {
  ConsoleEffectSchema,
  ConsoleEffectsSchema,
  ownEffects,
  type ConsoleEffect,
} from './console-effect'
import {
  CONSOLE_CLASSES,
  CONSOLE_TEXT_MAX,
  classifyConsoleLine,
  consoleClasses,
} from './console-line'
import { ConsoleOutcomeSchema } from './host/protocol'
import { machineOf } from './job'

const SEND = 'run.console.send'

export const runConsoleSend = defineCommand({
  kind: 'effect',
  name: SEND,
  summary:
    'Send one gCode or $ line to the idle controller (MDI) and get its replies. A line that moves or changes something is refused first (rule consoleConfirm) with data.effects: send it again with them.',
  title: (a) => `Console: ${a.line.trim().slice(0, 60)}`,
  machine: true,
  // beside the queue: a long move must not hold up edits, and `!` must reach it
  urgent: true,
  args: z.object({
    line: z.string().max(CONSOLE_TEXT_MAX).describe('One line, e.g. "$G"'),
    // checked against `ConsoleEffectsSchema` below: listed whole it would cost 2,000 characters
    effects: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe("The refusal's data.effects, to confirm"),
  }),
  result: ConsoleOutcomeSchema,
  async run(_doc, args, ctx) {
    const m = machineOf(ctx.services, SEND)
    if (m.isErr()) return Err(m.unwrapErr())
    let confirmed: readonly ConsoleEffect[] | undefined
    if (args.effects !== undefined) {
      const e = parseWith(ConsoleEffectsSchema, args.effects, SEND)
      if (e.isErr()) return Err(e.unwrapErr().prefixIssues('effects'))
      confirmed = e.unwrap()
    }
    const r = await m.unwrap().machine({
      kind: 'console',
      line: args.line,
      ...(confirmed === undefined ? {} : { effects: [...confirmed] }),
      by: ctx.source.kind,
    })
    if (r.isErr()) return Err(r.unwrapErr().withContext(SEND))
    return parseWith(ConsoleOutcomeSchema, r.unwrap(), SEND)
  },
})

/** What a line is and does, without sending it; not listed, named in the primer. */
export const runConsoleCheck = defineQuery({
  name: 'run.console.check',
  summary: 'What run.console.send would do with a line: classes, effects or why it is refused.',
  readsDocument: false,
  listed: false,
  args: z.object({ line: z.string().max(CONSOLE_TEXT_MAX) }),
  result: z.object({
    line: z.string().optional().describe('As it would be sent'),
    classes: z.array(z.enum(CONSOLE_CLASSES)),
    effects: z.array(ConsoleEffectSchema),
    refusal: z.object({ rule: z.string(), message: z.string() }).optional(),
  }),
  run(_doc, args) {
    const read = classifyConsoleLine(args.line)
    if (read.isErr()) {
      const e = read.unwrapErr()
      const refusal = { rule: e.issues[0]?.rule ?? e.code, message: e.message }
      return Ok({ classes: [], effects: [], refusal })
    }
    const line = read.unwrap()
    return Ok({
      line: line.line,
      classes: [...consoleClasses(line)],
      effects: [...ownEffects(line)],
    })
  },
})
