(Program: Plan 1)
(Setup 1 of 1: Top)
(Stock X 100 Y 100 Z 10 mm on the machine)
(Faces: top up, front towards you, right on the right)
(Work zero G54 X0 Y0: front left on the machine)
(That corner is the front-left corner of the top face)
(Z0 on the top face: the stock surface facing up)
(Cuts go 0.4 mm below the stock: spoilboard under it)
(Tool reaches past stock: left 8.4, right 8.4 mm)
(Keep clamps clear of those sides, below clearance Z 10 mm)
(Units: mm)
(Tool 1: 90 V-bit 1/4in, dia 6.35 mm, stickout 11 mm)
(Tool 2: Wexme 1/4in 1F, dia 6.22 mm, stickout 23 mm)
(Home the machine first: the stops lift in machine coordinates)
(Generator: DFYOM)
G90 G94 G17 G21
G54
G0 Z10
(Chamfer 1)
(DFYOM TOOL CHANGE 1: 90 V-bit 1/4in, 6.35 mm chamfer, stickout 11 mm)
M3 S18000
(Set spindle to 18000 rpm)
M0 ;Set spindle to 18000 rpm
X-5.175 Y25.11
Z2
G1 Z-0.5 F150
X0 F600
X100
X105.175
G0 Z10
(Line 1)
(Tool change to T2: spindle off, retract)
M5
X50 Y63
G53 G0 Z-1
(Stickout 23 mm)
(Stop the spindle)
(DFYOM TOOL CHANGE 2: Wexme 1/4in 1F, 6.22 mm flat, stickout 23 mm)
M0 ;Stop spindle, install T2 Wexme 1/4in 1F, 6.22 mm flat, then zero Z
G90 G94 G17 G21
G54
G0 Z10
M3 S18000
(Set spindle to 18000 rpm)
M0 ;Set spindle to 18000 rpm
X-5.11 Y22
Z2
G1 Z-0.495 F150
X0 F600
X100
X105.11
Z-0.99 F150
X100 F600
X0
X-5.11
Z-1.486 F150
X0 F600
X100
X105.11
Z-1.981 F150
X100 F600
X0
X-5.11
Z-2.476 F150
X0 F600
X100
X105.11
Z-2.971 F150
X100 F600
X0
X-5.11
Z-3.467 F150
X0 F600
X100
X105.11
Z-3.962 F150
X100 F600
X0
X-5.11
Z-4.457 F150
X0 F600
X100
X105.11
Z-4.952 F150
X100 F600
X0
X-5.11
Z-5.448 F150
X0 F600
X100
X105.11
Z-5.943 F150
X100 F600
X0
X-5.11
Z-6.438 F150
X0 F600
X100
X105.11
Z-6.933 F150
X100 F600
X0
X-5.11
Z-7.429 F150
X0 F600
X100
X105.11
Z-7.924 F150
X100 F600
X0
X-5.11
Z-8.419 F150
X0 F600
X100
X105.11
Z-8.914 F150
X100 F600
X0
X-5.11
Z-9.41 F150
X0 F600
X100
X105.11
Z-9.905 F150
X100 F600
X0
X-5.11
Z-10.4 F150
X0 F600
X100
X105.11
G0 Z10
M5
(Stop the spindle)
M0 ;Stop the spindle
M30
