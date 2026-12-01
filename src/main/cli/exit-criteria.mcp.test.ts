// The v0.1 exit criteria headless, through MCP with the classic listing (`dfyom mcp --tools all`,
// every call a classic tool, until C5 decides its removal): an SDK client spawns `dfyom mcp` (the
// bundled CLI, temp data dir) over stdio and runs the exit-criteria flows
// (exit-criteria.mcp.fixture.ts): v0.1 (exit-criteria.fixture.ts: create → design → plan →
// toolpaths → export (golden gCode) → virtual run at `max` with tool changes and progress → save →
// close → reopen); v0.2 (exit-criteria.v02.fixture.ts: reference, three faces, a program per setup
// run in turn); v0.3 (exit-criteria.v03.fixture.ts: SVG shapes, Shape Editor commands, shape
// operations, two setups, the deviation check); v0.4 (exit-criteria.v04.fixture.ts: the enclosure
// lid with holes, Clones and countersink chamfers); alignment phase 1
// (exit-criteria.alignment.fixture.ts, DF78); split parts 4a (exit-criteria.split.fixture.ts,
// DF91); v0.4-llm-first (exit-criteria.llm-first.fixture.ts: the black-box test's enclosure base
// from its STL, toe clamps, the G-code oracle and the deviation check). The same flows in code
// mode: exit-criteria.code-mode.test.ts. Also checks the CI criterion.
// Spec: docs/plans/v0.1.md#exit-criteria, docs/plans/v0.2.md#exit-criteria,
// docs/plans/v0.3.md#exit-criteria, docs/plans/v0.4.md#exit-criteria,
// docs/plans/v0.4-llm-first.md#exit-criteria, docs/architecture/llm-api.md#testing,
// docs/conventions/testing.md#end-to-end
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { exitCriteriaSuites } from './exit-criteria.mcp.fixture'

exitCriteriaSuites('all')

describe('exit criteria: npm run check green in CI', () => {
  const root = resolve(import.meta.dirname, '../../..')
  it('CI runs npm run check, which runs these tests', () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
    expect(ci).toMatch(/^\s*-\s*run:\s*npm ci\s*$/m)
    expect(ci).toMatch(/^\s*-\s*run:\s*npm run check\s*$/m)
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }
    expect(pkg.scripts['check']).toMatch(/npm run typecheck && npm run lint && .*npm run test/)
    expect(pkg.scripts['test']).toBe('vitest run')
  })
})
