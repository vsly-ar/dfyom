---
title: Tool choice
section: Design
aliases: tool requirement, auto tool, tool lock, generalized tool
---

Each operation names the tool it needs; DFYOM picks a matching Library tool or you choose one.

## In DFYOM

The **Tool** field of an operation lists the Library tools of a [[tool-type|type]] that can make it, the ones that fit first. Plan cuts with that tool, at its [[cutting-presets|preset]]'s feeds and speeds. A tool that is too wide for a corner, a slot or the hole, or too short for the depth, is listed with the reason it does not fit.

## Automatic or locked

Unlocked, DFYOM chooses on Apply: it keeps the current tool while it fits, else takes the best fitting Library tool. The line under the field says **Chosen automatically**, and its (i) says why a tool changed. Choosing a tool yourself locks it (**Chosen by you**): it is never replaced, and if it stops fitting the field shows a warning. Unlock hands the choice back.

## Generalized tools

Without a fitting Library tool, the operation keeps a generalized tool: only a type and a [[tool-diameter|diameter]], such as a 1/4″ flat end mill. Plan uses a Library tool that matches it. **Add to library** or **New tool…** creates the real tool.

## When no tool fits

Make the feature fit a tool you have (a larger corner radius, a wider slot), or add the tool to the Library. A tool's [[flute-length|flute length]] must reach the depth of the walls it cuts.
