# WORKSPACE traversal - unresolved destinations

Status: COMPLETE (re-run 2 filled R013-R018: overlay frames with Action / instances only; no Prototype hotspot layers and no frame-number destinations, so no new unresolved destinations).

## UNRESOLVED_IN_SCOPE destinations with a frame number

none (every `→ N` destination resolved to a matrix row or an out-of-scope module).

## Triggers whose destination is not encoded in the layer name (targetFrameNumber null)

These were not guessed. Each is recorded in WORKSPACE.json with scope UNRESOLVED_IN_SCOPE and targetFrameNumber null.

| Trigger layer | Rows |
|---|---|
| Prototype / Tab / Findings | R006, R008, R009, R011 |
| Prototype / Tab / Information requests (1) | R006, R007, R009, R010 |
| Prototype / Tab / Source & evidence | R006, R007, R008, R010, R011 |
| Action / Audit selected rules | R006, R007, R010 |
| Action / Review findings | R006 |
| Action / Answer request | R006 |
| Action / View source & evidence | R006 |
| Action / View interim report | R006, R007, R008, R009, R010, R011 |
| Action / Quick actions | R006, R007, R008, R009 |
| Prototype / Tab / Overview | R007, R008, R009, R010, R011 |
| Prototype / Evidence E1 | R007, R009, R010 |
| Prototype / Evidence E2 | R007, R009, R010 |
| Action / View evidence | R007, R010 |
| Action / Open legal source | R007, R009, R010 |
| Action / View evidence detail | R009 |
| Action / Close | R012 |

## Flagged for coordinator (classified OUT_OF_SCOPE_MODULE, but no matrix row)

- Frame 15 (`Prototype / Navigation / Overview → 15`, customer workspace Overview/home): no matrix row has a label starting `15 `. Present on every WORKSPACE row. Treated as workspace home, out of scope.
- Frames 25 Legal library, 28 Artifacts, 29 Settings, 17 account menu: no matrix rows; out-of-scope modules.
