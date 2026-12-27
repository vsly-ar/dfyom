---
title: Run journal
section: Terms
aliases: journal, run record
---

The run journal is DFYOM's record on disk of the running job, kept so a run can be recovered after a lost connection, a crash or a power cut.

## In DFYOM

While a program runs, DFYOM writes what it needs to continue: which program it is, how far it got, the last position and the work offset. A crash or power loss of the computer loses at most about a second of it. At the next start, Run offers the run the last session left interrupted, and the journal's position helps you [[resume-from-line|resume from a line]] at the right [[resume-point|resume point]].

A journal that cannot be read is kept under another name and DFYOM says so at the start; that run cannot be continued from where it stopped.

There is one journal per app instance, since one instance drives one machine.
