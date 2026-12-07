---
title: Missing and extra material
section: Terms
aliases: missing material, extra material, over-cut against the reference, under-cut against the reference
---

Missing and extra material are the two ways a part can differ from its reference model: missing where the design cuts away material the reference has, extra where it leaves material the reference does not have.

Missing material is an over-cut: it cannot be put back, so fix it before cutting. Extra material is an under-cut: it can still be cut away by another operation or a smaller tool.

## In DFYOM

**Compare** in the [[reference-tools|Reference tools]] colours the part red where material is missing and blue where there is extra, and lists the regions, each with its worst deviation and the operation that cuts it ("Missing 0.42 mm · Pocket 1"). Differences within the **Threshold** count as equal. See [[reference-model|Reference model]] and [[geometric-deviation|geometric deviation]].
