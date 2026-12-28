(Program: Plan 1)
(Setup 1 of 1: Top)
(Stock X 80 Y 50 Z 12 mm on the machine)
(Faces: top up, front towards you, right on the right)
(Work zero G54 X0 Y0: front left on the machine)
(That corner is the front-left corner of the top face)
(Z0 on the top face: the stock surface facing up)
(Tool stays within the stock outline)
(Keep clamps below clearance Z 10 mm)
(Units: mm)
(Tool 1: Chamfer 6 tip 0, dia 6 mm, stickout 9 mm)
(Generator: DFYOM)
G90 G94 G17 G21
G54
G0 Z10
(Chamfer 1)
(DFYOM TOOL CHANGE 1: Chamfer 6 tip 0, 6 mm chamfer, stickout 9 mm)
M3 S18000
(Set spindle to 18000 rpm)
M0 ;Set spindle to 18000 rpm
X40 Y20.5
Z2
G1 Z-0.5 F1000
G3 Y29.5 Z-0.875 I0 J4.5 F2743.2
Y20.5 Z-1.25 I0 J-4.5
Y29.5 Z-1.625 I0 J4.5
Y20.5 Z-2 I0 J-4.5
Y29.5 I0 J4.5
Y20.5 I0 J-4.5
Y25 I0 J2.25
G0 Z10
M5
(Stop the spindle)
M0 ;Stop the spindle
M30
