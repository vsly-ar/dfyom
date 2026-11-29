(Program: Plan 1)
(Setup 1 of 1: Right)
(Stock X 20 Y 60 Z 100 mm on the machine)
(Faces: right up, front towards you, bottom on the right)
(Work zero G54 X0 Y0: top-front corner of the right face)
(That corner sits front left on the machine)
(Z0 on the right face: the stock surface facing up)
(Tool stays within the stock outline)
(Keep clamps below clearance Z 10 mm)
(Units: mm)
(Tool 1: Flat 4, dia 4 mm, min stickout 17 mm)
(Generator: DFYOM)
G90 G94 G17 G21
G54
G0 Z10
(Drilling 1)
(DFYOM TOOL CHANGE 1: Flat 4, 4 mm flat, min stickout 17 mm)
M3 S24255
(Set spindle to 24255 rpm)
M0 ;Set spindle to 24255 rpm
X11 Y30
Z2
G1 Z0 F154
G3 X9 Z-0.162 I-1 J0 F205.4
X11 Z-0.324 I1 J0
X9 Z-0.486 I-1 J0
X11 Z-0.649 I1 J0
X9 Z-0.811 I-1 J0
X11 Z-0.973 I1 J0
X9 Z-1.135 I-1 J0
X11 Z-1.297 I1 J0
X9 Z-1.459 I-1 J0
X11 Z-1.622 I1 J0
X9 Z-1.784 I-1 J0
X11 Z-1.946 I1 J0
X9 Z-2.108 I-1 J0
X11 Z-2.27 I1 J0
X9 Z-2.432 I-1 J0
X11 Z-2.595 I1 J0
X9 Z-2.757 I-1 J0
X11 Z-2.919 I1 J0
X9 Z-3.081 I-1 J0
X11 Z-3.243 I1 J0
X9 Z-3.405 I-1 J0
X11 Z-3.568 I1 J0
X9 Z-3.73 I-1 J0
X11 Z-3.892 I1 J0
X9 Z-4.054 I-1 J0
X11 Z-4.216 I1 J0
X9 Z-4.378 I-1 J0
X11 Z-4.541 I1 J0
X9 Z-4.703 I-1 J0
X11 Z-4.865 I1 J0
X9 Z-5.027 I-1 J0
X11 Z-5.189 I1 J0
X9 Z-5.351 I-1 J0
X11 Z-5.514 I1 J0
X9 Z-5.676 I-1 J0
X11 Z-5.838 I1 J0
X9 Z-6 I-1 J0
X11 Z-6.162 I1 J0
X9 Z-6.324 I-1 J0
X11 Z-6.486 I1 J0
X9 Z-6.649 I-1 J0
X11 Z-6.811 I1 J0
X9 Z-6.973 I-1 J0
X11 Z-7.135 I1 J0
X9 Z-7.297 I-1 J0
X11 Z-7.459 I1 J0
X9 Z-7.622 I-1 J0
X11 Z-7.784 I1 J0
X9 Z-7.946 I-1 J0
X11 Z-8.108 I1 J0
X9 Z-8.27 I-1 J0
X11 Z-8.432 I1 J0
X9 Z-8.595 I-1 J0
X11 Z-8.757 I1 J0
X9 Z-8.919 I-1 J0
X11 Z-9.081 I1 J0
X9 Z-9.243 I-1 J0
X11 Z-9.405 I1 J0
X9 Z-9.568 I-1 J0
X11 Z-9.73 I1 J0
X9 Z-9.892 I-1 J0
X11 Z-10.054 I1 J0
X9 Z-10.216 I-1 J0
X11 Z-10.378 I1 J0
X9 Z-10.541 I-1 J0
X11 Z-10.703 I1 J0
X9 Z-10.865 I-1 J0
X11 Z-11.027 I1 J0
X9 Z-11.189 I-1 J0
X11 Z-11.351 I1 J0
X9 Z-11.514 I-1 J0
X11 Z-11.676 I1 J0
X9 Z-11.838 I-1 J0
X11 Z-12 I1 J0
X9 I-1 J0
X11 I1 J0
G1 X10 F616.1
G0 Z10
M5
(Stop the spindle)
M0 ;Stop the spindle
M30
