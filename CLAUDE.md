# CLAUDE.md

Guidance for AI agents working in this repo. Keep it short; link to docs instead of restating them.

## Start here

- Product & principles: `docs/vision.md`, `docs/principles.md`
- Docs index and status meanings: `docs/README.md`
- Source layout and process model: `docs/architecture/overview.md`

## Rules

- **Docs before code.** Before implementing anything, find or write its doc. Don't implement docs marked `stub`/`draft` without confirming with the user. Update docs in the same change as code (`docs/conventions/documentation.md`).
- **Link, don't copy** between docs; contracts live in code with comments pointing to the doc.
- **`src/core` stays headless** – no Electron/DOM/Node-only imports.
- **Error handling** (oxide.ts Result/Option, AppError, invariant models) is implemented in `src/shared/` and documented in `docs/conventions/error-handling/` (start at its README) – follow its rules for any fallible code.
- **Pre-alpha: no data migrations.** Don't bump `schemaVersion` or write migrations; incompatible data is reset after user confirmation ([migrations.md](docs/conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)). Only the developer ends this phase.
- **Plan feedback before building it.** User feedback gets an intake row and a stage first; only what the user calls urgent (blocks their current cutting) is fixed at once ([rule](docs/plans/hardening.md#feedback-rule)).
- Use industry-standard CNC terms; add new ones to `docs/glossary.md`.
- **Keep the current plan current.** `docs/plans/next.md` names the current plan and the order of stages; `docs/plans/hardening.md` lists the open items, one line each, details in `docs/plans/backlog/`. When work starts, finishes or uncovers a task/issue, update them in the same commit; a finished `DF` row moves to this month's log ([how](docs/plans/hardening.md#finish-a-row)). `docs/plans/archive/` is closed history; the `tools/list` log (A1) stays live in `docs/plans/v0.4-llm-first.md`.

## Commands

- `npm run check` – typecheck + lint + format check + tests; run before committing (CI runs it too, see `docs/conventions/testing.md`).
- `npm run queued -- <command>` – for every full suite (`npm run check`, `npm test`, `npm run e2e`) on a machine shared with other agents: waits its turn, blocks, prints a short result (`docs/conventions/testing.md#full-suites-one-at-a-time`).
- `npm run dev` / `npm run build`.
- Commits touching code run test tier T1 first via `.githooks/pre-commit` (bypass `--no-verify`). No commit changes the version, only a release does; other builds show their commit (`docs/conventions/versioning.md`). `npm run test:plan` lists the tiers a change needs (`docs/conventions/testing.md#when-each-tier-runs`).
