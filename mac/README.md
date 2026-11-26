# Archipelago

A minimal macOS SwiftUI prototype for writing a paper at two levels of detail, backed by one Markdown file.

| Level | Shows | Editable |
|---|---|---|
| Map | an infinite canvas: one island per section with its claims as cards, free-floating figure/table/equation blocks, loose ideas on the water, and dependency noodles between claims | island and block positions, claim text and order, section membership, links |
| Prose | full text in a serif paper layout, with the thesis as an italic subtitle | title, thesis, section titles, claims (faint line), paragraph text, block source |

## Build and run

Requires macOS 15+ and the Swift toolchain (Command Line Tools are enough, no Xcode needed).

```sh
./make-app.sh                 # swift build -c release, then assembles .build/app.noindex/Archipelago.app with ad-hoc signing
./make-app.sh --install       # same, then moves it to ~/Applications and registers it with LaunchServices
open ~/Applications/Archipelago.app --args --file "$PWD/Samples/example.apg"
```

The bundle is assembled in `.build/app.noindex/`, a hidden folder whose `.noindex` suffix keeps Spotlight from listing a second copy. `--install` moves it to `~/Applications/Archipelago.app` (so after an install the staged copy is gone), deletes a stale `/Applications/Archipelago.app` if one exists and is writable, and unregisters the old `build/Archipelago.app` of earlier versions. Rerun it after every code change. The Dock tile points at the installed path, so it picks up the new build. If the Dock still shows an old icon, run `killall Dock`.

The app name lives in one place, `APP_NAME` at the top of `make-app.sh`. The bundle id (`ch.taebersold.<lowercase name>`), executable, icon file and Info.plist follow from it, and Swift reads it back from `CFBundleName` (`appName` in `ArchipelagoApp.swift`). The Swift package and target are also called Archipelago, but renaming them is optional.

Icon: a white capital "A" in New York (the system serif, as in the welcome window) on a near-black (#1C1C1E) rounded square. It uses the small optical size at black weight (opsz 12, wght 1000 of the variable `NewYork.ttf`, the equivalent of NewYorkSmall-Black, which is not installed under that name), so the thin diagonal is about 65 px wide at 1024 px instead of 8 px. `Design/make_icon.swift OUT.png [SPEC]` draws it with AppKit/CoreText into `Design/icon.png` (1024 px), because `rsvg-convert` has no New York. SPEC is `ny:OPSZ:WGHT` or a PostScript name such as `Charter-Black`, and the script prints the measured stroke widths. `Design/candidates/` holds the variants that were compared. `Design/make-icns.sh NAME` runs it, scales the PNG into an iconset (16 to 1024 px) with `sips` and packs `Design/NAME.icns` with `iconutil`. `make-app.sh` reruns it whenever `make_icon.swift` is newer than the `.icns`. `Design/icon-preview.png` is a 256 px preview.

Finder: documents use the extension `.apg` (UTI `ch.taebersold.archipelago.doc`, Markdown inside, so Quick Look and text editors still read it). The app is the owner of `.apg` and claims no other type, so `.md` files keep their own default app. Files opened from Finder, dropped on the Dock icon, or passed via `open -a Archipelago file.apg` open in the window. Cmd+O also opens `.md` and plain text: the next save (autosave or Cmd+S) then asks for a new `.apg` next to it instead of overwriting the original. Launched with no file, it shows the welcome window: the app icon, the name, New Document and Open… side by side, and the recent files (UserDefaults `recentFiles`, newest first, also under File > Open Recent). New Document (also Cmd+N) starts an untitled paper with one empty section. It has no file yet: its first autosave asks where to save it, and if you cancel, Cmd+S asks again. Closing the window quits the app.

Command-line flags:

- `--file PATH` opens that file (otherwise the welcome window shows the recent files).
- `--level map|prose` sets the starting level.
- `--section N` makes section N the "last touched" one (Prose opens scrolled to it).
- `--snapshot OUT.png` renders the window to a PNG after 2.5 s, then quits. This needs no screen-recording permission. Hover is ignored while snapshotting.
- `--zoom Z` zooms the map to Z (around the center) after the first fit.
- Flags without a value: `--light` (force light mode), `--ghost` (show a template drag ghost), `--dump-menu` (print the main menu after the snapshot). Put these **after** all flags that take a value. Cocoa reads `-name value` pairs from the command line as user defaults, and a valueless flag placed earlier swallows the next argument.
- `--roundtrip PATH` parses and re-serializes the file, then prints `roundtrip OK` or the first mismatching line (exit code 0 or 1). An old-format file mismatches by design (see `--upgrade`).
- `--check PATH` prints problems worth fixing, then `check OK` or the count (exit code 0 or 1): malformed claim comments, duplicate ids, empty claims, the placeholder "New claim", `needs`/`to` ids that point nowhere, ids with another kind's prefix (a `u*` id on a claim), and lines in the notes block that are not notes.
- `--upgrade PATH` loads and saves the file in place the way the app does: repairs, assigns missing ids, and writes the current format. Opening an old file in the app does the same on its first autosave.

Screenshots (regenerate with `--snapshot`): `build/shot-empty.png` is the welcome window, `build/shot-map.png` and `build/shot-prose.png` show the sample with its two groups, and `build/shot-icon.png` is the icon.

```sh
A=~/Applications/Archipelago.app/Contents/MacOS/Archipelago   # or .build/app.noindex/... before --install
$A --file "$PWD/Samples/example.apg" --level map --snapshot "$PWD/build/shot-map.png" --light
$A --file "$PWD/Samples/example.apg" --level prose --section 1 --snapshot "$PWD/build/shot-prose.png" --light
```

## Controls

General: the level changes only via the toolbar segmented control, Cmd+1 (Map) and Cmd+2 (Prose). Pinching, Cmd+scroll and Cmd+= / Cmd+- do nothing in Prose. Switching Map to Prose scrolls to the section of the island you last touched, and Prose to Map centers that island. Cmd+O opens a file. Changes autosave after 0.7 s. Cmd+S saves right away.

Undo: Cmd+Z / Cmd+Shift+Z undo and redo every document change (moves, links, edits, adds, deletes, resizes, renames). The app snapshots the whole document before each change, keeps up to 200 steps, counts each drag as one step and merges typing that pauses less than 1 s. While a text field has focus, Cmd+Z goes to that field's own undo instead.

Map:

- Two-finger scroll or dragging empty water pans. Pinch, Cmd+scroll or Cmd+= / Cmd+- zooms. Cmd+0 fits everything.
- Template strip (top right of the map: Section, Claim, Figure, Table): drag one onto the map to create it at the drop point. A Section starts with its title in edit mode. A Claim dropped on an island joins that section at the drop height, and on water it becomes an unplaced idea in edit mode. Figure opens a file dialog, and Table makes an empty 2x3 table. Figure and Table can also be clicked to add at the center. The strip lives in the map, not the window toolbar, because the drag is a plain DragGesture with a ghost, and toolbar items did not deliver it.
- Tables are edited in place, on the map and in Prose: click a cell, Tab / Shift+Tab move to the next and previous cell, Enter moves down, Esc ends. Hover the table to get "+" buttons on the right edge (add a column) and bottom edge (add a row), and right-click a cell to delete its row or column. Equations: click the formula to edit its source in place, and click away to finish.
- Right-click on water: New Section Here, New Idea Here, New Equation Here. Double-click water makes an idea, Option+double-click makes a section. Image files dropped from Finder become figures. Files outside the paper's folder are copied into `figures/`.
- Double-click an island title to rename it. Enter commits and Esc cancels.
- Click selects an object. Click a selected claim again to edit it. Shift+click toggles an object in the selection, Shift+drag on water draws a marquee, Cmd+A selects everything, and a click on water clears the selection. Delete or Backspace removes the selection (a section takes its claims, and links touching removed claims go too).
- Drag an island by its background or title, and its cards follow. Dragging any object in a multi-selection moves the islands, blocks and ideas in it together. Claims only move with their island.
- Drag a claim card within its island to reorder it, or onto another island to move it there. A claim without prose dropped on water becomes an unplaced idea. Claims with prose snap back.
- Groups: a group is a lighter nested region inside the island with its name on top. Select two or more claims of one island and press Cmd+G (or right-click one of them, then "Group"). The group appears at the first selected claim, the selected claims move into it in order, and its name, "Untitled group", starts in edit mode. Click the name to rename it (Enter commits, Esc cancels). Cmd+Shift+G ungroups the groups of the selected claims, and right-clicking the name offers Ungroup and Delete Group. Both keep the claims and only drop the group. Groups do not nest: grouping claims that are already in a group starts the new group right after that one.
- Drag a claim into a group region to place it there, between the cards where you drop it. Dropping it on the island outside any region places it between the ungrouped claims and whole groups. A group whose claims all leave stays as an empty region until you ungroup it. All of this is undoable.
- Figures, tables and equations are mini-islands. Drag the right edge, the bottom edge (figures, which keep their aspect ratio) or the bottom-right corner to resize them (120 to 800 pt). Right-click, then "Place in Section…" to choose the section they render under in Prose. A new block goes into the last section until it is first linked with a claim or an already placed block, which moves it into that one's section. This waiting state is not saved: a block added in an earlier session stays where it is until you place it.
- Hovering a card highlights its noodles. Noodles take the hue of the source island (gray for blocks). A noodle whose source comes later in the file than its target is dashed.

### Linking

A link means "the target depends on the source" (the target's claim gets `needs=<source id>`). There are three ways to create one:

1. Drag from the colored dot on the source card's right edge. A rubber-band noodle follows the pointer, and the card under it gets an accent outline. Release over it to link.
2. Click the dot (it turns accent and the pointer becomes a crosshair), then click the target card. A click on water or Esc cancels.
3. Right-click the source card, then pick "Link to…" and choose a claim (grouped by section).

To remove a link, click a noodle (within 8 pt) to select it (it gets thicker, with a glow), then press Delete or Backspace. Or right-click the noodle and choose "Remove Link", or right-click the target card and use "Depends on".

Notes (unplaced ideas) float free by default. A note can point at one section, claim or figure/table/equation card (stored as `to=` on the note). Create it the same three ways from the note's dot: drag onto a card or onto an island (the island gets an accent outline), click the dot and then click a card or island, or right-click the note and use "Link to…". The link is a thin gray noodle. Remove it like any other noodle, or with "Remove link to …" in the note's menu. A new link replaces the old one. Deleting the target drops the link, and all of this is undoable.

How clicks are layered: the noodle Canvas never takes hits. A local event monitor sees each click first and passes it on unless it lands within 8 pt of a noodle and not on a card or port. After that, the port's gesture wins over the card's, the card's over the island's, and the island's over the water (pan or marquee).

Prose paragraphs: typing "- " or "* " at the start of a line makes a bullet (shown as •, stored as `- `), and "1. " starts a numbered list. Enter continues the list, Enter on an empty item ends it, and Tab / Shift+Tab indent and outdent (2 spaces, or 3 for numbers). A paragraph never contains blank lines. Enter on an empty line does nothing, except on the last line, where it starts a new paragraph after this one. Blank lines are also dropped when saving.

Prose: each claim sits in the left margin, next to the first line of its paragraph, in its island's hue. Click to edit it. Paragraphs without a claim show "add claim" on hover. Dots under a claim stand for its dependencies. Hover a dot to tint that paragraph, and click it to scroll there. Click a figure, table or equation to edit its Markdown source.

Prose groups: a group heading shows as a subsection title (New York semibold 14) beside a thinner bar in the section's hue, under the section bar. A 2 pt rail in the same hue runs down the far left of the margin beside every paragraph of the group, with the group name in small caps at its top. The left edge reads as an outline: rail, claim notes, then the text. Both copies of the name are editable.

## File format

```
---
title: Paper title
thesis: One sentence.
---
<!-- archipelago v1: `# ` heading = section, island = its map position (id=s*). claim = ... -->
# Section title
<!-- island: id=s1 x=40 y=80 -->
<!-- synopsis: one line -->       (still parsed and kept, no longer shown)
<!-- claim: one line | id=c3 needs=c1,c2 -->
Paragraph text, possibly over several lines.

<!-- claim: what the figure shows | id=c4 pos=620,340 w=260 -->
![Caption text](figures/foo.png)

<!-- claim: an equation | id=c5 pos=620,600 -->
$$ E = mc^2 $$

<!-- claim: a table | id=c6 needs=c4 pos=900,340 -->
| a | b |
|---|---|
| 1 | 2 |

<!-- claim: an idea with no prose yet | id=c7 -->

Paragraph with no claim (shown as a "(no claim)" card).

<!-- notes: loose notes on the map, not part of the paper -->
- An idea on the water. <!-- id=u1 pos=120,900 -->
- A note that points at claim c4. <!-- id=u2 to=c4 pos=400,900 -->
```

The layout is meant to read top to bottom as the paper, for a person or an LLM: title and thesis, then the sections in order, with map-only data kept at the end of each comment line and the loose notes after the paper.

- The `<!-- archipelago v1: ... -->` line right after the front matter explains the comment syntax in one line. The writer always puts it there and the reader skips it, so it never doubles.
- Only `# ` (level-1) headings start sections. Lines inside ``` fences are never read as headings. The island comment holds the section's stable id (`s1`, what notes link to) and its map position.
- A `## Group name` line inside a section starts a claim group: the claims and blocks after it belong to it until the next `##` or `#`. A `<!-- endgroup -->` line closes a group early, so ungrouped claims can follow it. The app writes it only when needed and drops redundant ones after structural edits. Both lines always form a paragraph of their own, even without blank lines around them.

```
# Method
## Formulation
<!-- claim: first grouped claim | id=c1 -->
Text.

<!-- claim: second grouped claim | id=c2 -->

<!-- endgroup -->

<!-- claim: an ungrouped claim after the group | id=c3 -->
```
- A paragraph is a run of non-blank lines. A `<!-- claim: -->` line attaches to the text only when the text follows it directly, with no blank line between them.
- The part after the last ` | ` in a claim is metadata when it consists only of `id=`, `needs=` (comma-separated ids of the claims this one depends on), `pos=x,y` and `w=` (block width) tokens. An empty claim is written `<!-- claim: | id=c3 -->`.
- A paragraph whose text starts with `![`, `$$` or `|` is a figure, equation or table block. Blocks keep their place in the Markdown (which decides where they render in Prose) and store their map position in `pos=`.
- The notes block starts at the `<!-- notes: ... -->` line and runs to the end of the file. Each note is one list item: the text first, then a comment with its id, an optional `to=` (a section or claim id it points at) and its map position. A bare `- text` line also reads as a note (it gets an id and position 0,0 on load).
- Old files kept the notes in the front matter as an `unplaced:` list (`id`, `text`, `x`, `y`) and had no section ids. They still load, and the next save writes the current format.
- On open, sections without an id get `s` plus the smallest unused integer, claims and blocks `c`, notes `u`. Islands without a position are laid out in a row, and blocks without one are placed below their island. These are saved on the next autosave.
- On open the app also repairs breakage with one obvious reading and nothing else: a claim comment whose metadata repeats (`<!-- claim: | id=c30 | id=c30 -->`, which older versions wrote for empty claims) is rewritten once when the repeats agree. Everything else is left for `--check` to report.
- Round-trip is lossless for untouched parts. Each part keeps its original lines and trailing blank lines, and is regenerated only when you edit it. Edits to the front matter replace only the affected line, and the notes block is rewritten only when a note changes. Anything before the first heading, and unknown front-matter keys, are kept verbatim.
- `Samples/figures/make_feasibility.py` regenerates the sample figure.

## Rendering notes

- Map zoom is applied by layout, not `scaleEffect`: positions, sizes, paddings and font sizes are multiplied by the zoom, so text is laid out again and stays vector-crisp. Noodles are mapped to screen points before stroking, so their width is constant on screen. `scaleEffect` on the whole world layer was the cause of the earlier blurriness, because it scales the already-rendered text layers.
- Colors are semantic (text background, separator, primary) or light/dark pairs, so the app follows the system appearance.

## Known limitations

- `@State` is a macro in the macOS 26 SDK, and the Command Line Tools do not ship the SwiftUIMacros plugin that expands it. The code works around this with `typealias StateVar = SwiftUI.State`.
- A claim moved onto the water loses its links, and a note dropped onto an island loses its `to=` link.
- The map does not avoid overlaps, and auto-layout is a plain row.
- In a multi-selection drag, claims do not leave their island.
- Equations show their TeX source in monospace (no math rendering). Table cells are single-line and ignore column alignment. Editing a paragraph rewrites `* ` bullets as `- `.
- A blank line typed inside a prose editor splits that paragraph into two when the file is next loaded.
- There is no file watching: if another program changes the file, the app will overwrite those changes on its next save. Undo history is in memory only.
- The app has no sandbox or document-based app model (one window, one file). Zoomed-in text is a scaled rendering, so it can look soft above 100 %.
