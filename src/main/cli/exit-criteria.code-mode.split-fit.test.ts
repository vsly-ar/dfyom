// @module-tag heavy
// split parts 4a–4e (hardening DF91), the enclosure to fit a library board (4c), through `dfyom mcp --tools code`, the default listing:
// one exit flow of the
// exit-criteria.code-mode*.test.ts family, a file each so the flows spread over the workers
// (proposal-test-tiers TT3; the split flow a file per part since hardening DF626: .split, .split-fit,
// .split-panel, .split-shelf-table); exit-criteria.code-mode.test.ts says how code mode makes its
// calls.
// Spec: docs/modes/split-parts.md#slices, docs/architecture/llm-api.md#listings-tools-code-all
import { codeModeFlowSuite } from './exit-criteria.mcp.fixture'

codeModeFlowSuite('split-fit')
