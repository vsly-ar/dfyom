# 0024 – Move roles in the neutral layers, one post now

Status: accepted · Date: 2026-12-04 · Plan: [proposal-toolpath-ir.md](../plans/proposal-toolpath-ir.md) (MQ1–MQ11 accepted by the user with every recommendation, TG #627; hardening DF225) · Spec: [plan-v0.1.md § Move roles](../modes/plan-v0.1.md#move-roles), [grbl.md § Input boundary](../architecture/grbl.md#input-boundary)

## Context

The user asked whether DFYOM knows which gCode moves cut and which only travel, and whether there is a layer between toolpath generation and gCode (TG #616/#618), after a V-bit crashed into uncut stock of the next tile on the way to its chamfer (DF224). Two neutral layers already exist: the `Toolpath` (moves in the setup's WCS, from the generators) and the `MachiningProgram` (blocks, from the export, read by the GRBL post). Neither says what a move is for; checks, colours and resume points guess it from the motion (rapid or fed, the direction of Z).

Options weighed in the proposal: (a) add a role to the moves and blocks of the two existing layers; (b) a third layer between them (chains of passes with entry and exit points, linked later). For the post: nothing, a seam only, or a `PostProcessor` interface with a second post.

## Decision

1. **Roles in the two existing layers** (MQ1 a). Every `rapid`, `line` and `arc` move carries a required `role`; `drill` moves are `drill` by kind. No third layer.
2. **Ten roles in three classes** (MQ2): cutting `cut`, `drill`; entry and transition `plunge`, `ramp`, `leadIn`, `leadOut`, `link`; non-cutting `approach`, `retract`, `traverse`. `ROLE_CLASS` in `src/core/toolpath/model.ts` holds the classes. The pass kind (`rough`/`finish`/`drill`) stays beside the role.
3. **Set where the move is made.** `MoveBuilder.rapid`, `line` and `seg` take the role, typed so a rapid can only be `approach`, `retract`, `traverse` (or `drill` inside an expanded cycle) and a fed move anything but `traverse`. Every transform keeps the role of the moves it splits, turns or reverses and gives the moves it writes the role they mean.
4. **Roles after the post travel in a side channel** (MQ7 a, slice R2): blocks get `role` and `op`, the post returns a line → block map and Run gets the roles with the program. The `.nc` file does not change.
5. **One post now, a seam only** (MQ8 b, slice P1): drill cycles reach the post as one block, the export gets neutral names; a `PostProcessor` interface and a second post wait until a user owns a non-GRBL controller.

## Consequences

- Roles are metadata: the post and the toolpath goldens ignore them, so every `.nc` and toolpath golden stays byte-equal. Each generator golden gets a `*.roles.txt` twin, and a role oracle (`roleViolations` in `testing/rules.ts`) checks each role against its geometry on every generator test.
- The travel invariant (TV-1, slices T1–T2), colours by role (U1), time by class (U2) and resume points (U3) build on the roles instead of on guesses. DF224's travel check stays motion-based until T1.
- Hand-built moves (tests, fixtures, transforms) must state a role; the compiler finds every one.
- Files exported and reopened as external gCode have no roles; Run keeps today's heuristics for them.
