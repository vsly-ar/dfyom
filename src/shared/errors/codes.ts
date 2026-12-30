// Error code registry. Doc: docs/conventions/error-handling/app-error.md#error-code-registry
export type Severity = 'debug' | 'info' | 'warn' | 'error' | 'fatal'

export interface ErrorCodeInfo {
  /** Log level used when this error reaches a boundary handler. */
  readonly severity: Severity
  /**
   * Short, user-facing title: a label without a full stop, at most 40 characters (hardening
   * DF228 RL10: ErrorMessage shows it, the sentence behind its (i); docs/conventions/ui.md#errors).
   */
  readonly title: string
  /** Short, user-facing default text (UI may override per call site). */
  readonly userMessage: string
  /** May the same action succeed if simply retried? */
  readonly retryable: boolean
}

/** Single registry of error codes. Add new codes here; never invent codes inline. */
export const ERROR_CODES = {
  'model.invariant': {
    severity: 'warn',
    title: 'Invalid values',
    userMessage: 'Some values are not valid.',
    retryable: false,
  },
  // Quantity literals (task 2.1): docs/architecture/quantities.md#error-codes
  'quantity.syntax': {
    severity: 'warn',
    title: 'Unreadable value',
    userMessage: 'The value could not be read.',
    retryable: false,
  },
  'quantity.unit': {
    severity: 'warn',
    title: 'Unit does not fit',
    userMessage: 'The unit is unknown or does not fit this field.',
    retryable: false,
  },
  // Expressions (task 2.2): docs/architecture/quantities.md#error-codes
  'expression.reference': {
    severity: 'warn',
    title: 'Unknown name in formula',
    userMessage: 'The formula refers to an unknown value.',
    retryable: false,
  },
  'expression.cycle': {
    severity: 'warn',
    title: 'Formula loop',
    userMessage: 'The formulas refer to each other in a loop.',
    retryable: false,
  },
  'expression.dimension': {
    severity: 'warn',
    title: 'Units do not fit',
    userMessage: 'The units in the formula do not fit together or this field.',
    retryable: false,
  },
  'expression.domain': {
    severity: 'warn',
    title: 'Division by zero',
    userMessage: 'The formula divides by zero.',
    retryable: false,
  },
  'input.malformed': {
    severity: 'warn',
    title: 'Unexpected format',
    userMessage: 'The data has an unexpected format.',
    retryable: false,
  },
  // docs/architecture/persistence.md#open: refused, never reset
  'persist.newer': {
    severity: 'warn',
    title: 'Made by a newer DFYOM',
    userMessage:
      'This was made by a newer version of DFYOM. Open it with that version; nothing in it was changed.',
    retryable: false,
  },
  'persist.migration': {
    severity: 'error',
    title: 'File not upgraded',
    userMessage: 'This file could not be upgraded to the current version.',
    retryable: false,
  },
  'persist.io': {
    severity: 'error',
    title: 'File error',
    userMessage: 'The file could not be read or written.',
    retryable: true,
  },
  // docs/architecture/persistence.md#save: a save asks before it replaces another program's version
  'persist.changed': {
    severity: 'warn',
    title: 'File changed on disk',
    userMessage:
      'The project file changed on disk since it was opened or last saved. It was not replaced.',
    retryable: false,
  },
  // Persistence (task 3.1): docs/architecture/persistence.md#error-codes
  'persist.locked': {
    severity: 'warn',
    title: 'Open elsewhere',
    userMessage: 'This project is open in another DFYOM window or instance.',
    retryable: true,
  },
  'persist.verify': {
    severity: 'error',
    title: 'Save not verified',
    userMessage: 'The saved file could not be verified; the previous file was kept.',
    retryable: true,
  },
  // Agent API (task 3.10): docs/architecture/llm-api.md#app-scope-and-project-scope
  'persist.recovery': {
    severity: 'info',
    title: 'Unsaved changes found',
    userMessage:
      'This project has unsaved changes from an earlier session. Restore or discard them first.',
    retryable: false,
  },
  'op.aborted': {
    severity: 'info',
    title: 'Cancelled',
    userMessage: 'The operation was cancelled.',
    retryable: true,
  },
  // Jobs (hardening DF82): docs/architecture/commands.md#pausing-a-job
  'job.notPausable': {
    severity: 'info',
    title: 'Cannot pause',
    userMessage: 'This job cannot be paused; stop it instead.',
    retryable: false,
  },
  // Workers (task 2.9): docs/architecture/workers.md#worker-death-timeouts-and-restart
  'op.timeout': {
    severity: 'warn',
    title: 'Took too long',
    userMessage: 'The computation took too long and was stopped.',
    retryable: false,
  },
  // Command layer: docs/architecture/commands.md#dispatcher-pipeline
  'command.unknown': {
    severity: 'warn',
    title: 'Unknown command',
    userMessage: 'This command does not exist.',
    retryable: false,
  },
  'command.conflict': {
    severity: 'info',
    title: 'Project changed',
    userMessage: 'The project changed in the meantime. Please try again.',
    retryable: true,
  },
  'permission.denied': {
    severity: 'warn',
    title: 'Not allowed',
    userMessage: 'This action is not allowed.',
    retryable: false,
  },
  'external.failure': {
    severity: 'error',
    title: 'Component failed',
    userMessage: 'An external component failed.',
    retryable: true,
  },
  // Geometry evaluation (task 2.6): docs/architecture/geometry.md#evaluation-checks
  'geometry.evaluation': {
    severity: 'error',
    title: 'Geometry failed',
    userMessage: 'The part geometry could not be computed. This is a bug.',
    retryable: false,
  },
  // PF9: a compare with nothing to compare (docs/modes/reference-tools.md#implementation-p4)
  'reference.unmeasured': {
    severity: 'error',
    title: 'Model not measured',
    userMessage:
      'The model could not be measured: it has holes or no volume, or lies outside the stock. Check where it lies, or repair it and import it again.',
    retryable: false,
  },
  // Design (task 2.5): docs/modes/design.md#commands-and-queries-v01
  'design.referenced': {
    severity: 'warn',
    title: 'Used by later operations',
    userMessage: 'Later operations refer to this operation. Change or remove them first.',
    retryable: false,
  },
  // Features (v0.4 F1): docs/modes/features.md#expansion-and-owned-operations (A4, A5)
  'design.featureOwned': {
    severity: 'warn',
    title: 'Part of a feature',
    userMessage: 'This operation belongs to a feature. Edit, move or remove the feature instead.',
    retryable: false,
  },
  // Machine connection (task 3.8): docs/architecture/grbl.md#transport-and-sender
  'machine.connection': {
    severity: 'error',
    title: 'Connection lost',
    userMessage: 'The connection to the machine is closed or lost.',
    retryable: true,
  },
  // DF87: a banner DFYOM did not cause (docs/modes/run.md#5-watchdogs): the link still works
  'machine.reset': {
    severity: 'error',
    title: 'Controller restarted',
    userMessage:
      'The controller restarted by itself (it was not disconnected). Home the machine again before a run.',
    retryable: true,
  },
  // Run mode (task 3.9): docs/modes/run-v0.1.md#stop-errors-and-alarms
  'machine.error': {
    severity: 'warn',
    title: 'Line rejected',
    userMessage: 'The machine rejected a line of the program; the run was stopped.',
    retryable: false,
  },
  'machine.alarm': {
    severity: 'warn',
    title: 'Alarm',
    userMessage: 'The machine raised an alarm and stopped.',
    retryable: false,
  },
  'run.notConnected': {
    severity: 'info',
    title: 'Not connected',
    userMessage: 'Connect to a machine first.',
    retryable: false,
  },
  'run.busy': {
    severity: 'info',
    title: 'Machine busy',
    userMessage: 'The machine is busy with another connection or run.',
    retryable: true,
  },
  'run.state': {
    severity: 'info',
    title: 'Not possible now',
    userMessage: "This is not possible in the machine's current state.",
    retryable: true,
  },
  // Hardening DF227 SM7: docs/modes/run-simulation.md#agent-api
  'run.notSimulating': {
    severity: 'info',
    title: 'No simulation',
    userMessage: 'Start a simulation with a plan first.',
    retryable: false,
  },
  'run.program': {
    severity: 'error',
    title: 'Lines not sendable',
    userMessage: 'The program contains lines the machine cannot receive.',
    retryable: false,
  },
  // DF1229: docs/modes/run-laser.md#program-check
  'run.noLaser': {
    severity: 'warn',
    title: 'No laser on this machine',
    userMessage:
      'The program uses a laser and the connected machine has none. Add the laser to this machine in the Library, then try again.',
    retryable: true,
  },
  'run.laserDiffers': {
    severity: 'warn',
    title: 'Laser differs from the plan',
    userMessage:
      "The connected machine's laser has another power range, offset, focus or air than the plan was made with. Update the machine in Plan, then try again.",
    retryable: true,
  },
  // Hardening DF33: docs/modes/run.md#machine-coordinates-and-the-homing-corner-df33
  'run.travel': {
    severity: 'warn',
    title: 'Past the travel',
    userMessage: 'The move would leave the machine travel (soft limits).',
    retryable: false,
  },
  'run.softLimit': {
    severity: 'warn',
    title: 'Program past the travel',
    userMessage:
      'The program would leave the machine travel at the current work zero. Move the work zero.',
    retryable: false,
  },
  // v0.5 RV10: docs/modes/run-surface.md#refusals
  'run.surfaceMap': {
    severity: 'warn',
    title: 'Surface map not usable',
    userMessage: 'The surface map cannot be followed for this program.',
    retryable: false,
  },
  // DF234 LZ3: docs/modes/run-laser.md#the-switch
  'run.settings': {
    severity: 'error',
    title: 'Laser mode not switched',
    userMessage:
      'The controller did not take the settings for the head change; the run was stopped.',
    retryable: false,
  },
  // docs/modes/run-air-pass.md#implementation-ap1
  'run.airPass': {
    severity: 'warn',
    title: 'Air pass not possible',
    userMessage: 'The air pass cannot run with this lift.',
    retryable: false,
  },
  // Plans (task 2.13): docs/modes/plan-v0.1.md#commands-and-queries-v01
  'plan.status': {
    severity: 'warn',
    title: 'Not possible in this status',
    userMessage: "This is not possible in the plan's current status.",
    retryable: false,
  },
  'plan.order': {
    severity: 'warn',
    title: 'Order not possible',
    userMessage: 'An operation would come before the operation whose surface it starts from.',
    retryable: false,
  },
  // Several setups (v0.2 task E1): docs/modes/plan-v0.2.md#merge-split-reorder
  'plan.setup': {
    severity: 'warn',
    title: 'Setups not joinable',
    userMessage:
      'Setups of different face directions cannot be joined, and a plan with several setups is not exported as one program.',
    retryable: false,
  },
  // Alignment phase 1 (DF78): docs/modes/alignment.md#commands
  'plan.alignment': {
    severity: 'warn',
    title: 'Alignment not possible',
    userMessage: 'This alignment point or work zero cannot be used here.',
    retryable: false,
  },
  // Alignment aids (DF78 slice 2): docs/modes/alignment.md#alignment-aids
  'plan.aid': {
    severity: 'warn',
    title: 'Aid not possible',
    userMessage: 'This alignment aid cannot be placed or cut like this.',
    retryable: false,
  },
  // Persisted passes (Plan workbench PW4): docs/plans/proposal-plan-workbench.md#implementation-pw4
  'plan.pass': {
    severity: 'warn',
    title: 'Pass not changeable',
    userMessage: 'This pass cannot be changed like this.',
    retryable: false,
  },
  // A plan that no longer fits the current schema (pre-alpha, PW4 scoped reset):
  // docs/architecture/persistence.md#open
  'plan.incompatible': {
    severity: 'warn',
    title: 'Plan from an earlier version',
    userMessage: 'A plan was saved by an earlier version: reset it to open the project.',
    retryable: false,
  },
  // Tiling (DF184): docs/modes/tiling.md#agent-api
  'plan.tiling': {
    severity: 'warn',
    title: 'Tiling not possible',
    userMessage: 'This setup cannot be tiled like this.',
    retryable: false,
  },
  // Plan mode (task 2.10): docs/modes/plan-v0.1.md#toolpath-generators-task-210
  'plan.check': {
    severity: 'warn',
    // the reason is the error's own message: `errorSentence` (DF1647)
    title: 'Plan check failed',
    userMessage: 'A check of the plan failed. Its errors are listed in Plan.',
    retryable: false,
  },
  // Automatic workholding arrangement (v0.4-llm-first W6): docs/modes/workholding.md#automatic-arrangement-w6
  'plan.workholding': {
    severity: 'warn',
    title: 'Clamps not arranged',
    userMessage:
      'The clamps cannot be arranged automatically here: place them by hand or hold the stock another way.',
    retryable: false,
  },
  // Safe links (hardening DF64): docs/modes/safe-links.md#verification-on-the-virtual-machine
  'plan.links.collision': {
    severity: 'error',
    title: 'Unsafe move between operations',
    userMessage:
      'A move between operations is not safe. This is a bug: set Retraction to Full, export again and report it.',
    retryable: false,
  },
  // Material-aware travel (hardening DF225 T1): docs/modes/safe-links.md#material-check-df224
  'plan.travel.collision': {
    severity: 'error',
    title: 'Move through material',
    userMessage:
      'A move between cuts would pass through or too close to material that is still there. Regenerate, or check the setups before this one.',
    retryable: false,
  },
  // docs/architecture/stock-model.md#overcut-check
  'plan.overcut': {
    severity: 'warn',
    title: 'Cuts into the part',
    userMessage:
      'This program cuts away material the design keeps, or could not be compared with the design.',
    retryable: false,
  },
  // Post-processor (task 2.11): docs/architecture/grbl.md#export-checks
  'post.noMachine': {
    severity: 'warn',
    title: 'No machine',
    userMessage: 'Choose a machine for this plan before exporting gCode.',
    retryable: false,
  },
  // Code mode (DF186): docs/architecture/llm-api.md#script-results-and-errors
  'script.syntax': {
    severity: 'info',
    title: 'Script syntax error',
    userMessage: 'The script does not parse.',
    retryable: false,
  },
  'script.runtime': {
    severity: 'info',
    title: 'Script error',
    userMessage: 'The script threw an error.',
    retryable: false,
  },
  'script.limit': {
    severity: 'warn',
    title: 'Script limit reached',
    userMessage: 'The script went over a sandbox limit and was stopped.',
    retryable: false,
  },
  'script.busy': {
    severity: 'info',
    title: 'Too many scripts',
    userMessage: 'Too many scripts are running; wait for one to finish.',
    retryable: true,
  },
  'internal.unexpected': {
    severity: 'error',
    title: 'Unexpected error',
    userMessage: 'Something went wrong. This is a bug.',
    retryable: false,
  },
} as const satisfies Record<string, ErrorCodeInfo>

export type ErrorCode = keyof typeof ERROR_CODES
