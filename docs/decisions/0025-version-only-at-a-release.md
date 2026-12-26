# 0025 – The version changes only at a release; other builds show their commit

Status: accepted · Date: 2026-12-26 · Supersedes: [ADR 0003](0003-automatic-version-bump.md) · Plan: [alpha.md stage 0](../plans/alpha.md#stage-0--groundwork) (DP3, DU11)

## Context

[ADR 0003](0003-automatic-version-bump.md) raised the patch number on every commit with app code. With several branches in work, nearly every merge conflicted in the version files, and the number said nothing about a release. Without it, builds between two releases would all carry the same number in About, the logs and the program headers.

## Decision

1. No commit changes the version; a release does.
2. A build shows what it was built from: the version alone for a release, else the version and the short commit id, marked when the checkout had uncommitted changes.
3. The commit follows a `+`, semver's build metadata: comparisons of versions ignore it, and a gCode comment keeps the characters.

## Consequences

- Merges no longer touch `package.json` for the version.
- Format, use and the release rule: [conventions/versioning.md](../conventions/versioning.md).
