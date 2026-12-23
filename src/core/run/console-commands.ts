/**
 * `run.console.send` and `run.console.check` (hardening DF1205): one gCode or `$` line to the
 * controller, as typed in Run's Console. Machine commands: the UI on every connection, agents and
 * the CLI on the virtual machine only (docs/modes/run.md#2-who-may-command-a-real-connection-q50).
 * The host classifies and checks the line itself; nothing here lets one through.
 * Doc: docs/modes/run-console.md#data-and-commands
 */
import { z } from 'zod'
import { parseWith } from '../../shared/parse'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { CommandContext } from '../commands/context'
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
  type ConsoleLine,
} from './console-line'
import {
  checkSettingChanges,
  type SettingChange,
  type SettingsWriteOutcome,
} from './grbl/settings-write'
import { confirm, consoleState } from './host/console'
import { ConsoleOutcomeSchema, type ConsoleOutcome } from './host/protocol'
import { machineOf } from './job'
import type { MachineService } from './service'
import { spindleRange } from './spindle-range'

const SEND = 'run.console.send'

type WriteSettings = (
  args: { changes: SettingChange[]; reason: 'edit' },
  ctx: CommandContext,
) => Promise<AppResult<SettingsWriteOutcome>>

/**
 * `$n=v` is Run's own settings write (backup, read-back, the machine's snapshot), so it runs here in
 * main and not in the host, which refuses it (`consoleOwn`). Confirmed like every other line.
 */
async function writeSetting(
  line: Extract<ConsoleLine, { kind: 'setting' }>,
  confirmed: readonly ConsoleEffect[] | undefined,
  service: MachineService,
  write: WriteSettings,
  ctx: CommandContext,
): Promise<AppResult<ConsoleOutcome>> {
  const { state, job } = service.status()
  if (job !== undefined)
    return consoleState('consoleRunning', 'not during a run or at a tool change', state)
  const current = service.controllerSettings ?? {}
  const change = { n: line.n, value: line.value }
  const checked = checkSettingChanges([change], current, SEND)
  if (checked.isErr()) return Err(checked.unwrapErr())
  const agreed = confirm(line, ownEffects(line, current), confirmed, state)
  if (agreed.isErr()) return Err(agreed.unwrapErr())
  const r = await write({ changes: [change], reason: 'edit' }, ctx)
  if (r.isErr()) return Err(r.unwrapErr().withContext(SEND))
  const { results, stopped } = r.unwrap()
  const one = results[0]
  if (one?.error !== undefined)
    return Ok({ line: line.line, replies: [`error:${one.error.code}`], error: one.error })
  if (one === undefined || one.status === 'notSent')
    return fail('machine.connection', stopped ?? 'the setting was not sent', { where: SEND })
  // what `$$` says now, when the controller kept another value
  const now = one.status === 'differs' && one.readBack !== undefined
  return Ok({ line: line.line, replies: [...(now ? [`$${one.n}=${one.readBack}`] : []), 'ok'] })
}

/** `write`: `run.settings.write`'s own run (handed in: it lives with the commands that use this). */
export const consoleSend = (write: WriteSettings) =>
  defineCommand({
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
      const service = m.unwrap()
      const read = classifyConsoleLine(args.line)
      const line = read.isOk() ? read.unwrap() : undefined
      if (line?.kind === 'setting') return writeSetting(line, confirmed, service, write, ctx)
      const range = service.connectedMachine && spindleRange(service.connectedMachine)
      const r = await service.machine({
        kind: 'console',
        line: args.line,
        ...(range === undefined ? {} : { spindle: range }),
        ...(confirmed === undefined ? {} : { effects: [...confirmed] }),
        by: ctx.source.kind,
      })
      if (r.isErr()) return Err(r.unwrapErr().withContext(SEND))
      return parseWith(ConsoleOutcomeSchema, r.unwrap(), SEND)
    },
  })

const NO_CONFIRM: ReadonlySet<string> = new Set(['read', 'modes', 'realTime'])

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
    confirm: z
      .literal(true)
      .optional()
      .describe('Needs a confirmation; its numbers come with the refusal of run.console.send'),
    refusal: z.object({ rule: z.string(), message: z.string() }).optional(),
  }),
  run(_doc, args, ctx) {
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
      effects: [...ownEffects(line, ctx.services.machine?.controllerSettings)],
      ...(consoleClasses(line).some((c) => !NO_CONFIRM.has(c)) ? { confirm: true as const } : {}),
    })
  },
})
