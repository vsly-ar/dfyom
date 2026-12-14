---
title: Text
section: Design
aliases: lettering, engraved text, font, fonts, single-line font, outline font, serial number, label
---

A text cuts letters into a face: signs, box lids, labels, serial numbers. It stays a text: change the words, the font or the size and the cut follows.

## In DFYOM

**Add › Text** puts a text in the middle of the face and cuts it with one owned operation: a [[line-operation|line]] that engraves it, or a [[pocket]] that clears the letters.

## Fonts

- **Single-line** fonts are strokes without a width, made for engraving: the cutter follows the middle of each stroke once. The four built-in ones are Hershey fonts.
- **Outline** fonts are the fonts of your computer, or a font file (.ttf, .otf, .ttc). Their letters have an inside and an edge.

An outline font you pick is copied into the project, so the project opens the same on a computer without it. Most commercial fonts may not be passed on: keep a project that holds one to yourself.

**Characters missing in the font** lists letters the font does not have; they are left out.

## Layout

**Height** is the height of a capital H. Letters such as g and y reach below the line, and some fonts' round letters a little over it. **Line spacing** is a multiple of the height. **Align** lines up the letters themselves, not the space the font keeps around them.

## Placement

**Position** gives the place of the **anchor**, one of nine points of the text's box: its width by the height from the last line's foot to the top of the first line's capitals. Letters that reach below the line do not move the text. **Rotation** turns it, **Mirror** flips it for reading through clear material.

## Cut

- **Engrave**: a single-line font along its strokes; an outline font along the edges of its letters. The tool is a [[v-angle|V-bit]] unless you pick another. A groove 0.5 mm deep is about 0.6 mm wide with a 60° V-bit.
- **Pocket**: the inside of outline letters, to a flat floor. The middle of an O or A stays standing. The cutter must fit the thinnest stroke: at 20 mm height a bold font has strokes of 3–4 mm, a regular one about 2 mm. Sharp inside corners of the letters keep the cutter's radius.

**Letters fill in** means the groove is wider than the gaps between strokes: cut shallower, use a sharper V-bit or a larger height.

## Detach

**Detach** turns the text into plain [[shapes]] and an ordinary operation, to edit single letters in the Shape Editor. The words and the font can no longer be changed then; undo brings the text back.
