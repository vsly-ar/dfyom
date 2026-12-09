// @module-tag heavy
// The exit-criteria flows in code mode (`dfyom mcp --tools code`, the
// default listing): every call a code-mode script (`execute_read` for reads, `execute` otherwise)
// except what scripts may not do (machine and run commands and `job.resume`: listed classic tools;
// `confirm: true`: the `confirm` tool, C7 M1) and `job_wait`. Only listed tools are called, as a
// client like Claude Code would. This file: the v0.1 flow (it also runs in the classic listing and
// batch). The later flows (v0.2–v0.4, alignment, split parts, v0.4-llm-first; hardening DF434)
// run only here, in code mode, one file each so they spread over the workers
// (`exit-criteria.code-mode.<flow>.test.ts`, proposal-test-tiers TT3); docs naming
// `exit-criteria.code-mode.test.ts` mean the family. The X1 flow as a few real scripts is
// code-mode.mcp.test.ts.
// Spec: docs/plans/proposal-code-execution-mcp.md#migration-of-tests-and-exit-criteria,
// docs/architecture/llm-api.md#listings-tools-code-all
import { exitCriteriaSuites } from './exit-criteria.mcp.fixture'

exitCriteriaSuites('code')
