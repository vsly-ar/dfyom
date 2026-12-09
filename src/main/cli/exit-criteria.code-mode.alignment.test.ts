// @module-tag heavy
// alignment phase 1 (hardening DF78) through `dfyom mcp --tools code`, the default listing: one exit flow of the
// exit-criteria.code-mode*.test.ts family, a file each so the flows spread over the workers
// (proposal-test-tiers TT3); exit-criteria.code-mode.test.ts says how code mode makes its calls.
// Spec: docs/modes/alignment.md#implementation-slice-2, docs/architecture/llm-api.md#listings-tools-code-all
import { codeModeFlowSuite } from './exit-criteria.mcp.fixture'

codeModeFlowSuite('align')
