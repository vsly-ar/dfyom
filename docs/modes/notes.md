# Notes on operations, features, passes and setups (DF1533)

Status: implemented (DF1533, 2026-12-27) · Design: [design.md](design.md) · Plan: [plan-v0.4.md](plan-v0.4.md) · Agents: [llm-api.md](../architecture/llm-api.md) · Code: `src/core/design/notes.ts`, `src/core/markdown.ts`, `src/renderer/src/notes/`

A **note** is a short Markdown text on a design operation or feature, or on a plan's setup, plan operation or pass: why a tool was chosen, what to watch while cutting, what an agent wants the user to know. It is shown under the name and **changes nothing that is cut**.

## What is stored

| Record                   | Keys                                           |
| ------------------------ | ---------------------------------------------- |
| `PartDTO.notes` (design) | operation and feature ids of the part          |
| `PlanDTO.notes` (plan)   | setup, plan operation and pass ids of the plan |

- **A map beside the records, not a field in them** (absent = no notes). An operation's record is the input of its toolpath, its already-cut mark and the stale check; a note in it would make a cut operation "changed since" and a plan outdated. So a note is never pending ([apply.md](../architecture/apply.md#what-is-pending)), never outdates a toolpath and never marks a plan stale.
- **Plans do not copy the design's notes.** Plan shows them beside its own, read from the design as it is now.
- **Text:** the Markdown source as typed, at most 4,000 characters (`NOTES_MAX`, as in the library). Only spaces and line ends around it are trimmed.
- **A note goes with its item.** Removing an operation, feature, setup or pass removes its note in the same undo step, so an id used again later has none. A plan operation that is off (`parked`) keeps its note and its passes' notes.
- **Copies.** Duplicate (Design) and Duplicate plan copy the notes. Split pieces have none: note the source.

## Agent API

- `design.part.update { partId, notes: { pocket1: "…", hole1: null } }` and `plan.update { planId, notes: { … } }`: **only the ids given change**, `null` (or an empty text) removes one. An unknown id is refused (`input.malformed`, rule `unknownItem`), a longer text too.
- A note may be written in every plan status, like a [dismissed finding](plan-v0.4.md): it changes no toolpath. With another argument in the same call, that one's rule holds.
- Read with `design.part.get`, `design.operation.list` and `plan.get` (`notes`, also in the summary).

## Shown safely

The text may come from an agent or from another person's project, so it is data:

- It is parsed to a tree of known elements ([`markdown.ts`](../../src/core/markdown.ts)) which React draws; no HTML is ever made from it.
- Drawn: paragraphs, headings (one size), bold, italics, code, lists, tables, quotes, lines.
- **Raw HTML** is shown as the text it is. **A link** is its text with the address after it, not clickable: nothing opens from a note. **An image** is its alternative text; nothing is loaded.

## Window

- Design and Plan inspectors, under the name: **Note** with a **pencil** (Edit note, or Add note without one), and the text under it. A long note is cut at about eight lines with **Show all**.
- The pencil opens a dialog with the plain text; Save (Cmd/Ctrl+Enter) is one undo step.
- Plan, on a plan operation: the note of the design operation or its feature first, marked **Design**, read-only there; then the plan's own. A pass shows its note under the pass list.
