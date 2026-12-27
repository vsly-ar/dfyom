/**
 * Project-level commands. Doc: docs/architecture/persistence.md#save; project settings (DF248):
 * docs/modes/cut-state.md#mark-as-cut-after-a-run-df248
 */
import { z } from 'zod'
import { fail, Ok } from '../../shared/result'
import { defineCommand } from '../commands/define'
import { ProjectSettingsSchema } from './document'
import { isProjectFileName } from './storage'

const SaveOutcomeSchema = z.object({
  filePath: z.string(),
  revision: z.number().int(),
  savedAt: z.string(),
  sha256: z.string(),
  warnings: z.array(z.string()),
})

/** Effect command: holds the project queue, so the save sees one stable revision. */
export const projectSave = defineCommand({
  kind: 'effect',
  name: 'project.save',
  summary: 'Save the project to its file, or another (Save As).',
  title: (a) => (a.target === undefined ? 'Save' : 'Save as'),
  machine: false,
  // apply first: docs/architecture/apply.md#implicit-apply
  applyFirst: true,
  args: z.object({
    target: z
      .string()
      .min(1)
      .refine(isProjectFileName, 'must be a .dfyom file')
      .optional()
      .describe('Save As: absolute path'),
    confirm: z.boolean().default(false).describe('replace another existing file'),
    replaceChanged: z.boolean().optional().describe('replace after persist.changed'),
  }),
  result: SaveOutcomeSchema,
  async run(doc, args, ctx) {
    const session = ctx.services.project
    if (session === undefined)
      return fail('internal.unexpected', 'no project storage service', { where: 'project.save' })
    if (args.target === undefined && session.filePath === null)
      return fail('input.malformed', 'an untitled project needs a target file', {
        where: 'project.save',
        issues: [
          { path: ['target'], rule: 'required', message: 'choose a file for the new project' },
        ],
      })
    const { target, confirm, replaceChanged } = args
    return session.save(doc, {
      confirm,
      ...(replaceChanged === true ? { replaceChanged } : {}),
      ...(target === undefined ? {} : { target }),
    })
  },
})

/**
 * Hardening DF248: changes the project settings (one undo step); a field given replaces its
 * value, `null` clears it back to the default. UI first (Project settings): not an agent tool
 * (tools/list budget, v0.5 Q229).
 */
export const projectSettingsUpdate = defineCommand({
  kind: 'document',
  name: 'project.settings.update',
  summary: 'Change the project settings.',
  title: () => 'Project settings',
  machine: false,
  agentTool: false,
  args: z.object({
    markCutAfterRun: z.boolean().nullable().optional(),
  }),
  result: ProjectSettingsSchema,
  run(draft, args) {
    const next = { ...draft.settings }
    if (args.markCutAfterRun === null) delete next.markCutAfterRun
    else if (args.markCutAfterRun !== undefined) next.markCutAfterRun = args.markCutAfterRun
    if (Object.keys(next).length === 0) delete draft.settings
    else draft.settings = next
    return Ok({ ...next })
  },
})
