---
title: DFM
section: Terms
aliases: design for manufacturability, DFM check, DFM warning, finding, findings
---

DFM (design for manufacturability) means checking that a design can actually be cut: that a tool fits, a wall is not too thin and no piece comes loose.

## In DFYOM

Design checks the part while you edit it. Each finding names the operation and the value at fault, and usually suggests a fix ("use a corner radius of at least 3.2 mm"); some have a button that applies it. Findings show under the field, in the part summary and in the status bar. A finding is a soft warning (worth a look) or a hard warning (fix it before cutting).

The tool checks compare against the whole tool library, not one machine: with an empty library only the geometric checks run. Typical findings: an inside corner smaller than any tool's radius, a [[loose-piece|loose piece]], a profile with no [[tabs]], a [[split-line|split]] too close to a feature. Cuts that lie only in the [[offcut]] are not checked for corners and tool fit. A [[disabled]] operation is left out of the checks.
