---
title: Laser head
section: Library
aliases: laser, laser module, laser preset, engraving laser
---

A laser head is a laser module mounted beside the spindle, on the same Z carriage. The spindle stays the main head. The module is part of the [[library-machine|machine]], on its Laser tab.

## In DFYOM

DFYOM keeps the module's data and presets. A plan can draw [[alignment-aids#laser-marks|witness marks]] with the laser, and Run switches the controller between spindle and laser.

**Add LASER TREE R2** fills in what its maker states: 2 W, 1064 nm, a 0.03 mm spot and a pointer beam. Everything you have to measure stays empty.

## Safety

A beam over 700 nm is invisible and still blinds, also as a reflection from metal. Wear glasses made for the module's wavelength, shield the machine and never leave it running alone.

Switch the laser's supply off while you mill. On many boards the laser socket carries the spindle's signal, so a powered laser fires as soon as the spindle starts. Switch the supply off before you plug the module in or out.

## In Run

Before a program with [[alignment-aids#laser-marks|laser marks]] starts, the pre-flight asks for the **Laser safety** list: goggles for the wavelength, the shield closed, and the air running when the machine has an air output. It is asked at every run, and **Start** waits for it.

The program changes from the spindle to the laser and back (a head change). At each one the run waits with the output off:

1. Switch the supply of the head that has finished off, and tick **Spindle power off** or **Laser power off**. Without the tick the run does not go on.
2. Press **Switch to laser** or **Continue with spindle**.

Nothing burns yet. Before **Start laser** you can check where the marks go:

- **Frame** goes around the marks with the beam off. With a pointer beam you see the path.
- **Focus check** goes to the first mark at its planned height. Jog Z until the spot is sharp, then press **Focus here**: all marks move by that much.
- **Test fire** burns a cross of 2 mm where the beam stands, with the power and speed of the first mark. Jog over scrap first. Stop or Esc ends it, and the run with it.

**LASER** stands in the status bar as long as the controller is in laser mode. The spindle override is the laser's **Power** then, at most 100 %.

DFYOM writes [[grbl-32|$32]], [[grbl-30|$30]] and [[grbl-31|$31]] for the laser and reads them back before anything fires. It keeps the spindle's values first, and puts them back when the laser is done, after Stop, after an alarm, and at the next connection when the cable or the app failed in between. **Spindle settings not restored** means that this did not work: **Restore** tries again, **Keep** leaves the controller as it is.

Before a spindle run the pre-flight reminds you of **Laser power off**. This line and the ticks are left out only when **Own signal measured** is set on the machine.

## Test fire

The **Laser** tab in Run shows the laser of the chosen machine: its offset and focus, and whether the controller is in spindle mode or laser mode. **Test fire…** there burns a cross of 2 mm without a plan. It needs no work zero and no measured offset, because it burns where the beam stands.

1. Home the machine and stop the spindle. Put scrap under the laser.
2. Enter **Power** and **Speed**, or pick a **Preset**. DFYOM suggests no values.
3. Press **Test fire…**, tick the **Laser safety** list, switch the spindle's supply off and tick **Spindle power off**. Press **Start**. The controller goes to laser mode; nothing moves.
4. Now switch the laser's supply on. If the module has a leg, use it to set the height, then raise it before you jog.
5. **Test fire** burns one cross for each click. Jog in between with the beam off.
6. Press **Finish**, switch the laser's supply off and tick **Laser power off**.

Stop, Esc and closing the dialog while it fires end the test fire. A cross takes at most 10 s.

Switch the laser's supply on last and off first: what the board's output does while the controller starts is not known.

**Output was on** means that the controller reported power while DFYOM fired nothing. DFYOM then stops and resets it. Look for a pendant or another program that sends to the machine.

## Over the point

The beam stands beside the spindle by the measured offset. In the **Laser** tab, **Beam** shows where it is in work coordinates, and **Over the point** says which one stands over the place you aim at.

1. Put the laser's leg up.
2. Jog the spindle over the spot, then click **Beam**. The machine goes up, then across, until the beam is where the spindle was. It stays up and the beam stays off.
3. Jog down and look. A jog keeps the side.
4. **Spindle** brings the spindle back.

A second click on the same side moves nothing. A connect, homing, **Go to** and a run set the side to **Spindle**. **Stopped on the way** means that the move did not end: click either side, it still goes for the same point.

## Zero at beam

Use it for work that only the laser does. The beam's place becomes X0 Y0 and the marks land right, even when the stored offset is some millimetres wrong.

1. Click **Beam** and jog until the beam is over the spot. Or jog it there by hand: then a test fire at the spot is needed.
2. **Not fired here** means that you have not tried this place. Fire a cross with **Test fire…** and jog until the burnt cross lies on the spot. The burnt mark counts, not the red pointer, which can stand some millimetres beside the beam.
3. Press **Zero at beam**. Nothing moves, and Z stays: set Z with the leg, as before. **Undo zero change** brings the old zero back.

**X/Y zero: At the beam** in the pre-flight is a warning for a job that also mills: each milled cut is off by the error of the stored offset. Measure the offset, or zero with the spindle.

**Offset changed** means that the offset was edited after this zero. The marks have moved by the difference: set the zero at the beam again.

## Show the marks before a run

**Marks of the setup** in the **Laser** tab shows where the laser marks of the chosen setup land, before you start any run. The beam stays off and the controller stays in spindle mode. Look at the module's pointer or its nozzle.

1. Set the work zero of this setup and put the laser's leg up.
2. Press **Frame…**, read the steps and press **Go**. The machine goes up, across, and around the marks at the travel height, as **Frame** in a run does.
3. Press **Focus check…** and **Go**. The machine goes over the first mark, then down to its focus height.

**Stop**, Esc and **Close** end the move, and the machine stands where it is. Every step is checked before the first one moves.

The way is checked for the tool the program has in the spindle at that point. With another tool, or with one DFYOM does not know, **Go** waits. When the spindle has to be empty, take the tool out and tick **No tool in the spindle**.

A zero set at the beam counts here too: Frame goes around the place where the marks will burn. **No laser marks** means that the chosen setup has none.

## Calibration

**Calibrate…** in Run's Laser tab measures the laser and finds a power and speed. Do the three tests in this order. Each one starts with the tool tip on the test piece, touching it, with the spindle stopped, and asks for the **Laser safety** list.

1. **Offset**: make a small mark with the tool, or use a witness cross, and leave the tip on its centre. After the switch to the laser, jog until the spot lies on the mark and is sharp. **Test fire** burns a cross of 2 mm, so you see the real beam and not only the pointer. **Beam on mark** takes X and Y, **In focus** takes the height. Enter the [[stickout]] and press **Save**.
2. **Focus**: nine short lines burn, each at another height. Pick the thinnest. The front line is the longest and the middle one the second longest, so you can count from them.
3. **Grid**: squares with more power to the right and more speed to the back. Short strokes count the columns and rows. Pick the square that looks right and save it as a preset.

The fields of the grid start at the limits of the laser and the machine. They are no advice for a material.

On **Stock** the plan's stock and workholding are checked. On **Scrap** only the size you enter is checked: look at the clamps yourself.

Closing the dialog while the laser fires stops the run.

## The module

- **Optical power**: the light that leaves the module. Sellers also quote the much higher electrical input.
- **Wavelength**: in nanometres. It decides which glasses protect you and which materials take a mark.
- **Spot size**: the width of the beam in focus.
- **Pointer beam**: a weak visible beam that shows the spot.

## Position

**Offset X** and **Offset Y** are the beam's axis minus the spindle's axis, in machine X and Y. **Focus below nose** is how far the focal point lies below the [[spindle-nose]]; a focal point above the nose is negative. Empty means never measured, which is not 0.

**Focus distance** is from the module's lower face to the focal point. Sources can disagree: for the LASER TREE R2 the manual says 23 mm and the shop page 25 mm, so measure yours.

## Output

In laser mode **Max S** and **Min S** stand in for [[grbl-30|$30]] and [[grbl-31|$31]]. 1000 and 0 are usual for laser files. **Air assist** names the output that runs an air pump: `M8` (flood) or `M7` (mist).

## Check the laser signal

Standard GRBL 1.1 has one [[pwm|PWM]] output. A second socket labelled "laser" is often the same signal on another connector. **Own signal** means the laser socket has a signal of its own, so the laser stays dark while the spindle runs.

1. Switch the laser's supply off, then unplug the laser from the board.
2. Start the spindle.
3. Measure the PWM pin of the laser socket against GND.

About 0 V: the laser has its own signal. Choose **Own signal** and tick **Own signal measured**. A voltage that follows the spindle speed: it is the spindle's signal, so keep **Shared with spindle**.

Choosing **Own signal** alone changes nothing about safety: until you tick that you measured it, DFYOM treats the signal as shared and asks for the power checks.

## Presets

A preset keeps the power, speed and passes that worked on a material and finish. DFYOM has no built-in presets, because the result depends on the module, the focus and the surface: test on scrap. **Interval** and **Angle** are for filled areas.
