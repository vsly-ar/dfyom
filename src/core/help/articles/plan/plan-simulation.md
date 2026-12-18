---
title: Plan simulation
section: Plan
aliases: material removal, stock removal, scrub
---

With an operation selected in Plan, **Simulation** in the canvas control cuts a simulated stock along the operation's passes, so you see what the toolpath removes before any gCode leaves DFYOM.

## What it cuts

**Scope** chooses what is played: **Operation** plays every pass of the operation, **Pass** only the pass shown in the inspector (a shared pass with all its operations), **Setup** every pass of the operation's setup in machining order, so its tool changes show. Everything machined before it is already cut when it starts: the earlier passes of the setup and the earlier setups, in the machining order the program has. The cut is the [[simulation|Run simulation]]'s: the same grid, the same sweep of the tool's shape, [[g0|rapids]] included. The tool changes, the links between operations and the program's start and end are not played.

## Time and playback

The time is the plan's estimate of the machine's time, with its [[acceleration]] (an assumed one when the machine has none). **Play** runs it at the **Speed** chosen; drag the time to see the stock at any point, or step it with the arrow keys. The ticks on the time mark where each pass starts; a taller tick with a notch marks a tool change (its tooltip names the tool, "T2 · Flat 6"). With the time focused, **Page Down** and **Page Up** jump to the next or previous mark. The time counts no tool change.

## The panel

A panel on the canvas's left follows the time. **Tool** shows the tool cutting **Now** (its diameter and type, its planned stickout with the stickout the deepest cut needs, red when too short, and its holder; **No holder** when neither the tool nor the machine has a collet nut size, so none is drawn) and the **Next** tool after a change with the time to it. **Pass** shows the pass cutting **Now** with its time span and the **Next** pass with the time to it. Click a pass to go to its start, the next tool to go to the change. The panel's button folds it to a narrow strip.

## Stock

The panel's **Stock** chooses the stock the scope starts from: **Cut so far** (every pass before it already cut, earlier setups and the operations marked cut included) or **Raw** (the blank, to see everything the scope removes). **Laying stock** shows while it is cut up to the start; **Side setups** when an earlier side setup's cut is only partly in it.

In the 3D view, the **Stock cut so far** button beside the views draws the stock as it is when the selected operation starts, the same as the Simulation's cut so far, instead of the part and the in-process stock. The window keeps it.

## Show

The panel's **Show** switches choose what the view draws while the simulation plays: the **Tool**; its **Holder** (the collet nut and a stub of the spindle body); the tool's **Projection** on the stock top; the **Toolpath ahead** of the time and the **Toolpath behind** it (dimmed); the **Rapids**; the setup's **Other toolpaths**, faded; the simulated **Stock**; the design **Part** as a see-through ghost, to see what is left to cut; the **Workholding**. The window keeps them.

## Limits

The simulated stock is cut from the top or from the bottom: a side setup cannot be simulated yet (a [[plan-setups#tilted-setups|tilted setup]] plays on the stock model instead, **Tilted**), and an earlier side setup's cut is in the stock only where it opens the top or the bottom. A toolpath that is not current is simulated as last generated and marked **Outdated**.
