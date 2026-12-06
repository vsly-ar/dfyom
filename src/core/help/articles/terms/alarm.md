---
title: Alarm
section: Terms
aliases: alarm state, ALARM, alarm lock, alarm code
---

An alarm is GRBL's locked state: the controller refuses motion until you clear it, because the position may be wrong or something unsafe happened.

## Common alarms

| Code | Meaning                                                              | What to do                                             |
| ---- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| 1    | Hard limit: a [[limit-switch                                         | limit switch]] was hit while moving                    | The position is lost: reset, back off the switch, home |
| 2    | Soft limit: a move would leave the [[travel]]                        | Nothing moved; reset and fix the move or the work zero |
| 3    | Reset while moving                                                   | Steps may be lost: home again                          |
| 4, 5 | Probe failed: already touching, or no touch within the distance      | Check the plate and its clip, then probe again         |
| 8, 9 | Homing failed: pull-off did not clear the switch, or no switch found | Check the switches and [[grbl-27                       | $27]]                                                  |

After switching on with [[homing]] enabled, GRBL starts in alarm too: home to clear it.

## In DFYOM

The alarm panel names the alarm and the next step. **Home** clears it and finds machine zero. **Unlock** (`$X`) clears it without homing, for jogging off a switch; see [[unlock-and-reset]]. After a hard limit, **Unlock and back off** moves off the pressed switch when its direction is known.
