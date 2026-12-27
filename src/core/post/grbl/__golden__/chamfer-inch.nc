(Program: Plan 1)
(Setup: Setup 1)
(Units: inch)
(Tool 1: 6.35 mm chamfer mill, dia 0.25 in)
(Tool 2: 12.7 mm chamfer mill, dia 0.5 in)
(Home the machine first: the stops lift in machine coordinates)
(Generator: DFYOM test)
G90 G94 G17 G20
G54
G0 Z0.3937
(op-chamfer1)
(DFYOM TOOL CHANGE 1: 6.35 mm chamfer mill, 0.25 in chamfer)
M3 S16000
G4 P3
X0.3937 Y0.4656
Z0.0787
G1 Z0 F7.9
G3 Y0.7156 Z-0.0078 I0 J0.125 F31.5
Y0.4656 Z-0.0156 I0 J-0.125
Y0.7156 I0 J0.125
Y0.4656 I0 J-0.125
Y0.5906 I0 J0.0625
G0 Z0.3937
(op-chamfer2)
(Tool change to T2: spindle off, retract)
M5
G53 G0 Z-0.0394
(DFYOM TOOL CHANGE 2: 12.7 mm chamfer mill, 0.5 in chamfer)
M0 ;Install T2 12.7 mm chamfer mill, 0.5 in chamfer, then zero Z
G90 G94 G17 G20
G54
G0 Z0.3937
M3 S16000
G4 P3
X1.1811 Y0.5906
Z0.0787
G1 Z-0.1406 F7.9
G0 Z0.3937
M5
M30
