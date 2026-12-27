# Proposal: recommended stickout instead of stickout warnings

Status: accepted (2026-12-19, user TG #1093, #1103: [TSQ1–TSQ4](#open-questions-for-the-user) all as recommended, (a)), implemented (TS1–TS4, 2026-12-19) · Hardening [DF945](archive/log-2026-12.md#df945) · Stage: 7a ([next.md](next.md)) · Builds on: [Minimum stickout](../modes/plan-v0.1.md#minimum-stickout-hardening-df130), [tool-holder.md](../modes/tool-holder.md), [Long stickout](../architecture/feeds-speeds.md#long-stickout-hardening-df877-df884) · Closes [DF708](archive/log-2026-12.md#df708)

## The user's request

> let's rethink tool stickout a little: remove the stickout warnings entirely and instead simply we'll simply recommend a stickout to the user when installing the tool. Lib instead uses current stickout value as max stickout (renaming it). With optional minimal stickout, which default value is calculated from flutes length, overall tool length and collet depth (no such field now?). If all entered.

## Today

One number does three jobs: the library tool's `stickout` (else the flute length; a plan may override it per tool run) says how deep the tool can reach, where the collet nut is, and how much the tool bends. The user chucks to suit each job, so the stored number is often wrong, and most stickout warnings are about that.

**Collet depth: no such field exists.** The [holder](../modes/tool-holder.md#model) (on the machine, optionally on a tool) has nut Ø, nut length, body Ø and max shank. `nutLength` is the outside of the nut, not how far a shank goes in. The nearest thing is a constant, `MIN_GRIP_SHANKS` in [`checks.ts`](../../src/core/plan/checks.ts): at least 3 × the shank Ø stays in the collet.

## The idea

| Number                     | Says                          | Used for                                                                                                     |
| -------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Max stickout** (library) | how far out the tool may go   | can this tool reach the cut: tool choice, Design's checks, `reach`                                           |
| **Min stickout** (library) | how far in the tool can go    | the lower end of the recommendation                                                                          |
| **Stickout** (plan)        | how to chuck it for this plan | everything about where the nut and tip are: holder checks, links, Z headroom, laser focus, feeds, simulation |

The plan's stickout is the one the user set there, else the **recommended** one. It never falls back to the library's max or the flute length.

## Data model

| Field         | Where                         | Required | Rules                                                         | When empty                |
| ------------- | ----------------------------- | -------- | ------------------------------------------------------------- | ------------------------- |
| `maxStickout` | tool (today's `stickout`)     | no       | > 0, < `overallLength`                                        | computed, below           |
| `minStickout` | tool                          | no       | > 0, < `overallLength`; ≤ `maxStickout` when both are entered | computed, below           |
| `colletDepth` | holder: machine or tool's own | no       | length > 0                                                    | min uses the flutes alone |
| `stickout`    | plan operation (as today)     | no       | > 0, < `overallLength`                                        | the recommended stickout  |

**Collet depth** is how far a shank goes in from the nut face before it stops ([TSQ1](#open-questions-for-the-user)). It belongs to the holder, because the spindle's bore decides it, not the tool; `resolveHolder` already picks the tool's own holder before the machine's. No preset fills it: ER sizes standardise the collet, not the bore behind it. To measure: with the nut loose, push a long shank in until it stops, mark it at the nut face, pull it out.

### Formulas

All in mm; `grip` = 3 × shank Ø (cutting Ø without one).

- **max** = entered, else `max(fluteLength, OAL − grip)`. The grip bounds it; the flute length keeps short, fat tools (a Ø 12 V-bit with no shank Ø) reaching at least what they reach today.
- **stop** = `OAL − colletDepth`: where the shank bottoms out. Unknown without a collet depth; ≤ 0 when the whole tool fits in.
- **min** = entered, else `max(fluteLength + 1, stop)`. The + 1 keeps the collet off the flutes ([DF707](../modes/plan-v0.1.md#no-suggestion-on-the-flutes-hardening-df707)). The library shows this default only when the collet depth is known, as the user asked; the recommendation applies flutes + 1 in any case.

When they conflict: flutes + 1 gives way to max (the grip decides, as today); max gives way to the stop, which is physical, so the stop is then the only stickout.

### Worked example

The collet depths are assumed for the example (ER11 spindle 25 mm, ER20 spindle 40 mm), not standard values. Both tools are common two-flute end mills.

| Tool                                     | Max                | ER11: stop, min          | ER20: stop, min          | Recommended, 6 mm cut | Recommended, 26 mm cut                               |
| ---------------------------------------- | ------------------ | ------------------------ | ------------------------ | --------------------- | ---------------------------------------------------- |
| 1/8″: shank 3.175, flutes 12.7, OAL 38.1 | 38.1 − 9.5 = 28.5  | 13.1 → **13.7** (flutes) | none → **13.7** (flutes) | 14 in both            | needs 31 → 28.5 in both (max; 2.5 mm over the stock) |
| 1/4″: shank 6.35, flutes 25.4, OAL 63.5  | 63.5 − 19.1 = 44.4 | 38.5 → **38.5** (stop)   | 23.5 → **26.4** (flutes) | ER11 39, ER20 27      | ER11 39, ER20 31                                     |

The 1/4″ tool in the shallow ER11 bore shows why collet depth matters: it cannot go in further than 38.5 mm out, whatever the cut needs.

### Library form

- **Max stickout** replaces Stickout; **Min stickout** sits beside it. Empty fields show the computed value as the placeholder. Machines with different collet depths: the min placeholder is "Per machine", and a plan uses its own machine's.
- **Collet depth** joins the holder group, with its line in the holder drawing.
- The quick dialog hides the overall length and invents one ([DF26](../conventions/ui-library-window.md#tool-details-df1)). Both formulas now use it, so the dialog shows it.

### Existing data

No migration, no `schemaVersion` bump ([rule](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)). What happens to stored stickouts is [TSQ4](#open-questions-for-the-user). A plan's set stickouts stay. A tool whose overall length was invented by the quick dialog gives a wrong max and stop until it is corrected.

## The recommendation

One value per tool copy, over **all** its operations in the plan (setups and already-cut ones included), so the number is the same at every install:

1. **need** = the largest over the operations of:
   - deepest cut below the stock top + 5 mm (`neededStickout`, unchanged);
   - with a holder and workholding: for each item the nut or body can pass over, item top above the stock top + deepest cut + the larger of 5 mm and the workholding margin (for the body, less the nut length).
2. **recommended** = the larger of need and min, rounded **up** to 1 mm (1/16″ in inch projects), at most max (rounded down to 0.1 mm or 0.01″).

**The clamp term moves before the toolpaths.** Today it reads the finished moves (`clampTerms`), while the links and, through the feeds, the toolpaths read the stickout. A recommendation from the moves would change after generating and make its own toolpaths outdated. So it uses each operation's outline (`operationFootprint`; the stock's rectangle where an operation has none) at its deepest cut. It can ask for a little more than the moves need; the exact check over the moves still runs. "Clamps not yet checked" goes away.

**Not in the recommendation:** the Z travel, and until SF7 the laser module beside the spindle ([now counted](../modes/module-clearance.md#in-the-recommended-stickout-sf7)). Their checks stay, because a longer tool is often the wrong answer there (a wrong machine profile makes every tool look short, [DF150](../architecture/grbl.md#z-headroom-hardening-df68)).

**A set stickout** (`plan.operation.update { stickout }`) now applies to the tool's whole plan, not only its tool run ([DF201](../modes/plan-v0.1.md#minimum-stickout-hardening-df130)).

### Where it shows

| Place                                        | Shows                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Run, tool-change dialog                      | in the "Change to Flat 6" card: **Stickout 27 mm**, the largest figure on the card; replaces the clamp's reason sentence |
| Run, before Start and the expected tool line | the same value for the first tool                                                                                        |
| Plan, setup inspector's tool changes         | "Stickout 27 mm" in place of "Needs ≥ …"                                                                                 |
| Plan, Tool setup                             | the field, empty with the recommended value as placeholder; when set, **Use recommended**                                |
| Plan, Simulation panel and holder ghost      | "Stickout 27 mm", never red                                                                                              |
| Exported program                             | header tool line, tool-change marker and `M0` line: `stickout 27 mm` in place of `min stickout …`                        |

No sentence on screen. The (i) says what decides it (cut, clamp by name, flutes, collet depth or max) and the tool's range. Where a laser's focus counts from this tool's tip, the value reads "Stickout 27 mm · exact".

## What happens to every check

"Stickout" in the last column is the plan's (set, else recommended).

### Removed

| Check                                                                                         | Today                                                          | After                                                                                                   |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `shortStickout` (cut; `rigidityFindings`)                                                     | warns: nut passes within 5 mm of the stock top                 | the recommendation keeps the 5 mm wherever max allows; the rest is [TSQ3](#open-questions-for-the-user) |
| `shortStickout` (clamp; `workholding/findings.ts`)                                            | warns: nut or body within 5 mm of an item                      | as above; a hit within the margin stays an error                                                        |
| `longStickout` ([DF166](../modes/plan-v0.1.md#long-stickout-of-a-small-tool-hardening-df166)) | warns: small tool further out than needed                      | the recommendation is as short as the job allows                                                        |
| `reach`, pending form (`reachPendingOf`)                                                      | warns until the toolpaths exist                                | nothing; `holderStock` decides once they exist, and the export always runs it                           |
| `feeds.stickoutDepth`                                                                         | warns: entered or preset stepdown too deep for a long stickout | nothing. Not a collision, but a thin tool can break; the limit stays visible in Show calculation        |
| "Check the stickout" Why line (`stickoutSuspect`)                                             | doubts the stored number                                       | nothing to doubt                                                                                        |
| Simulation panel's red stickout                                                               | shorter than needed                                            | plain text                                                                                              |

### Kept: a real collision or an impossible cut

| Check                                                          | Severity       | Change                                                                                                                             |
| -------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `reach` (plan; no holder sizes)                                | error          | cut deeper than max, or than a set stickout: "the cut is 31 mm deep, Flat 3 reaches 28.5 mm". With a holder, `holderStock` decides |
| `holderStock` (nut, body or shank into the stock as cut)       | error          | at the plan's stickout. Fix: **Use recommended** when one was set, else a longer tool or a wider cut                               |
| `plan.workholding.collision`, kind `holder`                    | error          | same; fix also "move the item"                                                                                                     |
| `moduleStock`, `moduleClamp` (laser module)                    | error, warning | stickout is always known now, so the "flute length assumed" downgrade goes; fix may set a longer stickout                          |
| `toolInTheWay` (tool tip beside the laser)                     | error          | at the plan's stickout                                                                                                             |
| `stickoutUnknown` (laser focus), focus tool mismatch at export | error          | the first can no longer occur for a milling tool; a zeroing tool (`zeroStickout`) falls back to its min, shown as exact            |
| `zHeadroom`, `zReach`                                          | warning        | at the plan's stickout; no chucking advice unless a set stickout is the cause; `zReach` moves from the stickout field to the setup |
| Automatic clamps refused for the nut                           | refusal        | tried with stickouts up to max; refused only when they do not fit even then                                                        |
| `dfm.reach`, `dfm.toolUnfit` rule `reach`, tool choice         | warning        | compare with max                                                                                                                   |
| `plan.toolUnresolved` ("stickout 20, needs 25")                | error          | "reaches 20 mm, needs 25 mm"; "extend the stickout" leaves its advice                                                              |
| Lock rule `toolLength`, witness mark `reach`                   | refusal, error | compare with max                                                                                                                   |
| Library `lessThanOverallLength`, plan `stickoutRange`          | refusal        | input validation; the first covers min and max                                                                                     |

`shankRub`, the flute length checks, `shankTooLarge` and `moduleUnchecked` do not depend on stickout and stay.

**What no check can see:** the tool chucked shorter than the number shown. That is so today too. The dialog shows the number at the moment it matters.

## Feeds and deflection

- The [stickout factor](../architecture/feeds-speeds.md#long-stickout-hardening-df877-df884) uses the plan's stickout as `L`, set or recommended. The rule and its constants stay; the Why step "Long stickout" stays as an explanation.
- **Changes results:** a tool with no stickout in the library was not derated, because the length was unknown. Now it is known. Starter Flat 3: 13 mm = 4.3 × D, so at most 0.58 of the maker's depth. Starter Flat 6 goes from 30 to 26 mm, 0.46 to 0.58. Expect goldens to change; check each.
- The recommendation must not depend on feeds (no loop) and joins the toolpath input hash, since feeds now follow other operations' depths and the clamps. Rounding to 1 mm keeps most edits from regenerating anything.
- Design's time estimates (`slot-time.ts`) use the same formula for the one operation, without clamps. Library presets ignore stickout, as today.

## Agent API, help, glossary

- **`library.tool.add` / `.update`:** `maxStickout`, `minStickout`; holders gain `colletDepth`. Measure `tools/list` against its budget first ([llm-api.md](../architecture/llm-api.md)).
- **`plan.operation.list`, `plan_get` tool runs:** `stickout` is the resolved value, new `stickoutSource: set | recommended`; `stickoutReason.kind` gains `min` and `max`; `stickoutNeeded` stays as the unrounded need. `plan.operation.update { stickout: null }` returns to the recommended one.
- **Findings:** the removed rules disappear; kept ones rename `maxStickout` / `neededStickout` params only where their meaning changes.
- **Help:** rewrite `terms/stickout.md` (recommended, min, max) and the minimum stickout section of `plan/tool-changes.md`; new `terms/collet-depth.md` with how to measure; touch `er-collet.md`, `overall-length.md`, `flute-length.md`, `library/tool-holder.md`, `library/library-tool.md`, `plan/plan-simulation.md`, `plan/laser-passes.md`.
- **Glossary:** Stickout, Overall length and Deflection factor change; add Max stickout, Min stickout, Collet depth, Recommended stickout.
- **Docs that own the current rules:** library.md, plan-v0.1.md, tool-holder.md, feeds-speeds.md, grbl.md, module-clearance.md, ui.md change with the stage that changes the code.

## Stages

| Id                         | Work                                                                                                                                        | Tests                                                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **TS1** (built 2026-12-19) | Library: the three fields, formulas in `core/library`, form, drawings, help, API. Plans still read max as their stickout                    | the worked example; each conflict rule; validation; form placeholders                                                                        |
| **TS2** (built 2026-12-19) | Core: recommendation, plan stickout, clamp term before toolpaths, hash, feeds, reach against max; the removed and reworded checks, together | property: at the recommended stickout, unless max limits it, no holder hit on stock or clamps; generating never changes it; goldens reviewed |
| **TS3** (built 2026-12-19) | Plan UI and agent output                                                                                                                    | component tests; agent shape tests                                                                                                           |
| **TS4** (built 2026-12-19) | Program text and Run's tool change, first tool, laser "exact"                                                                               | post goldens; sender parse; hidden e2e: the same number in Plan, the file and the dialog                                                     |

The warnings go in TS2, not before: without the recommendation nothing would tell the user how far out to set the tool.

## Open questions for the user

1. **TSQ1 – What is collet depth?** (a) How far a shank goes in before it stops; it sets how short the stickout can get. (b) The length of the collet that grips; it would set the max instead of 3 × shank Ø. _Recommendation: (a)._ It is the only reading in which overall length and collet depth give a minimum, as you described.
2. **TSQ2 – Do real collisions stay as errors?** Taken literally, "remove entirely" also covers the collet nut hitting the stock or a clamp, the laser module hitting them, and a cut deeper than the tool reaches. Without those checks such a program exports and crashes with nothing said. (a) Keep them as errors, worded as collisions. (b) Remove them too. _Recommendation: (a)._
3. **TSQ3 – Little room under the nut.** When a cut comes within 5 mm of the max stickout, the nut passes close over the stock. With a collet nut size on the machine, contact within 1 mm is still an error. Without one, only a cut deeper than max is, so a tool set a few millimetres too short would hit unannounced. (a) No message; the (i) says "max" decides. (b) A note in Plan on machines without a collet nut size. _Recommendation: (a)_, and enter the nut size, which gives the exact check.
4. **TSQ4 – Stickouts already in your library.** Renaming the stored field would drop the old values on load, and carrying them over is a migration, which only you can allow. (a) Keep the stored name `stickout` inside the file and call it max stickout everywhere else: your values become the max, as you asked. (b) Rename it in the file too and enter the values again. (c) Allow a one-time conversion. _Recommendation: (a)._
