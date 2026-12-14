(Program: Plan 1)
(Setup 2 of 2: Top)
(Stock X 100 Y 60 Z 20 mm on the machine)
(Faces: top up, front towards you, right on the right)
(From setup 1: flip about X)
(Work zero G54 X0 Y0: front-left corner of the top face)
(That corner sits front left on the machine)
(Z0 on the top face: the stock surface facing up)
(Units: mm)
(LASER FILE: run it after the milling file, with the same X Y Z zero)
(Spindle at rest and switched off, laser safety glasses on)
(Z0 stays as the last tool took it: on Facing 1 floor)
(Send before this file: $32=1)
(Send before this file: $30=1000)
(Send before this file: $31=0)
(Send after this file: $30=29300)
(Send after this file: $31=2930)
(Send after this file: $32=0)
(Generator: DFYOM)
G90 G94 G17 G21
G54
G0 Z10.5
M5
Z25.5
M4 S0
(Focus height: stickout 30 mm of Flat 6)
(Line 1 - laser line)
