# Covering finish

Status: accepted (2026-12-24, slice FP1, DF1356) · Proposal: [proposal-facing-patterns.md](../plans/proposal-facing-patterns.md) · Code: [`passes/cover.ts`](../../src/core/plan/passes/cover.ts), [`cover-findings.ts`](../../src/core/plan/cover-findings.ts), [`requests/cover.ts`](../../src/core/toolpath/requests/cover.ts), [`toolpath/cover.ts`](../../src/core/toolpath/cover.ts)

A pattern as the finish of a facing: its [floor pass](plan-v0.1.md#the-floor-levels-own-pattern-df1002) cuts the whole face down to its size in crosshatch instead of rows. It is a value of the floor pass's own **`floorPattern`**, next to `zigzag` and `oneWay`. Rings (FP2) and outline rings (FP3) become further values of it.

## Size

- **Leave** (`floorAllowance`; with a covering pattern 0.05 mm by default, 0.02–0.3, less than the facing's depth): the facing's levels stop this far above the face and the pattern cuts at the face, as every floor pass does.
- The leave belongs to the floor pass. Switched off, deleted or set to rows, the facing cuts to the face by itself.
- A pattern the plan refuses is an error on the facing: nothing of it is generated until the pattern is changed.

## Coverage

- Every full set of the pattern covers the face alone. Rows are at most one stepover apart. They run until the tool centre is half a stepover past the outline, so the flat end passes over every corner, whatever the outline's shape.
- **Stepover**: the floor pass's own. Default 40 % of the tool Ø, at most 90 % of the tool's flat Ø.
- The tool then reaches past the outline by its radius and half a stepover: the **reach**. All that lies there must be open.
- On a part with a frame, the waste beside it stands at the stock's face. The facing's overshoot grows to the reach there, so the pattern does not run into it.

## Crosshatch

- Two sets at the same Z, `angle` (45°) and `angle2` (`angle` + 90°), at least 15° apart, measured from the machine's X.
- `bothWays`: `on` (default) steps to the next row at the feed; `off` cuts every row from the same side and lifts between rows.
- A row that starts a set or follows a lift starts beside the stock when the tool is clear there: no stock, no clamp, inside the machine's travel. Otherwise it ramps along its row at 3°.
- The way down is always at the plunge rate, from the retract height or, over what the levels before have cut, from 2 mm above it.

## Feeds

Those of the [floor pass](../plans/proposal-plan-workbench.md): the facing's cutting values, with the leave as the stepdown and the stepover above, and the floor pass's own entries over them. The material, holder and engagement checks read it as the cutting pass it is.

## When it is refused

Errors (`plan.check`) on the facing.

| Rule            | When                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `coverWall`     | Material stands within the reach: a wall, an island, a face not yet cut that deep, or the waste of a facing that [stops at its frame](../plans/proposal-stock-and-part.md#a-facing-and-the-hold-of-the-other-face-df998) |
| `coverClamp`    | Workholding whose top and margin are above the face lies within the reach or the facing's overshoot                                                                                                                      |
| `coverPart`     | Another part's frame lies within the reach (a tool radius more where the facing opens into the waste)                                                                                                                    |
| `coverFace`     | The face is sloped, on a tilted plane or cut in tiles                                                                                                                                                                    |
| `coverTool`     | The tool has no flat end                                                                                                                                                                                                 |
| `coverLeave`    | The leave is outside 0.02–0.3 mm, or not less than the facing's depth                                                                                                                                                    |
| `coverStepover` | The stepover is over 90 % of the flat Ø                                                                                                                                                                                  |
| `coverAngles`   | The two angles are less than 15° apart                                                                                                                                                                                   |

What stands is read from the plan, in machining order, as the [region stack](../architecture/stock-model.md#the-region-stack-sm-7) does: only what the setup and the plan contain counts. Working beside walls, islands and clamps is [FP6](../plans/proposal-facing-patterns.md#slices). A pocket's floor takes no covering pattern: it has walls.

## Limits

The look depends on the machine's tram, the tool's end grind and the material ([what makes it visible](../plans/proposal-facing-patterns.md#what-makes-a-flat-end-mills-pattern-visible)). The simulation shows the rows, not the sheen. Cut a test piece.
