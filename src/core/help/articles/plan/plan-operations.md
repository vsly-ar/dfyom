---
title: Plan operations
section: Plan
aliases: plan operation, machining order, cut operation
---

A plan operation is one design operation (or several equal ones) as the plan cuts it, with its tool, feeds and passes.

## Operation list

Each setup lists its operations in machining order: the order the program cuts them. Each row shows the tool and a marker when the operation has findings. Select a row to open its [[plan-tool|tool]], [[feeds-and-speeds|feeds and speeds]] and [[plan-passes|passes]].

## Clone groups

A copy made by [[clones]] in Design is cut as its group: the instance's row stands for the whole group, so edit the group's operation to change them all. Equal holes and chamfers share one plan operation in the same way.

## Already cut

An operation marked already cut in Design is not in the program, but its material counts as removed, so later operations, links and [[roughing#rest-machining|rest machining]] start from the stock it left. Its row is muted and marked **Cut**; its tool, feeds and order are locked until it is marked not cut again.

## Checks

The plan checks each setup and operation: the travel and feed limits of the [[plan-mode#machine|machine]], tools that fit, workholding collisions, [[plan-setups#alignment-points|alignment points]], [[tool-changes#z-reference|Z references]] and more. An error blocks the setup's [[plan-mode#export|export]]; a warning or a note does not. Each finding names what to change.

## Time by move class

The time estimate is split by what the machine is doing:

| Class       | Moves                              |
| ----------- | ---------------------------------- |
| Cutting     | Cuts and drill cycles              |
| Entry       | Plunges, ramps, leads and links    |
| Non-cutting | Approaches, retracts and traverses |

A large non-cutting share points at the [[plan-setups#links-and-heights|links and heights]].
