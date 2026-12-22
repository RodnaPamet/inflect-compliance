# 2026-12-22 — The agent-flow canvas: version history, connections that explain themselves, and the end-to-end proof

Closes the open parts of 3.1, 4.2 and 4.3 in `docs/ai-architecture/langflow.md`,
and proves the two done-whens of its Phases 3 and 4.

## Design

**Version history (3.1).** `AgentFlowHistory` lists the profile's versions
beside the canvas: number, status, who wrote it and when, who decided it, and
which one is in force. Everything it shows is already in `getAgentProfile`, the
read the page makes, so there is no new route, read or permission. A row is a
link to the same page at `?version=<version id>`; the newest version's row
carries no parameter. The server resolves the parameter among the versions it
just read, and an id that is not one of them opens the newest and says so.

```
versions (getAgentProfile) ──► page: opened = ?version ?? newest
                                   │
              newest ──► editor (palette, inspector, Save, Submit)
              older  ──► read-only drawing + diffFlows(opened, in force)
```

The unsaved draft is the editor's state, seeded from the newest version, and
reading an older one does not re-seed it. So a person can look back and return
to their change.

**A connection's explanation (4.2).** An arrow is tldraw's own shape: it can
carry neither a tooltip nor focus. `AgentFlowConnections` renders one help
button per connection in tldraw's `InFrontOfTheCanvas` layer, at the midpoint of
its arrow, and follows the camera and the boxes. It is the
platform's `InfoTooltip`, so hover, focus and touch behave as they do elsewhere.

**The proof.** `tests/e2e/agent-flow-draw-review-approve.spec.ts` runs the whole
loop with two people in one isolated tenant: draw, save, move, reload, submit,
be refused, read the compiled text and the diff, approve, change one step, read
version 1, and review again at 360 px.

## Files

| File | Role |
| --- | --- |
| `src/components/processes/agent-flow/AgentFlowHistory.tsx` | The version list |
| `src/components/processes/agent-flow/AgentFlowConnections.tsx` | A help button on each connection |
| `src/components/processes/agent-flow/AgentFlowEditor.tsx` | Reading an older version; the diff against the version in force; one selection with the canvas |
| `src/components/processes/agent-flow/AgentFlowCanvas.tsx` | Mounts the connections layer; keeps a new step in view; tells its own drawing from a person's move |
| `src/app/t/[tenantSlug]/(app)/processes/agents/[agentId]/flow/page.tsx` | `?version=` |
| `src/lib/processes/agent-view/agent-canvas-link.ts` | `agentFlowHref`, the address of the editor at a version |
| `src/lib/processes/agent-flow/agent-flow-document.ts` | A save carries the version's compaction and memory |
| `docs/user/guide/manage/agent-flow.md` | The page guide |

## Decisions

- **Not the process canvas's `CanvasHistorySidebar`.** It fetches a process
  map's snapshots by map id and offers Restore, which writes the map's graph
  back. An agent's version is frozen and is never written back; it is edited
  into a new draft that a second person approves. Reusing the component would
  have meant removing its read and its only action.
- **Only the newest version is edited.** A save writes the version after the
  newest and retires an open draft, so editing an old version in place would
  quietly drop what came after it. An old version is for reading.
- **An older version opens as a comparison** when another version is in force,
  because "what changed since" is why somebody opens it. "Show on its own" is
  one click away.
- **The explanation is a button on the arrow, not a hit area over it.** A
  transparent area would answer a pointer and nothing else. A button is reached
  by Tab, has a name ("Connection from … to …"), and shows that there is
  something to read.
- **A connection that leaves a checkpoint has its own sentence.** Its order is
  still guidance, but the tools after the checkpoint are held back, and saying
  "the engine may deviate" there would be wrong.
- **A defect found on the way: a canvas save lost settings the canvas does not
  draw.** `flowVersionBody` sent a version without compaction, memory or
  deferred calls, and the schema's defaults filled them in: a save from the
  canvas switched memory off without a word. It now carries compaction and
  memory. A version whose calls wait for a person is refused with a flow
  (`DEFERRED_TOOLS_WITH_FLOW`), because the waits name tools of the version's
  own list and a version with a flow has none.
- **A second defect, found by the browser proof: a new step was drawn out of
  sight.** The canvas fitted once, on the first step and with no limit, so one
  step filled the view at 266% and each step added after it lay beyond the edge.
  It now fits the whole flow, never above full size, when its first steps are
  drawn and whenever a new step lands out of view, and leaves alone a view that
  already shows the step.
- **A third: the editor's own layout was taken for a person's move.** The canvas
  held a flag while it drew, but tldraw calls its listeners on the next frame,
  after the flag was cleared. So connecting two steps saved a layout nobody had
  arranged, and the flow never laid itself out again. The canvas now draws with
  `mergeRemoteChanges`, which marks each change as arriving rather than made,
  and which also keeps it out of tldraw's undo. The rendered suite had missed it
  because tldraw calls its listeners at once under Jest; two of its tests now
  ask for the browser's timing. Two steps moved together also kept only the last
  one's place, and are now reported together.
- **A fourth: the canvas and the inspector disagreed about the open step.** A
  save closed the inspector and left the box selected, so clicking that box did
  nothing. The selection now goes both ways.
- **No run is started in the browser proof.** The harness has no worker and no
  model. That the text the panel shows is the engine's is held by
  `tests/integration/agent-flow-editor-reads.test.ts`, byte for byte.
