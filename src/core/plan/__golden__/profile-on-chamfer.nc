(Program: Plan 1)
(Setup 1 of 1: Top)
(Stock X 100 Y 100 Z 10 mm on the machine)
(Faces: top up, front towards you, right on the right)
(Work zero G54 X0 Y0: front left on the machine)
(That corner is the front-left corner of the top face)
(Z0 on the top face: the stock surface facing up)
(Tool stays within the stock outline)
(Keep clamps below clearance Z 10 mm)
(Units: mm)
(Tool 1: Wexme 1/4in 1F, dia 6.22 mm, stickout 23 mm)
(Tool 2: 90 V-bit 1/4in, dia 6.35 mm, stickout 11 mm)
(Home the machine first: the stops lift in machine coordinates)
(Generator: DFYOM)
G90 G94 G17 G21
G54
G0 Z10
(Profile 1)
(DFYOM TOOL CHANGE 1: Wexme 1/4in 1F, 6.22 mm flat, stickout 23 mm)
M3 S18000
(Set spindle to 18000 rpm)
M0 ;Set spindle to 18000 rpm
X30 Y35
Z2
G1 Z0 F150
Y44.541 Z-0.5 F600
Y65
X70
Y35
X30
Y44.541
Y54.081 Z-1
Y65
X70
Y35
X30
Y44.541
Y54.081
Y63.622 Z-1.5
Y65
X70
Y35
X30
Y54.081
Y63.622
Y65 Z-1.572
X38.162 Z-2
X70
Y35
X30
Y63.622
Y65
X38.162
X47.703 Z-2.5
X70
Y35
X30
Y65
X38.162
X47.703
X57.243 Z-3
X70
Y35
X30
Y65
X47.703
X57.243
G0 Z2
Z10
(Chamfer 1)
(Tool change to T2: spindle off, retract)
M5
X18 Y18
G53 G0 Z-1
(Stickout 11 mm)
(Stop the spindle)
(DFYOM TOOL CHANGE 2: 90 V-bit 1/4in, 6.35 mm chamfer, stickout 11 mm)
M0 ;Stop spindle, install T2 90 V-bit 1/4in, 6.35 mm, then zero Z
G90 G94 G17 G21
G54
G0 Z10
M3 S18000
(Set spindle to 18000 rpm)
M0 ;Set spindle to 18000 rpm
X39.541 Y31.89
Z2
G1 Z0 F150
X30 Z-0.5 F600
X70
G3 X73.11 Y35 I0 J3.11
G1 Y65
G3 X70 Y68.11 I-3.11 J0
G1 X30
G3 X26.89 Y65 I0 J-3.11
G1 Y35
G3 X30 Y31.89 I3.11 J0
G0 Z10
M5
(Stop the spindle)
M0 ;Stop the spindle
M30
