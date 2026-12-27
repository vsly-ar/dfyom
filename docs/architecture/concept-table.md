# Concept table

Status: implemented 2026-12-27 ([alpha.md stage 4](../plans/alpha.md#stage-4--file-rules-and-ids), item 5) · Terms: [glossary](../glossary.md) · Code: `src/core/plan/concepts/`

Every kind of feature and operation in Design against every concept that places, repeats, divides or turns it. A cell is one of:

- **Correct** (✓): the replayed gCode leaves what the design says, no more and no less, within the [tolerances](#the-check).
- **Refused** (a letter): the app says why in Design or Plan, before gCode is exported.
- **Wrong**: neither. That is a bug, because it can spoil a part. A wrong cell gets a fix or a row in the [backlog](../plans/hardening.md), and its letter here.

**None of this was cut on a machine.** The table is about programs, not about cutting.

## The table

| Feature                      | plain | frame | clone | mirror | tile | second side | plane | split | mark | neighbour |
| ---------------------------- | ----- | ----- | ----- | ------ | ---- | ----------- | ----- | ----- | ---- | --------- |
| facing                       | ✓     | ✓     | a     | a      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| facing of an area            | ✓     | ✓     | a     | a      | ✓    | ✓           | b     | g     | ✓    | ✓         |
| pocket                       | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| drilling                     | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| outside profile              | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | b     | ✓     | ✓    | ✓         |
| outside profile without tabs | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| inside profile               | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| chamfer                      | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | c     | ✓     | ✓    | ✓         |
| line                         | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| line cut with an end mill    | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| mark                         | ✓     | ✓     | ✓     | ✓      | e    | ✓           | d     | f     | ✓    | ✓         |
| surface finish               | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | f     | ✓    | ✓         |
| hole                         | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| clones                       | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| pattern                      | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| engraving                    | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |
| joint                        | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | b     | ✓     | ✓    | ✓         |
| edge break                   | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | c     | ✓     | ✓    | ✓         |
| text                         | ✓     | ✓     | ✓     | ✓      | ✓    | ✓           | ✓     | ✓     | ✓    | ✓         |

| Letter | Refused because                                                                                                     | Where  |
| ------ | ------------------------------------------------------------------------------------------------------------------- | ------ |
| a      | A facing cannot be cloned (`clonesSourceKind`)                                                                      | Design |
| b      | On a plane a facing takes the whole plane, and a through profile holds no tabs: set Tabs to 0 (`planeOperation`)    | Design |
| c      | A chamfer on a plane bevels a round edge only (`planeChamferEdge`)                                                  | Design |
| d      | The laser does not mark a tilted setup yet (`tilted`)                                                               | Plan   |
| e      | The laser does not mark a tiled setup yet (`tiled`)                                                                 | Plan   |
| f      | It lies across a split: Design names it and the pieces are made **without** it. Inside one piece it is carried over | Design |
| g      | A facing of an area is not carried to the pieces: Design names it and the pieces are made **without** it            | Design |

f and g do not stop the export of the pieces: the warning is the only thing that tells.

### Rows

A row is a small asymmetric example (`features.fixture.ts`), so that a turned, mirrored or swapped one shows. A test fails while a kind of the registry (`OperationDtoSchema`, `BUILT_IN_KIND_NAMES`) has no row. A kind with behaviours that differ has several: a facing of the whole face or of an area, a profile outside (with and without tabs) or inside, a Line cut with a V-bit or an end mill.

### Columns

| Concept     | What the cell does (`concepts.fixture.ts`)                                            |
| ----------- | ------------------------------------------------------------------------------------- |
| plain       | The example on a block of its own size                                                |
| frame       | The part is smaller than its stock and stands away from its corner                    |
| clone       | A second copy beside it, set off in both directions                                   |
| mirror      | A mirrored copy about a line                                                          |
| tile        | The part is longer than the machine's travel; the seam runs through the example       |
| second side | The example on the bottom, a pocket on the top: two setups                            |
| plane       | On a user plane tilted by 10°, faced first                                            |
| split       | A split line through the example; both pieces are planned                             |
| mark        | A [mark](../modes/design-mark.md) for the laser beside the example, in the same setup |
| neighbour   | Two parts on one stock, the same example in each, one plan                            |

## The check

1. The feature is added through the commands, planned with the defaults and exported, setup by setup. The app's own [overcut check](stock-model.md#overcut-check) must be content too.
2. The **program's text** is replayed on a height field of 0.2 mm ([stock oracle](../conventions/testing.md#stock-oracle)); the laser's strokes are drawn on a second one.
3. What is left is compared with the **plain example's solid**, evaluated from its own design and moved by the test to where the concept must put each copy. The planner's and the splitter's idea of the design is not asked. Heights of the plain examples are tied to numbers read by hand (`probes`).

| Tolerance                | Value                                                                      |
| ------------------------ | -------------------------------------------------------------------------- |
| Sideways                 | 0.1 mm                                                                     |
| Height                   | 0.05 mm; 0.02 mm for a surface finish                                      |
| Tabs                     | Anywhere in the slot, at the right height; hollow ends by the tool's round |
| Surface finish           | Up to 12 % of its area may stay bare (round spots)                         |
| Drawn lines of the laser | One cell (0.2 mm) beside the line                                          |

### Proof

`table-proof.test.ts` spoils programs on purpose (walls 0.25 mm too far out, 0.3 mm to the side, 0.1 mm too deep or too shallow, a pass left out, lines drawn aside) and exports them past the overcut check: the cell must fail each time.

### What it cannot see

- Undercuts, and the walls below an edge: a height field holds the highest point of each column only.
- Errors under the tolerances, and features smaller than about 0.4 mm.
- Travel, rapids, clamps, feeds, the order of cuts, and whether a loose part moves: other checks and tests.
- An error in the plain example's own solid where no probe stands: program and design come from the same evaluation there.
- How many tabs there are, and where.
- Two concepts at once (a clone on a plane, a framed part that is split), other angles, sizes, tools, units or pass settings than the example's.
- What the machine, the tool and the material do.

## Running it

`concepts.test.ts` has one quick cell of each column (T1). The columns are in `table-*.test.ts` and the proof in `table-proof.test.ts`, all `heavy` (T3): `npx vitest run --project core src/core/plan/concepts`. A new kind gets its example in `features.fixture.ts`, its exceptions in `table.fixture.ts` and its row above; `concepts.test.ts` compares the table here with the code.
