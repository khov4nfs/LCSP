# AUDIT traversal - unresolved destinations

## UNRESOLVED_IN_SCOPE destinations with a frame number

none

No layer in the AUDIT frames encodes a destination frame number that lacks a matrix row. All encoded numbers resolve: 18 -> R019, 24 -> R051, 27 -> R091, 82 -> R077. Numbers 15, 17, 25, 28, 29 are OUT_OF_SCOPE_MODULE (workspace overview, account menu, Legal library, Artifacts, Settings).

## Triggers whose destination is not encoded (targetFrameNumber null)

These are not missing frames; the layer name simply carries no destination. `candidateRowId` in AUDIT.json is a name-based hint only, never a confirmed destination.

| Trigger | Rows | Candidate (name evidence only) |
|---|---|---|
| Action / Run selected rules | R058, R059 | R064 / R065 (overlays named "Dynamic ... request - 76 / 95") |
| Action / Clear selection | R058, R059 | in-place; R059 is the empty-selection state |
| Action / Review discovery | R058 | Discovery frames (matrix 107/R048) not confirmed |
| Action / Quick actions | R058, R061 | R018 |
| Search / Select filter fields (Search rules, All legal sources, All outcomes) | R058 | R066, R067, R068 (overlays named for 1662:7135) |
| Same filter fields | R059 | none: no overlays named for frame 95 |
| Search findings / All outcomes | R061 | R069, R070 (overlays named for 1662:7364) |
| Action / Select rules, Action / Review selection | R061 | likely 76/95, not encoded |
| Prototype / Tab / Overview, Information requests (1), Source & evidence | R061 | none |
| Prototype / Evidence E1, E2 | R061 | sibling "View source -> 82" hotspots encode 82 (R077) |
| Action / View evidence, Action / Open legal source | R061 | none |
| Action / Cancel, Review result | R063 | none |
| Action / Close, Back to findings | R064, R065 | none |
| Filter option actions and Cancel | R066-R070 | return to parent named in overlay |
| Prototype / Sidebar navigation, Workspace home, Locale switcher | R058, R059, R061 | shared chrome (OUT_OF_SCOPE_MODULE) |

## Frames with no inspectable layers

R060 (77 Request & Progress), R062 (77A Pause / Resume), R071-R073 (Streaming preview 1-3), R074-R076 (Paused preview 1-3): get_metadata returned a childless frame, so no reactions could be extracted. Needs a manual prototype-view check.
