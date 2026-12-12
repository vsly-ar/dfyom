---
title: 3D view
section: Getting started
aliases: viewport, view cube, views, toolpath legend, camera
---

The 3D view shows the part, its stock and, in Plan and Run, the toolpaths and the machine. By default left-drag orbits, right-drag pans and the mouse wheel zooms to the pointer (Shift and the wheel pans sideways); a two-finger trackpad scroll pans and a pinch zooms. The Shape Editor and the Plan drawing take the wheel, the trackpad and the zoom keys the same way.

## View cube

The cube at the top right shows which way you look. A click on a face looks straight at it; a click on an edge or a corner looks from there; a drag on the cube orbits. Its tooltip names the region and its key. In Plan and Run the face that points up to the spindle carries a spindle glyph: a click there gives the **setup view**, the stock as the machine sees it.

## Fit and Views

- **Fit** (`F`) frames everything shown, from the direction you look now.
- **Zoom in** and **Zoom out** under it, or `Cmd` (`Ctrl` on Windows and Linux) with `+` and `−` while the pointer is over the view; `Cmd+0` fits. Away from a view these keys zoom the whole window, as does View › Zoom In.
- **Views** lists the standard views with their keys: `1` Top, `2` Front, `3` Right, `4` Isometric, and `Shift+1` to `Shift+3` Bottom, Back and Left. In Plan and Run it also has the setup view and, with a bed hole pattern, the bed holes.
- The keys work while the 3D view has focus; the arrow keys orbit, Shift and the arrows pan, plus and minus zoom.

## Measure

**Measure** (`D`) in the main toolbar, in Design and Plan: click two points and the distance shows in project units with its parts along X, Y and Z. Points [[snap]] to the part's corners and the stock corners; Shift locks the line to an axis. Escape clears the points, then ends the tool.

**Coordinates** (`C`), beside it and in every mode, reads the X Y Z of the point under the pointer and pins it with a click; see [[coordinates]].

## Toolpath legend

Where toolpaths are drawn, the legend at the bottom left groups their moves: **Cut** (as planned, and drilling), **Entry** (plunges and ramps), **Lead and link** (onto and off the wall, between passes) and **Non-cutting** (approaches, retracts and traverses, dashed: the tool should be in air). A click hides or shows a group. Pointing at a move names it.
