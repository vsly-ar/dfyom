---
title: Resume point
section: Terms
aliases: resume points, safe restart line
---

A resume point is a line where a resumed program can enter safely: the start of an operation, or the start of a pass, the first cut after a retract.

In the middle of a pass the tool is buried in the material, and entering there would plunge it straight into a wall. At a pass start it comes down into air or into its own groove.

## In DFYOM

When you [[resume-from-line|resume from a line]], Run suggests the resume point at or before where the run stopped. A line you type that is not one moves back to the pass start before it, and Run says so. **No resume points found** means you must choose a line yourself.
