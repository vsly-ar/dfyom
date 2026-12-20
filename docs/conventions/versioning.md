# Versioning

Status: implemented · Decision: [ADR 0003](../decisions/0003-automatic-version-bump.md)

The app version (`package.json` `version`) **bumps its patch number automatically on every commit that changes app code**.

## How

- Git hook: `.githooks/pre-commit` → `scripts/bump-version.mjs` (rules live in that file: `APP_CODE_PATTERNS` and ignored patterns). The same hook first runs test tier T1 when the staged files touch code ([testing.md](testing.md#when-each-tier-runs)); the bump comes after it, so a failing T1 leaves the version alone.
- Hooks are activated by `npm install` (the `prepare` script sets `git config core.hooksPath .githooks`).
- When staged files match, the script bumps the patch version in `package.json` and `package-lock.json` and stages both.
- Docs, tests, markdown and tooling-only commits do not bump.

## Notes

- **Minor bumps when a stage starts** (user, 2026-12-19): when a new stage of [next.md](../plans/next.md) starts, the minor goes up by one in the commit that starts it (`npm version 0.N.0 --no-git-tag-version`); stage 7 (Stock and part) → 0.6.0, set on 2026-12-19 from 0.5.553 after PF0–PF4 had already merged, so 0.5.544–0.5.553 already hold stage 7's first slices. This replaces the rule below for the stages of next.md.
- **Minor = last closed milestone** (D31, 2026-11-22, for the closed `v0.N.md` milestones): when a milestone `docs/plans/v0.N.md` closes, set the version to `0.N.0` in the closing commit (`npm version 0.N.0 --no-git-tag-version`), then reinstall the local app ([packaging.md](packaging.md)). Patches keep bumping automatically in between. v0.1–v0.5 are closed (v0.5 on 2026-11-28 → 0.5.0), so the line is `0.5.x` until the next milestone closes (the bump to 0.4.0 was missed when v0.4 closed on 2026-11-22; set on 2026-11-24 from 0.3.115, so 0.3.101–0.3.115 already contain v0.4 and the hardening work after it). Major stays 0 until the developer ends pre-alpha.
- If `package.json`/`package-lock.json` have **unstaged** changes, the hook aborts rather than staging them silently.
- Escape hatch: `SKIP_VERSION_BUMP=1 git commit …` (e.g. for `--amend` of an already-bumped commit). `git commit --no-verify` skips the whole hook, the bump included.
- A clean `git merge` runs no `pre-commit` hook, so it does not bump; a merge committed after resolving conflicts does.
- **Where the app reads it:** main uses `APP_VERSION` (`src/main/version.ts`, bundled from `package.json`) for the window title, the logs, the CLI and the gCode header, the preload script the same `version` for the Settings dialog (DF962) and [About DFYOM](ui.md#about-dfyom-df960), never `app.getVersion()`: run from the built file (`electron out/main/index.js`, as e2e does) that answers Electron's own version on macOS and `0.0` on Linux (hardening DF438).
