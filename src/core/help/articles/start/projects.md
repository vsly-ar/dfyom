---
title: Projects
section: Getting started
aliases: project, project file, dfyom file, new project, open project, recent projects, start panel
---

A project is one `.dfyom` file that holds your parts, their stock and the plans that cut them. One window shows one project; New and Open with a project already open go to a new window, so nothing is closed by accident.

## Starting

Without a project, the navigator shows **New project** and **Open project**. New project asks for a name and the [[unit-system|unit system]]; the project stays untitled until you save it, and Save then asks where its file goes. **Go to Run** reaches the machine without any project: you can connect, home and jog. **Machines** and **Tools** open the Library window, where you enter yours.

## Recent projects

The projects you opened or saved lately, newest first (up to 8), with when and the folder they are in. A click opens one; hovering a row shows its full path and the exact time. A file that was moved or deleted shows **File not found** and can be removed from the list.

## Saving

**Save** (`Ctrl/Cmd+S`) writes the project file; the status bar says "Saved", "Unsaved changes" or "Not saved yet" for an untitled project, and the Save button carries a dot while changes are unsaved. Saving [[apply|applies]] pending changes first.

If another program or another DFYOM saved the file while it was open here, Save asks first: **Save as…** keeps both versions, **Replace** overwrites the one on disk; DFYOM keeps a copy of it when it is a valid project.

## Closing a project

**File › Close project** goes back to the start panel; the window stays open. As when you quit, DFYOM asks first when a run is going (**Stop run and close** holds the feed, then resets the machine) and when changes are unsaved. **Close without saving** keeps those changes under **Unsaved changes from an earlier session**.

## Unsaved changes

DFYOM keeps your unsaved changes aside while you work. When a project closed without saving them (a crash, a power cut, **Close without saving**), the start panel lists those projects under **Unsaved changes from an earlier session**: **Restore** opens the project with them, **Discard** drops them after asking and leaves the project closed. Each project shows its name, when it was last changed and how many parts it has. Right after a crash the buttons wait up to 30 seconds ("Ready in 24 s"), until DFYOM is sure that no other copy has the project open. Opening such a project waits in the same way and asks the same question.

## The project is open elsewhere

A project file is locked while one DFYOM has it open, so two copies never write over each other. Opening it again brings its window to the front; a lock left by a stopped DFYOM on another computer can be taken over after 2 minutes.

## A file from a newer DFYOM

A project saved by a newer DFYOM with a newer file format does not open here. DFYOM says which version saved it and leaves the file as it is; open it with that version.
