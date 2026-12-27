---
title: Plan operations
section: Plan
aliases: plan operation, machining order
---

A plan operation is one design operation (or several equal ones) as the plan cuts it, with its tool, feeds and passes.

## Operation list

Each setup lists its operations in machining order: the order the program cuts them. Each row shows the tool and a marker when the operation has findings. Select a row to open its [[plan-tool|tool]], [[feeds-and-speeds|feeds and speeds]] and [[plan-passes|passes]].

**Show in Design**, in the inspector's header and in the row's menu, opens the design operation or feature that a plan operation cuts. **Show in Plan** in Design leads back.

## Clone groups

A copy made by [[clones]] in Design is cut as its group: the instance's row stands for the whole group, so edit the group's operation to change them all. Equal holes and chamfers share one plan operation in the same way.

## Already cut

An operation marked already cut in Design is not in the program, but its material counts as removed, so later operations, links and [[roughing#rest-machining|rest machining]] start from the stock it left. Its row is muted and marked **Cut**; its tool, feeds and order are locked until it is marked not cut again.

## Mark one pass as cut

When only a part of an operation is already gone, such as a pocket whose roughing was cut elsewhere, mark just that pass: right-click it in the [[plan-passes#the-pass-list|pass list]], or in Run's list before a run, and choose **Mark as cut**. The program leaves the pass out, its tool is not asked for when nothing else uses it, and its material counts as gone from the stock. Passes the program cuts in one go, such as Clearing and Walls, are marked together. The mark belongs to this plan; the design does not change.

Check the piece on the machine first. A finish takes only what its roughing left, so in a pocket that is still full it would cut far too deep. **Start run?** therefore names the marked passes each time. On the next blank they are not cut: choose **Clear marks** beside the warning, and the whole program runs again. It works in a finalized plan too. With **New piece** chosen the run does not start while marks are left.

A marked pass is locked. When the design, the stock, the tool or the finishing allowance changes, the mark no longer fits: the pass is cut again and a check says so. Look at the piece, then mark it again or drop the mark.

## Checks

The plan checks each setup and operation: the travel and feed limits of the [[plan-mode#machine|machine]], tools that fit, workholding collisions, [[plan-setups#alignment-points|alignment points]], [[tool-changes#z-reference|Z references]] and more. An error blocks the setup's [[plan-mode#export|export]]; a warning or a note does not. Each finding names what to change; **Show in Design** on it opens the operation where its shape is edited.

## Time by move class

The time estimate is split by what the machine is doing:

| Class       | Moves                              |
| ----------- | ---------------------------------- |
| Cutting     | Cuts and drill cycles              |
| Entry       | Plunges, ramps, leads and links    |
| Non-cutting | Approaches, retracts and traverses |

A large non-cutting share points at the [[plan-setups#links-and-heights|links and heights]].
