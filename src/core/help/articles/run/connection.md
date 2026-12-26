---
title: Connecting to the machine
section: Run
aliases: connect, serial port, USB, baud rate, lost connection
---

Run talks to a [[grbl|GRBL]] controller over USB (a serial port), or to a [[simulation]] of it. Connecting never moves the machine.

## Choosing the target

**Connect to** lists the serial ports this computer sees and the simulation. A real GRBL board shows as a USB serial port: `/dev/tty.usbserial…` or `/dev/tty.usbmodem…` on macOS, `COM3` and up on Windows. If none shows, check the cable (some only charge) and the board's driver, then refresh.

The **baud rate** must match the firmware: GRBL 1.1 uses 115200.

DFYOM remembers the port and baud each [[library-machine|Library machine]] was last connected on, and picks them again when that port is plugged in.

Once connected, the toolbar names the port in short (`Serial · usbmodem1101`); point at it for the full path.

## After connecting

DFYOM reads the controller's [[settings-dump|$$ settings]] and [[build-options|build options]] and compares the settings with the [[library-machine|Library machine]]. A difference, or [[homing]] switched off ([[grbl-22|$22]]), shows as a warning with a **Review** button. The machine is usually in [[alarm]] until you home it.

## Lost connection

If the cable or the controller's power goes during a run, the machine may still move and the spindle may still turn: use the [[emergency-stop|emergency stop]]. **Connection lost** stays in the toolbar until the machine is connected again or you confirm that it stopped. DFYOM tries to reconnect by itself for two minutes. Reconnecting restarts the controller, which stops it and switches the spindle output off; it no longer knows its position, so [[homing|home]] again, then [[resume-from-line|resume]].
