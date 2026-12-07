---
title: Workholding in the Library
section: Library
aliases: workholding, fixture, fixtures, workholding device, workholding item
---

A workholding device is what holds the stock on the machine. The Library keeps your devices with their sizes; Plan places them per setup and keeps toolpaths and rapids clear of them. Built-in devices are read-only: duplicate one to change its sizes.

The types: [[toe-clamp|toe clamps]], [[vise|vises]], screws, blocks, bases and [[surface-hold|surface holds]]. The type is fixed per item.

## Screw

A [[hold-down-screw|hold-down screw]] through the stock into the [[spoilboard]]. **Head diameter** and **head height** (above the stock top, 0 for a countersunk head) are what the tool must avoid; the **thread** ("4 × 40 wood", "M5") is only shown. Usual heads: 7–10 mm.

## Block

A spacer, stop or fixture block with its length, width and height, which toolpaths keep clear of. Blocks have no built-in: their sizes are the job's.

## Base

What the stock sits on: a **spoilboard** (sacrificial: through cuts may go into it) or a metal **[[fixture-plate|fixture plate]]** (not sacrificial). Its thickness is only shown; the machine's spoilboard thickness sets the Z headroom.

## Default device

Each type may have one default. Add in Plan uses it, and for toe clamps so does Arrange automatically; without one of yours the built-in is the default (blocks have none).
