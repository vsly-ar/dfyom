# Versioning

Status: implemented · Decision: [ADR 0025](../decisions/0025-version-only-at-a-release.md)

The app version (`package.json` `version`) **changes only at a release**. Every other build shows the commit it was built from.

## What a build shows

| Build                                                              | Shows                      |
| ------------------------------------------------------------------ | -------------------------- |
| Release: tag `v<version>` on the commit, or `DFYOM_RELEASE=1` set  | `0.7.0`                    |
| Any other commit                                                   | `0.7.0+106296b5a`          |
| A checkout with uncommitted or untracked files, release tag or not | `0.7.0+106296b5a.modified` |
| `npm run dev` (the sources change while the app runs)              | `0.7.0+106296b5a.dev`      |
| No git checkout (a source archive) and no `DFYOM_RELEASE=1`        | `0.7.0+unknown`            |

- **Where it comes from:** [`scripts/build-version.ts`](../../scripts/build-version.ts) works it out when `electron-vite` builds; `APP_VERSION` ([`src/shared/app-version.ts`](../../src/shared/app-version.ts)) carries it. Read `APP_VERSION`, never `package.json` or `app.getVersion()` (hardening DF438).
- **Where it shows:** window title, [Settings](ui.md#settings), [About DFYOM](ui.md#about-dfyom-df960), the logs' `app` field, `dfyom --version`, the MCP server's version, the `Generator:` line of a program and the manifest of a saved project. macOS' Get Info shows `package.json`'s number alone.
- **It is a label.** Nothing decides by comparing it: files are read by their `schemaVersion` ([migrations.md](error-handling/migrations.md)). Code that ever has to compare must ignore what follows the `+`, as semver does.
- Unit tests and their bundles are not built by `electron-vite`, so they see `package.json`'s number alone.

## Making a release

1. On a clean `main`: `npm version <x.y.z> --no-git-tag-version`, commit `package.json` and `package-lock.json`.
2. Tag that commit `v<x.y.z>`, then build ([packaging.md](packaging.md)).

Major stays 0 until the developer ends pre-alpha. Until 0.7.0 is released the number stays at 0.6.212, the last one of the [automatic bump](../decisions/0003-automatic-version-bump.md).
