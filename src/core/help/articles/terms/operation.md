---
title: Operation
section: Terms
aliases: operations, cutting operation, op
---

An operation is a single cutting action: a facing, a pocket, a drilling, a profile, a chamfer or a line.

## In DFYOM

Operations are the rows of the [[design-navigator|operation list]], in the order they are cut. Each sits on a [[face-target|face]], names the tool it needs ([[tool-choice|tool choice]]) and has its own sizes in the inspector. The kinds: [[facing]], [[pocket]], [[drilling]], [[profile]], [[chamfer]] and [[line-operation|line]].

A [[feature]] makes and owns operations of its own (its owned operations): you edit the feature's sizes, not each of them. An operation can be [[disabled]] or marked [[already-cut|already cut]]. Plan turns each operation into passes for the machine.
