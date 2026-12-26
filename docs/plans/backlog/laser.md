# Backlog details: Laser

Status: accepted · The list with title, severity and gate: [hardening.md](../hardening.md#laser) · Rules: [Add a row](../hardening.md#add-a-row), [Finish a row](../hardening.md#finish-a-row)

Cause, cases and recommendation of each open item, sorted by id: laser marks and the laser in Run. Do not link here from other docs: a finished item leaves this file.

## Items

### DF234

Laser support ([proposal](../proposal-laser.md), accepted 2026-12-14), LZ0–LZ7 done (LZ7, the Design [mark](../../modes/design-mark.md): 2026-12-14); open: the first marks on the machine: measure offset, focus height and a preset with [Laser…](../../modes/run-laser-calibration.md); measure the laser socket's signal ([§ 2.1](../proposal-laser.md#21-wiring-a-separate-signal-not-a-separate-connector)); text marks (DF835)

Before: [log](../archive/log-2026-12.md#df234-part).

### DF781

Left from DF234 LZ3: external laser files do not run: `$32=1` refuses every file, `$32=0` warns. Needs LZ4's frame, focus check and pre-flight ([run-laser.md § Files](../../modes/run-laser.md#files))

### DF784

Found with DF234 LZ4: an exported DFYOM program run as a file labels its laser marks by their first line ("Laser 60% S600, …") instead of the mark's name. Since LZ6 an export has no head change, so only files exported before it. Recommended: close

### DF790

Left from DF234 LZ4: no laser marks on tiled or tilted setups (errors `tiled`, `tilted`): the overlap marks of tiling stay the V-bit's. Nor lines and fills (LZ6): they need the strokes cut at tile edges and a focus along the tilted axis. Recommended: when a job needs it

### DF791

Left from DF234 LZ4: the library has no size of the laser module and the spindle body; the [way checks](../../modes/alignment.md#the-way-checks) assume 40 × 40 mm and Ø 60 mm. Recommended: two fields on the laser head, after the module is mounted and measured

### DF821

Left from DF234 LZ5: the readings and the grid's picture live in the window; a restart of the app before Save loses them, and the marks on the piece can no longer be picked. Recommended: keep the last test with the machine's session data

### DF822

Left from DF234 LZ5: the Focus and Grid tests do not switch an air assist on (the user's laser has none), so a machine with one tests without air. Recommended: the laser's `airAssist` in the test programs, with the air line of the safety list

### DF823

Left from DF234 LZ5: the distance between a module's pointer and its real beam is not known or stored; the Offset test only says **Not fired here**. Recommended: measure it on the user's module first

### DF833

Found in the review of DF832: the stock part of the module check starts each operation without the previous one's end, so the link into an operation is read at its end only (the clamp part and the oracle follow the whole way; the holder check does the same since SM-9). A miss needs an operation with a lower nozzle that starts deep in a cavity at least 85 mm wide and crosses full-height stock to it. Recommended: carry the end through the sweep, with a test for that case

### DF834

Found with DF831: a setup that mills nothing and names a Z0 tool instead of the laser leg reads as toolless in two places: Plan's toolpath summary says "0 tools" and the export dialog "0 tool changes", though its program names the tool as T1. Cosmetic: the pre-flight and the program name the tool. Recommended: count the Z0 tool as the setup's one tool there

### DF835

Left from DF234 LZ7: a [text](../../modes/text.md) cannot be marked (`cut: 'mark'`, [design-mark.md § Text](../../modes/design-mark.md#text)); today its glyphs are converted to a named shape and marked. Recommended: next in stage 4, with the label on the lid

### DF836

Left from DF234 LZ7: the Laser chip is in the Add menu and the mark's inspector only; the empty list's and a face's **Add mark** buttons have none. Recommended: with the next UX audit

### DF837

Left from DF234 LZ7: Design's 3D view draws a filled mark as its outline only (Plan's simulation shows the hatch). Recommended: a light `--laser` tint over the area

### DF838

Left from DF234 LZ7, untested: a mark across a split level, and marks on a user plane or a side face, are planned like any laser line but were not run in a test (a mark across a split line is tested since 2026-12-17; that test found marks left out of every piece, fixed). Recommended: tests when a job needs them

### DF853

Found with DF234 LZ7: a plan whose operations are all laser marks shows the Plan navigator's **No tools** notice and **Add starter tools** while the tool library is empty ([library.md § Starter tools](../../architecture/library.md#starter-tools-df310)), though it needs no tool; Toolpaths says "0 tools" too (as DF834). Cosmetic. Recommended: no notice when no plan operation needs a tool

### DF1267

Found with DF1264: laser paths go out as short straight lines, about 17 for a 1 mm circle, so detailed drawings make long programs and reach the 40,000 line limit early. Recommended: arcs as `G2`/`G3` (SV5)
