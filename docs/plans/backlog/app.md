# Backlog details: App

Status: accepted · The list with title, severity and gate: [hardening.md](../hardening.md#app) · Rules: [Add a row](../hardening.md#add-a-row), [Finish a row](../hardening.md#finish-a-row)

Cause, cases and recommendation of each open item, sorted by id: speed, agents, library and the whole window. Do not link here from other docs: a finished item leaves this file.

## Items

### DF37

Machine type (router, fixed gantry, mill) affecting rigidity; simplified 3D machine

Before: [log](../archive/log-2026-11.md#df37-part).

### DF186

Code mode C7: re-measure after the default listing is decided (CQ9; paid runs); C6 later

Before: [log](../archive/log-2026-12.md#df186-part).

### DF701

Materials engine (user, 2026-12-13): built-in material presets with their own feeds, checks, hints, tool suggestions and cutting approach as a good starting point for beginners; 304 stainless for cutting and laser, copper, woods, plastics, acrylic ([stub](../proposal-materials.md))

### DF839

Found with DF234 LZ7: `tools/list` is at 119,322 of 120,000 chars (0.68 K left); DF835 adds `mark` to the text's `cut` (a few chars). Anything larger needs room first, as LZ7 did

### DF1105

Left from DF1083 (2026-12-21): the inputs of the simulation tasks (`SimulateInputSchema`, `ZStampSchema` and the options of `toolpath.trim`, `workers/tasks.ts`) still strip keys they do not list; a type probe found a tilted setup's `tilt.turn` dropped (nothing in the worker reads it today: `resolveSetupFrame` only hands it on as `tiltTurn`). Recommended: strict objects and `exactSchema` there as for the generator inputs.

### DF1176

Two speed budgets are exceeded on a quiet machine (measured 2026-12-22, the same in 0.6.58): design commands take about 22 ms on the lid and on 100 clones (guard 10 ms; 3.6 and 5.0 ms when P5 closed), of which resolve + checks 7 to 13 ms, and the longest evaluation step on the stress part 64 ms (rule 50 ms). **Cause of the first (bisected 2026-12-26):** two later checks each resolve an outline's tabs again on every command (`tabsMerge`, DF811; `neighbourWarnings`, DF871), then `findHolds` (DF1285) for a shape just edited; on 100 clones it is spread over several steps. The guard's 10 ms came from another computer; this one took 10 to 14 ms already when P5 closed. The 64 ms step is not examined. Recommended: resolve each outline's tabs once per command and share them, then `findHolds`, then smaller subtraction layers; `npm run perf` belongs to T5 and must be read at each milestone close

### DF1219

The rest of DF1212: an edit in Plan mode of a project with many toolpaths keeps the main process busy. Measured again in the real app after DF1430 (2026-12-25, the user's project, 27 operations): one clamp move 1.4 s of work, longest block 0.36 s (before 3.9 s and 1.6 s; the limits are 300 and 100 ms). Design: [proposal-plan-worker.md](../proposal-plan-worker.md)

### DF1251

Found with the full e2e of 2026-12-23 (`coordinates.e2e.ts`, DF616): with Coordinates on in the Top view, the pointer on the rim of a through hole read the bottom rim (Z −20.000) once instead of the top one (Z 0.000); both lie on the same spot seen from above. Passed on a rerun. Recommended: of two points at one spot, the one nearer to the viewer.

### DF1260

KE4: commands evaluate plain records; tool needs and through depths once per record ([slices](../proposal-plan-worker.md#slices)). Done with DF1430: what does not depend on the workholding is kept through a clamp move. Left per clamp move: the command 110–150 ms (its operations' inputs and the move check), Apply 105 ms, the findings 330 ms (which roughing trials there are 170, necks near the clamps 100)

Doc: [commands.md](../../architecture/commands.md#kept-without-the-workholding)

### DF1263

KE7: a worker with a project copy; an ADR first ([slices](../proposal-plan-worker.md#slices)). DF1262 missed its limits (2026-12-25), so it is due unless the rest of DF1260 reaches them; recommended: that first

### DF1328

Found with DF1261 (2026-12-23): the first findings of a plan never asked for search every touch-off spot on the main thread. After Generate no more (DF1430: in slices, inside the job) and the search itself is about five times faster; after opening a project without a Generate they are still made in one go. Not measured there.

Doc: [workers.md](../../architecture/workers.md#findings-computed-in-slices)

### DF1432

Found with DF1430 (2026-12-25): findings asked for **while** toolpaths generate after an edit that changed them make the links and the material check of the new ones on the main thread, up to 1.8 s in one block (the user's project). The window waits for the job; an agent that asks meanwhile, or a second window, does not. Recommended: with KEQ3, checks not made yet are shown as pending.

Doc: [workers.md](../../architecture/workers.md#the-checks-of-new-toolpaths-ke5)

### DF1435

Found in the review of DF1121 (2026-12-26), older: the export blocks the main process in one piece, about 3.6 s with 56 operations, also when every toolpath is cached (a made-up plan, on a loaded machine). Recommended: measure again on a quiet machine, then the export's checks in slices or in a worker.

Doc: [workers.md](../../architecture/workers.md)

### DF1442

119,977 of 120,000 after `acceptOvercut`. The next field of an agent tool does not fit. Recommended: shorten the longest descriptions before the next change of a schema.

Doc: [stock-model.md](../../architecture/stock-model.md#overcut-check)

### DF1489

DFYOM keeps the last saved versions of a project in its data folder (`saves/`), also the version that Replace overwrites (EX4), but no window lists them or opens one. Found with alpha stage 3 item 1 (2026-12-26).

Doc: [persistence.md](../../architecture/persistence.md)

### DF1490

Fields of `settings.json` that this version has no name for are left out when it is read, so the next change writes the file without them. It matters once two versions use one folder, or after going back to an older build. Found with EX5 (2026-12-26).

Doc: [persistence.md](../../architecture/persistence.md#files-that-cannot-be-read)

### DF1491

When the reader of its output closes early, the CLI ends with an unhandled EPIPE and a stack trace instead of quietly. Seen in the packaged build with EX6 (2026-12-26); older than that change.

Doc: [llm-api.md](../../architecture/llm-api.md)

### DF1511

`tools/list` may have 120 000 characters. The next text for a tool needs room first; goes with AI2 and AI4 (search, short primer).

### DF1512

`plan.operation.update` builds its reply there (`updatedOperation`, `src/core/agent/shape.ts`). Found with DF1505 (2026-12-27); related DF1260, DF1219.

### DF1521

`tools/list` is almost at its budget of 120,000 characters, so the next listed command will not fit. `design.reference.face` (UXD-03) is therefore callable but not listed, and two descriptions were shortened. Decide what leaves the list or how descriptions get shorter.

### DF1525

User, 2026-12-27 (polish, not urgent): remember the sidebar sizes. The app saves panel layouts per mode (`layouts` in the settings), so find out why they do not come back.

### DF1526

User, 2026-12-27 (polish, not urgent): discarding unsaved changes on the start screen, when the app opens without a project, should not open that project.

### DF1527

User, 2026-12-27 (polish, not urgent): File › Close project, back to the start screen; unsaved changes are asked about as when quitting.

### DF1528

User, 2026-12-27 (polish, not urgent): tabs, then work on each one; visual consistency, a polished and modern look; tooltips that say first what the setting is, then what it changes, and more of them; look for settings worth adding.

### DF1529

User, 2026-12-27 (polish, not urgent): Group by none, type or shank diameter; a sortable Shank diameter column instead of Corner R; no Angle column.

### DF1530

User, 2026-12-27 (polish, not urgent): Group by none, material class or form (DF1531); the Name field suggests names from form, sizes and material. The grouping by form waits for DF1531.

### DF1531

User, 2026-12-27 (polish, not urgent): a field **Form** beside Shape: sheet, plate, flat bar, strip, block, offcut, later round bar. A label for finding, grouping and names, suggested from the sizes and free to change; it cuts nothing differently. Changes the files.

### DF1533

User, 2026-12-27 (polish, not urgent): a Markdown note on each, shown under the name with a pencil that opens a dialog with the plain text, so that agents can leave the user important information. Changes the files.

### DF1535

User, 2026-12-27: a few languages for the alpha release, since its users will come from different countries; Spanish and German first (decided), more after the release, also by contributors. Settings › Language, from the system by default, English for what is missing; plain files with a check for missing and outdated texts and a guide for contributors; the interface, warnings and errors first, near the end of the alpha when the texts stop changing; help articles (about 79,000 words) in English until translated one by one; a list of CNC terms per language; "beta" until a native speaker who knows CNC has checked it. gCode, files and commands stay the same. A decimal comma must never be misread. Base: [ui.md](../../conventions/ui.md#internationalization).

### DF1536

Found with DFYSM, 2026-12-27: each app keeps its own record of the [tool in the spindle](../../modes/run.md#the-tool-in-the-spindle-hardening-df712). After a tool change in one, the other still takes its old tool as in, so the same job there does not wait at its first tool and cuts with the wrong one. Fix: a record counts only while no other copy of the app has used that machine since, e.g. each app writes the time of its last connection to a machine to a place both read; a doubt means "not known", so the run waits. Until then: tick "Wait at the tool first". Also to DFYSM.

### DF1537

Seen once in CI, 2026-12-27 (run 52090583148, first attempt, `golden-path-v0.3.e2e.ts`): after a new preset got its material and the spindle speed was confirmed with Enter, the Feed rate field was not found for 30 s; no page error was logged. The rerun and 24 local repeats of that step passed (12 of them on two cores). Not known: whether the window hung or the row was missing. Next: make the test record a page stack or a snapshot when a field is not found, repeat the step under CPU limits, and read what Enter in a preset cell sets off (value committed, popups closing, layout measured).

### DF1541

`left-out` and `outline-rings` reach their 15 s limit under heavy load; both pass alone. Make them smaller rather than raising the limit. Found 2026-12-27.

### U9

Design review in one batch for S3 findings and U1–U8 visuals

Like v0.4 L2; batch 1 done, the S3 and U1–U8 batches open. **Batch 1 (2026-11-25): Split, Chamfer, Pattern inspectors and pattern cells**, [findings](../../research/2026-11-25-design-review-split-chamfer-patterns.md): 9 fixes done (joint labels, notes in the support area, split findings named "Split" and worded as Warnings, three split rules without text, preview captions, full-width Split part…, toggle Field for Use library stocks, Rotation placeholder); 8 proposals built the same day (P1 chamfer section red only for invalid values, reach at the Tool field; P2 wall section fitted; P4 pattern cells outlined, no fill; P5 preset thumbnails; P7 split preview numbers and boxes; provisional until the user answers Q130–Q132: P3 switch rows, P6 shorter Split section, P8 compact piece chips). **Batch 2 (2026-12-19): Plan revamp, Simulation panel, Plane inspector, pass margins, Run's pinned Jog**, [findings](../../research/2026-12-19-design-review-plan-revamp.md): no S1; 5 S2 fixed (Margin sides out of the inspector, Setup time breakdown clipped, the plan's checks with the error after the notes, the disabled Jog pinned over Connection while disconnected, the holder ghost's chip over the Drawing) and 7 S3 fixed (legend and pose chip under the playback bar, one scrubber tick per pass, Stock before Show, the dismissed disclosure, a pass's Tool inside its group, compact Pass order rows, a lighter plane sheet and its navigator row as an operation's); open: DF920–DF924. Next batches: S3 findings, U1–U8 visuals

### KI6

Rotated reference conservative box; ghost mesh copy and edges on the renderer (v0.2)

Backlog

### KI8

Stale lock after sleep, "retry in 2 min" for a crashed lock, library changes by another instance (v0.1)

UX

Backlog; raise if hit

### KI13

Plan checks in English with canonical units (v0.1, roadmap Later)

UX

Backlog

### KI16

The tri-dexel sweep (SM-6) costs 4–5× the Z family alone after SM-6b (15–24× before), not the proposal's 3×: plans with a side setup pay it ([stock-model.md § Budgets](../../architecture/stock-model.md#budgets-measured))

Perf

Open: SM-6b batched the cross cuts (bit for bit); the rest is the own face's cut and one pass over each move's cells, so less needs WASM (constant factors) or a coarser cut; the user's call
