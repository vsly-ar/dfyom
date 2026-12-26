// @module-tag heavy
// The v0.1 exit criteria headless, through MCP with the classic listing (`dfyom mcp --tools all`,
// every call a classic tool, until C5 decides its removal): an SDK client spawns `dfyom mcp` (the
// bundled CLI, temp data dir) over stdio and runs the v0.1 flow (exit-criteria.fixture.ts: create
// → design → plan → toolpaths → export (golden gCode) → virtual run at `max` with tool changes and
// progress → save → close → reopen), and checks that the listing has every tool the later flows
// call. The later flows (v0.2 exit-criteria.v02.fixture.ts, v0.3 exit-criteria.v03.fixture.ts,
// v0.4 exit-criteria.v04.fixture.ts, alignment phase 1 exit-criteria.alignment.fixture.ts (DF78),
// split parts 4a exit-criteria.split.fixture.ts (DF91), v0.4-llm-first
// exit-criteria.llm-first.fixture.ts) run once, in code mode: exit-criteria.code-mode*.test.ts
// (exit-criteria.mcp.fixture.ts, hardening DF434). Also checks the CI criterion.
// Spec: docs/plans/archive/v0.1.md#exit-criteria, docs/plans/archive/v0.2.md#exit-criteria,
// docs/plans/archive/v0.3.md#exit-criteria, docs/plans/archive/v0.4.md#exit-criteria,
// docs/plans/v0.4-llm-first.md#exit-criteria, docs/architecture/llm-api.md#testing,
// docs/conventions/testing.md#end-to-end
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { exitCriteriaSuites } from './exit-criteria.mcp.fixture'

exitCriteriaSuites('all')

describe('exit criteria: npm run check green in CI', () => {
  const root = resolve(import.meta.dirname, '../../..')
  it("CI runs npm run check's gates, the tests among them", () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
    expect(ci).toMatch(/^\s*-\s*run:\s*npm ci\s*$/m)
    // CI splits `check` over jobs (docs/conventions/testing.md#ci): every step but the tests in
    // `static`, the tests (`npm test`) in shards joined by `merge`, which runs the skip guard.
    expect(ci).toMatch(/^\s*-\s*run:\s*node scripts\/check\.mjs --skip test\s*$/m)
    expect(ci).toMatch(/^\s*-\s*run:\s*npm test -- --shard=\$\{\{ matrix\.shard \}\}\//m)
    expect(ci).toMatch(/^\s*-\s*run:\s*npx vitest run --merge-reports\s*$/m)
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }
    // `check` runs its steps through scripts/check.mjs (in parallel, docs/conventions/testing.md#commands).
    expect(pkg.scripts['check']).toBe('node scripts/check.mjs')
    const check = readFileSync(join(root, 'scripts/check.mjs'), 'utf8')
    expect(check).toMatch(/^export const STEPS = \['test', 'typecheck', 'lint', 'format:check'\]$/m)
    expect(pkg.scripts['test']).toBe('vitest run')
  })
})
