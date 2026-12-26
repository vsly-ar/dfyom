# What comes next

Status: accepted (order set by the user 2026-12-13, the alpha first since 2026-12-25) · Last updated: 2026-12-26

The one page to read for the order of work: stages only, one line each. Single items are in [hardening.md](hardening.md), each with the stage it belongs to as its gate. Change this page when a stage starts, finishes or changes place.

**Now: [alpha 0.7](alpha.md)** (accepted 2026-12-25). Its stages come before those below, which wait until 0.7 is released, unless the alpha plan names their items.

## Stages

After the alpha, in this order. The number is the stage's name; those left out are done or are only a rest under "later". Goals, the user's decisions, what is open and why the order is so: [roadmap.md § Stages after the alpha](../roadmap.md#stages-after-the-alpha).

- **0c Facing patterns:** built; the user tries each pattern on scrap ([proposal](proposal-facing-patterns.md)).
- **2 Toolpath engine:** more side entry, a pace check at wood feeds, narrow channels ([side entry](proposal-side-entry.md)).
- **2a Near-optimal paths:** depth, width, entry and order chosen by time ([proposal](proposal-optimal-paths.md)).
- **3 Workshop features:** run one operation or pass ([draft](proposal-run-one-operation.md)).
- **4 Laser:** the first marks on the user's machine, then text marks ([proposal](proposal-laser.md)).
- **4a Shapes in features:** SVG artwork, parked ([proposal](proposal-svg-engraving.md)).
- **6 UX round:** the design review's open findings.
- **6a Dogfood list:** a responsive Plan mode ([proposal](proposal-plan-worker.md)) and the small rows left.
- **7 Stock and part:** the rest of parts that share one stock ([proposal](proposal-stock-and-part.md)).
- **8 V-carving and inlay:** not designed yet.
- **9 Materials:** built-in presets, 304 stainless among the first ([stub](proposal-materials.md)).

The alpha plan has its own list of what follows it ([After the alpha](alpha.md#after-the-alpha)); copies and real stock in Plan come from there.

## Beside the stages: only on the real machine

These wait for the user and block nothing above: every item with the gate `machine` in [hardening.md](hardening.md#open-items), first the real lid cut (X1), the adaptive test cut (DF1044, [guide](../guides/ac3t-test-cut.md)) and skip and resume (DF226).

## Rules

- New feedback does not jump the queue: it gets a row and a stage first, unless the user calls it urgent ([rule](hardening.md#feedback-rule)).
- Not ordered: [roadmap.md § Later](../roadmap.md#later-unordered). History: the [stages up to the alpha](archive/stages-2026-12.md), the [log](hardening.md#the-log).
