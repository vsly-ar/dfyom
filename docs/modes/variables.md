# Project variables

Status: implemented (FR7, 2026-12-17) · Design: [proposal-fits-and-repeats.md § 4. Project variables](../plans/proposal-fits-and-repeats.md#4-project-variables) (accepted; FRQ5 (a): the project) · Builds on: [quantities.md § Expressions](../architecture/quantities.md#expressions-and-references), [design.md](design.md), [features.md](features.md) · Help: `src/core/help/articles/design/variables.md` · Terms: [Project variable](../glossary.md)

A project variable is a named value (`wall`, `lid_gap`) that formulas in Design use. Changing it changes every field that uses it, in one undo step. The rules and their reasons are in the [proposal](../plans/proposal-fits-and-repeats.md#4-project-variables); this page records how FR7 is built.

## Model

| Piece      | Where                                                                     | What                                                                                                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Record     | `VariableDtoSchema` in `src/core/design/variables.ts`                     | `{ id: var<n>, name, value: Quantity }`, at most 200. `ProjectDoc.variables` (in `project.json`) and `DesignSnapshot.variables` of a plan                                                                                        |
| Table      | `VariableTable`                                                           | Loaded with the part (`LoadedPart.variables`; a plan's part loads the plan's copy); resolves bare names only                                                                                                                     |
| Resolver   | `SurfaceTable.resolver(index, variables)` (`src/core/design/surfaces.ts`) | A dotted name is a surface, a bare name a variable. Every design resolver passes the part's table (required argument; a test checks that no call leaves it out)                                                                  |
| Dependency | `designGraph` / `recalculateVariables`                                    | A variable is an external input of the part's graph: `affectedBy([names])` gives every parameter that uses it, then everything that reads those through surfaces. `operationReferences` skips bare names (they are not surfaces) |

### Kinds

A variable is a plain number, a length or an angle: the first of these that reads what was typed (`readVariableValue`). `3` is a plain number, `3 mm` a length, `15°` an angle, `wall / 10` the kind of `wall`. The kind is read again from the source whenever the value is evaluated, so `lid_gap = wall / 10` follows `wall` from `3` to `3 mm`.

A plain number is used as if typed in the field: the expression evaluator reads a referenced scalar as a bare number (`src/core/expression/evaluate.ts`). So `n = 3` is 3 mm in a mm part's length field, 3 in in an inch part's, and 3 in a count. A length in a count field is refused (`expression.dimension`), as typing `3 mm` there is.

A tolerance on a variable spreads through formulas like any other (worst case), but it is not [written in the field](fits.md#model): `diameter: bore` with `bore = 22 +0.02/+0.01` is cut at 22; `bore +0.02/+0.01` in the field is cut at the middle.

### Names

A letter, then letters, digits or `_`; up to 32; unique ignoring case (a name finds its variable ignoring case). Not a unit spelling (`mm`, `in`, `W`, …) and not `stock`, `tool` or `machine` (`nameRefusal`). A variable's value may use other variables but no surface (`variableSurface`): a variable never depends on one part's operation order.

## Commands

`project.variable.set { name, value?, rename? }` (`src/core/design/variable-commands.ts`), one document command, so one undo step:

| Case   | Args                  | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add    | a new `name`, `value` | Appended as `var<n>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Change | `name`, `value`       | The variables are evaluated again in dependency order (`evaluateVariables`; a cycle is `expression.cycle` with the chain `a → b → a`). Every part that uses a changed one follows (`followPart`): shape items (as `design.shape.update` checks them, Round follows), other part fields (planes, split), operation parameters and their surface dependants, features (expanded again), then every operation's constraints. Any refusal leaves the document as it was; issue paths start with `parts.<id>` |
| Rename | `name`, `rename`      | Every stored formula of the parts (not pieces: the split follow regenerates them), the reference models and the other variables is rewritten (`renameInSource`, whole references only). Values do not change, so plans stay up to date (they compare by value). A formula (of a part or another variable) the new name makes longer than 256 is refused                                                                                                                                                  |
| Delete | `name`, `value: null` | Refused while used (`design.referenced`, rule `variableUsed`, `params.users`: `parts.part1.operations.pocket1.depth`, `variables.lid_gap`)                                                                                                                                                                                                                                                                                                                                                               |

`project.variable.list` lists name, value as typed, kind, exact value (mm, degrees or the number) and uses. Uses leave out the owned operations of features (they repeat the feature's fields); a delete looks at them too.

Document hooks follow as after any edit: Clones, patterns, split pieces, edge breaks.

## Plans

A plan's design copy takes the variables as they are (`takeDesignSnapshot`), so a plan-only edit (`plan.design.operation.update`) evaluates against the copy. A changed variable makes the plan out of date through the parts' values, like any design edit; already-cut marks stay. Plan fields (feeds, passes) take no variables: a plan field formula would change a plan without a plan edit.

## UI

The **Variables** group in Design's navigator shows each variable as `name = value` with a row menu, and under it a muted line: a formula's result (`= 0.3 mm`) and the uses (`2 uses`, the users in its tooltip; a formula of another variable counts). The names and values are labels (DF1534): a click on the row, or Edit… in its menu, opens **Edit variable**, a dialog with Name and Value, a formula's result as typed and the users; [+] opens the same dialog as **Add variable** (`VariableDialog.tsx`). Both fields go in one command, one undo step; a refusal shows at its field, the dialog stays open, and Cancel or Escape changes nothing. The row menu also deletes (disabled while used, the users in its reason). Screenshots: `e2e/variables.e2e.ts` with `DFYOM_SHOTS`. Quantity fields in Design and the Shape Editor read the variables (`VariablesContext` around their `QuantityInput`s) and offer their names while a name is typed; a field that uses one shows its value as other formulas do.

## Data

`variables?: [{ id, name, value }]` on the project and on a plan's design copy. Existing projects: absent = none. No `schemaVersion` change ([pre-alpha](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)).

## Room in `tools/list`

`library.machine.add` lists its nested groups `probe`, `holder`, `bed` and `laser` as "As library.machine.get shows; in full at dfyom://schema/library.machine.add" (`MACHINE_FIELDS_HELP`); the full schema still validates and a refusal names the expected field (`library/commands.test.ts`). Measured with the two variable tools: see [the proposal's budget](../plans/proposal-fits-and-repeats.md#room-in-toolslist).
