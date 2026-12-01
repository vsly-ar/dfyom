// The exit-criteria flows of exit-criteria.mcp.test.ts in code mode (`dfyom mcp --tools code`, the
// default listing): every call a code-mode script (`execute_read` for reads, `execute` otherwise)
// except what scripts may not do (machine and run commands, `job.resume`, `confirm: true`) and
// `job_wait`, which stay classic tools. Same goldens and numbers as the classic listing; the X1
// flow as a few real scripts is code-mode.mcp.test.ts.
// Spec: docs/plans/proposal-code-execution-mcp.md#migration-of-tests-and-exit-criteria,
// docs/architecture/llm-api.md#listings-tools-code-all
import { exitCriteriaSuites } from './exit-criteria.mcp.fixture'

exitCriteriaSuites('code')
