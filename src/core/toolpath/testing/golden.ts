/**
 * A toolpath's golden files (tests only): the moves (`render`, `name.txt`) and, beside them, the
 * role of every move (`renderRoles`, `name.roles.txt`, DF225 R1), after the role oracle passed.
 * Doc: docs/modes/plan-v0.1.md#move-roles
 */
import { expect } from 'vitest'
import type { Toolpath } from '../model'
import { render, renderRoles } from './oracles'
import { roleViolations } from './rules'

/** `file` ends in `.txt`, relative to the calling test file. */
export async function expectToolpathGolden(tps: Toolpath | readonly Toolpath[], file: string) {
  const all: readonly Toolpath[] = Array.isArray(tps) ? tps : [tps as Toolpath]
  for (const tp of all) expect(roleViolations(tp)).toEqual([])
  await expect(all.map(render).join('\n')).toMatchFileSnapshot(file)
  await expect(all.map(renderRoles).join('\n')).toMatchFileSnapshot(
    file.replace(/\.txt$/, '.roles.txt'),
  )
}
