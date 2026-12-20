# 2026-12-20 — Agent memory, Step 2: memory settings on the profile version

## Design

The owner decided (D-MEM-5) that an agent's memory settings live on
`AgentProfileVersion` and only there, with the workspace's owner switch as the
veto. The first draft's policy-card ceiling is not built.

```
AgentProfileVersion.memoryMode / memoryRetentionDays / memoryCategories
        │   checked at save and approval (checkProfileMemory), frozen by trigger
        ▼
ProfileRunSpec.memory  (absent for OFF; parseStoredProfileMemory, strict)
        │
        ▼
effectiveProfileMemory(version, TenantSecuritySettings.agentMemoryEnabled)
        → { mode, basis: VERSION_OFF | WORKSPACE_OFF | ON }   (read by recall/remember, later)
```

Nothing acts on the settings yet. The editor and the version view show them,
and the tab says when the workspace keeps a version's memory off.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/memory/profile-memory.ts` | The pure rule: vocabularies, check, strict read-back, the one effective-memory rule |
| `prisma/migrations/20261220150000_agent_profile_memory/` | Three columns + CHECK, the veto column, the lifecycle trigger replaced to freeze them |
| `src/app-layer/usecases/agent-profiles.ts` | Checked at save and approval, written, audited, shown; the view reports the veto |
| `src/app-layer/usecases/agent-profile-runs.ts` | Compiles the setting into the run definition |
| `src/app-layer/usecases/agent-oversight-settings.ts` | The sixth oversight key, `agentMemoryEnabled` |
| `…/agents/[agentId]/tabs/BehaviourEditorSheet.tsx`, `BehaviourTab.tsx` | The Memory block and the version line |
| `…/admin/ai-features/AgentOversightSection.tsx` | The owner's switch |

## Decisions

- **A column set, not JSON.** Three typed columns let a CHECK hold the shape for
  every writer; a JSON blob would need the usecase to be the only guard.
- **Not in the content hash**, as `toolNames` and `compactionThresholdTokens`
  are not. The columns are frozen from insert, so the approver still approves
  exactly what runs, and no existing hash or run pin moves.
- **Canonical form is enforced on read.** A stored setting out of order is
  admitted by the CHECK but refused at approval (`MEMORY_SETTINGS_UNREADABLE`)
  and compiles to no definition, so a run never gets a setting the writer did
  not produce.
- **The veto is an oversight switch**, beside the other owner-only agent
  switches, rather than a new writer: that module is already the only writer
  of such columns, person-only and audited.
- **Saving memory while the workspace is off is allowed.** The setting is the
  version's; the switch decides whether it applies, and the tab says so. This
  matches how the Managed Agents switch accepts a choice it overrides.
- **The retention label has no plural form**: the ladder never holds 1.
