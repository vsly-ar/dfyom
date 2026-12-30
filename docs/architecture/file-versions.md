# File versions: content this app does not know

Status: implemented (the version number itself stays as it was while the pre-alpha exception holds) · Decided: [alpha plan](../plans/alpha.md#stage-4--file-rules-and-ids), stage 4 item 1 (A1, A2, EX1, DIR13) · Files: [persistence.md](persistence.md), [library.md](library.md#storage) · Upgrading old files: [migrations.md](../conventions/error-handling/migrations.md)

**The rule.** A file that holds something this app does not know was made by a newer app. It is refused whole with `persist.newer`: nothing of it is dropped, it is never offered for discarding or resetting, and the file stays byte for byte as it was. Reading it without the unknown part would cut without it, and the next save would delete it.

## What counts as unknown

| Unknown (`persist.newer`)                                                                                          | Malformed (`input.malformed`, as before)                    |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| A field the record's schema does not list, at any depth                                                            | A missing field                                             |
| A value outside a closed list (enum, literal) that has the type of the listed ones, e.g. a stock `shape`           | A value of another type, e.g. a number where a text belongs |
| A kind with no schema: operation, feature, tool, pass, library item                                                | A number out of range, a text that does not match           |
| A document in the archive that the manifest lists and this app has no place for (`<folder>/<id>.json`, `assets/…`) | A file the manifest does not list, an unsafe path           |

- **Unknown wins.** A file with both is newer: the malformed part may be the newer app's too, and a reset would delete the rest.
- **A choice between forms without a kind** (a zod union, e.g. a depth as one length or as start and end) is unknown when one form fits but for unknown content, when only one form has the right fields and there is unknown content in them, or when a field belongs to none of the forms.
- **What the app cannot see:** a known field with a new meaning, a wider range, a new type for an old field. For these the version number has to rise.

## How it is read

Schemas are written as before (`z.object`); command arguments and agent replies keep using them as they are. Files are read with [`readKnown`](../../src/shared/known.ts), which derives a strict copy of the schema once (every object refuses unlisted fields) and sorts the issues by the table above. So a new schema is strict in files without further work, and the size of the agent tool list does not change. A kind of schema the copy cannot follow (`z.unknown`, `z.lazy`, …) throws at the first read, so a test fails.

- Parts of a schema that are open on purpose are marked `openRecord(schema)`, and what they hold is checked on its own: a feature by its kind's schema (`FeatureKindSpec.schema`), an import's stored read options by `ReadOptionsSchema` or `ReferenceReadOptionsSchema` ([`later.ts`](../../src/core/project/later.ts)), in a part and in a plan's design copies.
- A closed list written as a `refine` (it keeps the tool list small) gives `params: { oneOf }`, so that its issue counts as an unknown value.
- **Fields that are gone.** Removing a field from a schema makes every file that still has it "newer". So a removed field is listed in `RETIRED` (`src/core/project/retired.ts`) with its path and is dropped on reading, as it always was. The list was filled on 2026-12-27 from three sources, because a schema alone does not show everything a build wrote:
  - the schemas of **every commit** of the repository (1974) compared with today's, feature kinds and import options included: fields, closed lists and kinds. The first 8 commits have no project file yet. No closed-list value and no feature kind was ever removed;
  - project and library documents written by old builds' own tests, read by today's code;
  - what today's code writes without its schema (run journal, spindle and head records), checked strictly over the tests of Run and of the persistence layer.

## Strict where

| Document                                                                                   | Unknown content                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project file: manifest, `project.json`, parts, plans, snapshots, references, shared stocks | Refused whole, a plan's too: no reset of single plans while anything in the file is unknown                                                                                                    |
| Working folder (unsaved changes): `work/`                                                  | Neither restored nor discarded; not listed as recoverable (logged). Opening its project file says `persist.newer`                                                                              |
| Its `state.json`                                                                           | The folder is left alone; the project file opens in a folder of its own (`<id>~2`), as for any `state.json` that cannot be read                                                                |
| Library item (stock, tool, machine, workholding, cutting preset)                           | That item does not load and is listed as made by a newer version; not updated, not removed, also not on request. The others load                                                               |
| `library.json`                                                                             | The library is refused                                                                                                                                                                         |
| Records of runs: `run-journal.json`, `head-restore.json`, `settings-restore.json`          | Not used, [kept beside](persistence.md#files-that-cannot-be-read) under another name, and the user is told                                                                                     |
| `spindle-tool.json`                                                                        | Not used: the next run waits at its first tool. Another copy's record is read for its `use` only ([run.md](../modes/run.md#two-copies-of-the-app-df1536)), which a newer copy may have written |
| `cut-ledger.json`                                                                          | Not used: nothing is known of the clamped piece, so a start asks ([run-operations.md](../modes/run-operations.md#what-else-ran-df1692))                                                        |
| `settings.json`                                                                            | Its [own rule](persistence.md#files-that-cannot-be-read): a bad value costs only itself. An unknown setting is ignored and gone with the next change                                           |
| `app-state.json`, locks, instance records, caches                                          | Not strict: nothing the user would miss                                                                                                                                                        |

## The version number

`schemaVersion` is one integer per document kind (project, library). It says which app can read the file, not which app wrote it.

- **It rises with every change of the persisted shape or meaning, additions included**, once per release at most: files written between two releases are the developer's own.
- A higher number is refused before anything else is judged, so the text can name the version that saved the file.
- The strict reader covers an addition whose number was forgotten; the number covers what the reader cannot see.
- While the [pre-alpha exception](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet) holds, the number stays and there are no migration steps.

## What agents and the CLI see

- `project.open`, `library.<kind>.get` and the errors of `library.<kind>.list` answer `persist.newer`. Its issues name each unknown place, e.g. `parts.part1.operations.0.finish` with rule `unknownField` or `unknownValue` (the first 20).
- `project.open { reset: true }` answers the same and changes nothing. `project.recovery.resolve` neither restores nor discards such a project. `library.<kind>.remove` refuses such an item.
- The CLI ends with the code it has for `persist.newer` ([`exit-codes.ts`](../../src/core/agent/exit-codes.ts)).
- Command arguments keep their own rules ([llm-api.md](llm-api.md#a5-unknown-arguments-and-projectclose)).

## Tests

[`later.test.ts`](../../src/core/project/later.test.ts) walks the schemas ([`known.testing.ts`](../../src/shared/known.testing.ts)): one document per place with an unknown field, value or kind there, each refused as newer. A new field or kind is covered without a new test.

## Adding to a format

1. Add the field, value or kind to the schema. Older files must read as before: make a field optional and say what its absence means.
2. Raise `schemaVersion` with the release (after the pre-alpha exception).
3. Removing or renaming: list the old field in `RETIRED`, or write a migration step.
