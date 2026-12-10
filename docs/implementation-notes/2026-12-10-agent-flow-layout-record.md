# 2026-12-10 — agent-flow canvas 3.2: the stored layout record

**Commit:** see the pull request that adds this note (canvas 3.2).

## Design

Before this change, the agent-flow editor computed each box's position from
the flow and kept the user's moves only for the session, so they were lost on
reload. Now the layout is a record of its own:

```
AgentProfile 1 ── 0..1 AgentProfileFlowLayout   { "<stepKey>": { x, y }, … }
             1 ── n    AgentProfileVersion      flowJson (hashed, approved)
```

- **Layout is never logic.** The layout record belongs to the profile, not to
  any version, and is not hashed. So moving a box creates no version and changes
  nothing an approver approved.
- **The flow is still written in one place only:** `createAgentProfileVersion`,
  as a DRAFT version that a second person approves.
- **Editor behaviour:**
  - It opens with each box where it was left. A step the record does not name
    is placed by the auto-layout.
  - 800 ms after the last move, it sends the whole displayed layout to
    `PUT …/admin/agents/:id/profile/flow-layout`. A save still pending when the
    editor closes is sent with `keepalive`.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/agentic.prisma`, `auth.prisma` | `AgentProfileFlowLayout`, one row per profile |
| `prisma/migrations/20261210160000_agent_profile_flow_layout/` | the table, a JSON-object CHECK, RLS |
| `src/app-layer/usecases/agent-profile-flow-layout.ts` | the only writer: read, save, validate, audit |
| `src/app/api/t/[tenantSlug]/admin/agents/[agentId]/profile/flow-layout/route.ts` | GET / PUT under `admin.agent_registry` |
| `src/components/processes/agent-flow/AgentFlowEditor.tsx` | seeds from the saved layout; debounced save |
| `src/app/t/[tenantSlug]/(app)/processes/agents/[agentId]/flow/page.tsx` | reads the layout with the page's other reads |
| `docs/data-retention.md` | the new table's row |

## Decisions

- **One record per profile, keyed by step key** (owner, 2026-12-10). When a new
  draft version is created, the boxes stay where they were. A stored key that
  the flow no longer has places nothing.
- **The editor's key, audited** (owner, 2026-12-10). Saving requires
  `admin.agent_registry`, the same gate (`assertMayManageProfiles`) that the
  editor's page and the version write use. Each change writes one
  `AGENT_PROFILE_FLOW_LAYOUT_SAVED` row with the number of boxes, never a
  position. A save identical to the stored layout writes nothing, so autosave
  does not fill the audit trail with no-op rows.
- **The schema admits positions and nothing else.** A key is a flow step key
  (the flow's own pattern), and a position is exactly `{ x, y }`, finite, within
  ±100,000. There are at most `FLOW_MAX_NODES` entries. A stored value is
  re-read through the same schema, and one that no longer parses places
  nothing.
- **A retired agent's layout is not changed**, just as its profile is not.
- **The save replaces the layout whole.** The editor sends every box it
  displays, so the arrangement is stable even when the auto-layout would place
  an unmoved box differently after a flow edit.
