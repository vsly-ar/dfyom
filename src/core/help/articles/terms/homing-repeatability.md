---
title: Homing repeatability
section: Terms
aliases: repeatability test, homing accuracy
---

Homing repeatability is how closely repeated [[homing]] cycles bring the machine back to the same physical position.

## In DFYOM

**Test homing repeatability…** in Run's calibration tools homes several times and probes the same fixed target after each homing: a touch plate, a corner plate, or a block with a square corner. The spread per axis shows how well homing returns; under 0.02 mm passes. A larger spread points to loose switches, dirt on a switch or lost steps.

**Check for lost steps** probes the target once more after a run, without homing: a drift from the test means the machine lost steps while cutting. A failed test makes a saved [[bed-map|bed map]] stale.
