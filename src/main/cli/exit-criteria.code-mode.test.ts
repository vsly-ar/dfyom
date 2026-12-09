// @module-tag heavy
// The exit-criteria flows in code mode (`dfyom mcp --tools code`, the
// default listing): every call a code-mode script (`execute_read` for reads, `execute` otherwise)
// except what scripts may not do (machine and run commands and `job.resume`: listed classic tools;
// `confirm: true`: the `confirm` tool, C7 M1) and `job_wait`. Only listed tools are called, as a
// client like Claude Code would. The only run of the later flows (v0.2–v0.4, alignment, split
// parts, v0.4-llm-first; hardening DF434); the v0.1 flow also runs in the classic listing and
// batch. The X1 flow as a few real scripts is code-mode.mcp.test.ts.
// Spec: docs/plans/proposal-code-execution-mcp.md#migration-of-tests-and-exit-criteria,
// docs/architecture/llm-api.md#listings-tools-code-all
import { exitCriteriaSuites } from './exit-criteria.mcp.fixture'

exitCriteriaSuites('code')
