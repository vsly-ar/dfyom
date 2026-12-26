# Roughing suggestion: a bigger tool first, offered by time

Status: implemented (FR3, 2026-12-17) · Design: [proposal-fits-and-repeats.md § 2. Tool choice by time › Roughing tool](../plans/proposal-fits-and-repeats.md#roughing-tool) (accepted; FRQ3 decided (a): a note with the saved time and an Add button) · Builds on: [roughing.md](roughing.md) (the `rough` pass and its rest machining), [proposal-plan-workbench.md § Implementation (PW8)](../plans/proposal-plan-workbench.md#implementation-pw8) (`roughingTool`), [plan-v0.1.md § Time estimate](plan-v0.1.md#time-estimate), [workers.md § Toolpath cache](../architecture/workers.md#toolpath-cache) · Terms: [Roughing suggestion, Roughing pass, Material removal rate](../glossary.md)

A pocket whose corners need a small cutter is cleared by that cutter alone unless the user adds a roughing pass by hand. Plan now says when a roughing pass with a bigger library tool saves real time, with the time of a toolpath it has generated, and adds the pass with one click. Nothing is added by itself.

## When an operation is looked at

| Rule      | Detail                                                                                                                                                                                                               |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operation | A plan operation that takes a `rough` pass (a plain pocket or an `inside`/`outside` profile of its own, a Clones instance of one) and has none yet; not an aid, a tile copy or an operation already cut              |
| Its time  | Its current generated toolpath takes at least **180 s** (`SUGGEST_MIN_SECONDS`). Shorter operations and operations without a current toolpath are skipped                                                            |
| Tools     | The library tools `roughingTool` already allows for a roughing pass on it (fit rules and no clogging flutes, [roughing.md § Tool](roughing.md#tool-automatic-or-the-users-choice)), larger than the operation's tool |

## Ranking: arithmetic, no geometry

Each allowed tool gets an estimate from the feeds the plan would give its roughing pass (the same `evaluateOperation` the plan uses, so a preset's feed, a feed the user capped in the library and the machine's maximum feed all count):

```text
estimate = T × (ae × ap × F of the operation's tool) ÷ (ae × ap × F of the roughing tool) + tool change
```

`T` is the operation's generated time, so its volume is read from its own toolpath at its own material removal rate. **Tool change** is `TOOL_CHANGE_SECONDS` = 60 s (a manual change and touch-off), and **0** for a tool that some operation or pass of the setup already uses. The lowest estimate wins. The estimate leaves out the rest the operation still cuts, so it is optimistic: a tool whose estimate does not save the [threshold](#when-it-is-shown) is never generated.

## Generating the best one

`plan.toolpath.generate` ends with the suggestions, after its toolpaths are [ready and shown](../architecture/workers.md#the-trials-after-the-toolpaths-df1352) (the job's progress reads "Roughing suggestions"; just before them, as "Cuts compared", the slopes' [other pairs](../plans/proposal-optimal-paths.md#checked-by-generated-time-df1159), DF1159):

1. For each looked-at operation the best tool's **trial plan** is built: the plan with the `rough` pass that **Add** would add (`plan.operation.update { passes: [{ type: 'rough', tool }] }`), under its own key (`<planId>~rough`) so the real plan's last toolpaths are never replaced.
2. The trial's roughing operation (`<op>_rough`) and the operation's rest are generated on the toolpath lane with `ensureToolpath`, in the same cache, keyed by their input hashes. An unchanged plan hits the cache; a changed plan has other hashes, so its old trial is never read. An edit that changes a cut, or a newer Apply, stops the trials; finished ones stay cached.
3. At most **3 operations** per job (`SUGGEST_MAX_OPERATIONS`, the longest first), so a large plan does not wait on its suggestions.

## When it is shown

`plan.warning.list` builds the same trials (no generation) and reads both toolpaths from the cache. The finding is shown only when both are there and

- saved = T − (roughing + rest) − tool change ≥ **60 s**, **and**
- saved ≥ **20 %** of T.

An estimate is never shown. The finding:

| Field   | Value                                                                                                                                                                      |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| code    | `plan.roughSuggestion`, severity `info` (a note: no warning count, export not held)                                                                                        |
| rule    | `faster`                                                                                                                                                                   |
| field   | `passes.rough`                                                                                                                                                             |
| params  | `tool` (library item id), `toolName`, `diameter` (mm), `seconds` (now), `suggestedSeconds` (roughing + rest), `roughSeconds`, `restSeconds`, `toolChange` (s), `saved` (s) |
| message | Names the fix: `plan.operation.update` with `passes: [{ type: 'rough', tool: '<tool>' }]`                                                                                  |

## UI

The note sits in the operation's Checks (and the plan's list), titled with the saving, **Rough first: saves 43 min 1 s** (**Rough first to save time** without it), with the sentence "Roughing with Flat 1/4 (Ø 6.35 mm) first: 14 min 11 s instead of 58 min 12 s, saves 43 min 1 s." behind its (i) and the fix button **Add roughing** (`finding-fixes.ts`, kind `rough`): one `plan.operation.update`, one undo step. After Add the next generation cuts what the trial cut, so the operation's time becomes the suggested one.

## Agent API

No new tool and no new argument: `plan.warning.list` carries the finding with the fix's arguments in its message and params ([llm-api.md](../architecture/llm-api.md)). `tools/list` is unchanged (results carry no output schema there).

## Risks at the machine

| Risk                                                  | Answer                                                                                                                                                           |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A bigger tool loads the spindle and the clamping more | Its feeds are the plan's for that tool (presets, library caps, calculator, machine limits); the engagement and power checks run on the added pass as on any pass |
| A tool the user does not have at hand                 | Only a suggestion: nothing is added without the click, and only library tools are offered                                                                        |
| A suggested time that the real run does not meet      | The shown time is a generated toolpath's, timed by the same planner model as the plan; after Add the operation regenerates to the same moves                     |

## Known issues

None open. Fixed 2026-12-17: a preset's feed was a rated feed, not a cap (feed by engagement raised a 500 mm/min preset to 750): a library tool's max feed now holds every feed, the trial times included ([feeds-speeds.md § Tool max feed](../architecture/feeds-speeds.md#tool-max-feed-hardening-df860), DF860); a roughing pass no longer shows the finishing-feed "Tool rubs" (DF861), and its feed findings' fixes edit the rough pass (DF862), [roughing.md § Feeds](roughing.md#feeds).

## Tests

`src/core/plan/rough-suggestion.test.ts`: the measured cavity (92 × 62 × 21 mm, R 2 corners, ABS, the 3020 router at 3000/3000/1000 mm/min, the research library of [2026-12-14](../plans/proposal-fits-and-repeats.md#2-tool-choice-by-time)): the Flat 1/8 long alone, the note with the 1/4" and its generated time, Add, and the plan's time after it at most 950 s and equal to the suggested; a 1/4" with a 500 mm/min max feed (DF860) ranks by and cuts at no more than it; no note under 3 minutes or for a library with only 1/8" tools; a changed plan shows no note until generated again. `src/renderer/src/modes/plan/finding-causes.test.tsx`: the Add roughing fix. `e2e/rough-suggestion.e2e.ts`: the note and Add in the app (hidden windows).
