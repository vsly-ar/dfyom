// @module-tag heavy
// The code-mode API's index.d.ts compiles with tsc (strict), and a script against it type-checks.
// In src/main: it spawns tsc. Spec: docs/architecture/llm-api.md#the-generated-api
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildApi } from '../../core/agent/api'
import { SESSION_TOOLS } from '../../core/agent/session'
import { buildAgentTools } from '../../core/agent/tools'
import { createAppScopeRegistry, createProjectRegistry } from '../../core/commands/registry'
import { expectOk } from '../../shared/testing/result'

const api = buildApi(
  expectOk(
    buildAgentTools(
      { app: expectOk(createAppScopeRegistry()), project: expectOk(createProjectRegistry()) },
      SESSION_TOOLS,
    ),
  ),
)

describe('generated API types', () => {
  it('index.d.ts compiles with tsc (strict)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dfyom-api-'))
    try {
      writeFileSync(join(dir, 'index.d.ts'), api.index)
      // a script against the API type-checks too
      writeFileSync(
        join(dir, 'script.ts'),
        [
          'async function main() {',
          "  const p = await dfyom.project.create({ name: 'x', unitSystem: 'mm' })",
          '  const k: string = p.key',
          "  const r = await dfyom.design.pocket.add({ partId: 'a', depth: '2', shape: { kind: 'circle', center: ['1', '2'], diameter: '6' } })",
          '  const id: string = r.operationId',
          "  await dfyom.job.wait({ jobId: 'j', timeoutSeconds: 10 })",
          "  dfyom.progress(1, 2, 'x')",
          '  try { await dfyom.design.part.get({ partId: k + id }) } catch (e) { if (e instanceof DfyomError) console.log(e.code) }',
          '}',
          'void main',
          '',
        ].join('\n'),
      )
      writeFileSync(
        join(dir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            lib: ['es2022'],
            types: [],
            target: 'es2022',
          },
          files: ['index.d.ts', 'script.ts'],
        }),
      )
      const tsc = resolve(import.meta.dirname, '../../../node_modules/typescript7/bin/tsc')
      const r = spawnSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.json')], {
        encoding: 'utf8',
      })
      expect(r.stdout + r.stderr).toBe('')
      expect(r.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
