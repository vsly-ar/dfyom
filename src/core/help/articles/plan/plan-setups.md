---
title: Setups
section: Plan
aliases: setup, up face, links, tilted setup, fixture height, sine vise, angle plate, wedge
---

A setup is one way the stock sits on the machine: one face up, clamped once, zeroed once, with its own gCode program.

## Up face

The up face is the stock face that looks at the spindle. A plan makes one setup per direction the design cuts from (top, bottom, a side); the operations of that direction go into it. Z0 is on the up face.

With a setup or one of its operations selected, the 3D view shows the stock as it sits on the machine for that setup: bottom up, on its side or turned, with its toolpaths and work zero on top. The chip at the bottom right names it ("Setup 2 · Bottom up"). A top setup that is not turned is shown as in Design.

## Turning the stock

**Turn the stock** says how the stock goes from the setup before to this one, as you stand at the front of the machine: over (front edge to the back, or left edge to the right), tipped onto a side, or round on the table. The pictures show the stock as it lies before each step, with the edge that goes over in colour. The setup change in Run shows the same.

The program's header names it from setup 1: "flip about X" is over with the front edge to the back, "flip about Y" with the left edge to the right.

## Tilted setups

A [[face-target#planes|plane]]'s operations get a setup of their own, named after the plane: the stock sits tilted so the plane looks at the spindle, Z0 on the plane. With the setup or one of its operations selected, the scene shows the stock as it lies on the machine: tilted on its **fixture**, the plane level. The setup row and the plane read the face first: "Front · 20° · Top edge".

- **Fixture**: what holds the stock at the angle: a sine vise, an angle plate or a wedge (the default). The scene draws its type: a wedge, an angle plate with its upright, or a sine vise with its rolls and gauge blocks. No clamps or vise items in this setup; the fixture is its workholding.
- **Fixture height**: how far the fixture lifts the stock's lowest corner above the table. The Z headroom and travel checks need it; while it is unknown they warn.

The setup's operations start where the material is: what the setups before it (and its own earlier operations) already cut is not cut again in the air. Links between its operations come down over the area the tool has already cleared, as on a flat setup; the **clamp height** counts from the stock's highest point.

Simulation plays a tilted setup on the stock model: the stock as it lies on the plane, cut along the toolpath as you play or drag the time, at the display's grid, with the tool and a red ring where a rapid cut material (**Tilted**). Run shows the setup with its fixture; the [[simulation|Run simulation]] lays the stock on the fixture at the setup change and cuts it as it lies. Alignment probing is for flat setups only.

## Work zero

The point the program's X/Y zero (G54) is set on. By default it is the stock's corner front left on the machine, as you stand in front of it. Which corner of the part lies there changes with the setup: after turning the board front to back it is the back-left corner of the bottom. DFYOM names the place on the machine first and the part's corner after it, in the setup, in Run and in the program's header. You can move the zero anywhere, also outside the stock, so parts of the program may run in negative X/Y. Run's [[set-xy-zero|Set X/Y zero]] is where the operator sets it on the machine. See [[work-coordinates]].

## Rotation

Turns the stock on the table in quarter turns, for example so the long side runs along the machine's longer axis. The toolpaths turn with it.

## Alignment points

Points on the stock the spindle visits after zeroing, so the operator can check the stock sits where the plan expects: stock corners and edges, holes and corners cut by an earlier setup, or [[alignment-aids|alignment aids]]. A point must exist and be reachable from above when the setup starts. Points far apart show a small turn of the stock best. A setup after the first without points gets a note.

In Run, the setup starts once its alignment is confirmed. **Align in the Run panel** visits the points one by one; **Skip alignment**, in the setup-change window and in Start run?, confirms without checking them and moves nothing. Resuming a run that stopped only suggests the check. Set X and Y zero first: a new X or Y zero asks for the alignment again.

## Links and heights

- **Clearance height**: where the tool travels between operations, at tool changes and at the start and end. By default 10 mm above the stock top, or higher over tall [[plan-workholding#margin-and-clearance|workholding]].
- **Retract height**: where the tool lifts to inside an operation, by default 2 mm above the surface it cuts.
- **Links**: **Minimum** moves between operations low over the already-cut stock, as low as it is safe; **Full** always goes up to the clearance height.
- **Clamp height**: in a setup without workholding items, the height links keep over the stock outside the area already cut.

See [[safe-height]].

Typical: clearance 10 mm, retract 2 mm, links Minimum.

## Laser module

On a machine with a laser beside its spindle the module also hangs there while the spindle cuts. **Mounted** (the default) checks it against the stock and the workholding: a nozzle that hangs lower than the cut allows is an error, and a missing nozzle distance a warning when it could hit. DFYOM does not know the module's size: it takes 40 mm around the beam, solid from the nozzle up.

More stickout, a module mounted higher or a moved clamp gives it room. When you take the module off for the milling, choose **Taken off**: the checks go away, the program says so at its start, and it stops before the laser works so you can mount the module, with its supply off, and check its focus. Set it for each setup. See [[laser-passes]].

A setup that mills nothing, only laser work, has no module field: nothing milled can meet the module.

## Z0 by

A setup that mills nothing, only laser work, still needs Z0. By default the **Laser leg** takes it: with no tool in the spindle, lower the laser module's leg onto the stock, touch off or probe Z there, and raise the leg. Z0 is then the focus on the surface, and the laser's heights count from it. The spindle never starts.

Without a leg, choose a tool instead: you put it in only to zero Z with, and the focus counts from its tip, so set it to exactly its **Z0 tool stickout**: empty, the plan's recommended [[stickout]] for that tool; one you set counts wherever the plan uses the tool. The program asks for the tool when it is not already in the spindle; you can take it out before the laser runs.

## Z headroom

Whether the machine's Z travel leaves room above the clearance height for every tool of the setup, worked out from the machine's Z sizes. It reads **Not checked** until the machine has the sizes it needs.

## Past the stock

How far the tool reaches past each side of the stock, so you can keep clamps clear of those sides. Known once the toolpaths are generated.

## Setup time

The estimated time of the setup's program without tool changes, with its split by [[plan-operations#time-by-move-class|move class]]. Known once the toolpaths are generated.

## Merging setups

Two setups of the same face can be merged into one from the setup's menu. Two setups of the same face are useful when the clamps must move half-way through.
