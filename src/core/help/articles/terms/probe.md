---
title: Probe
section: Terms
aliases: probing, G38.2, probe cycle
---

Probing is moving toward something until a contact is made, then recording where. GRBL does it with `G38.2`.

DFYOM probes in two steps: a faster seek until contact, a small back-off, then a slow touch for a repeatable zero. A [[touch-plate|touch plate]], a [[tool-setter|tool setter]] or a 3D probe can be the contact. If the probe opens on contact, set [[grbl-6|$6]].
