# 2026-12-20 — Agent memory, Step 4: the `agent_memory` permission domain

## Design

```
PERMISSION_SCHEMA.agent_memory = ['recall', 'view', 'manage']

              recall  view  manage
OWNER/ADMIN    yes    yes    yes
AI_ADMIN       yes    yes    yes
EDITOR/READER  yes    no     no
AUDITOR        yes    no     no
confined       no     no     no

API keys: agent_memory:read, agent_memory:*, *  →  recall only
```

`listAgentMemories` asks `view`; `deleteAgentMemory` and `wipeAgentMemories` ask
`manage` and a person. `recall` has no consumer until recall itself (Step 5).

## Files

| File | Role |
| --- | --- |
| `src/lib/permissions.ts` | The domain, every role's grant, and `DERIVED_FROM_KEY` for custom roles stored before it |
| `src/lib/auth/api-key-auth.ts` | `agent_memory:read` → recall; `*` carries recall only |
| `src/app-layer/usecases/agent-memory.ts` | The read and the removals move off the register keys |
| `src/app/t/[tenantSlug]/(app)/admin/api-keys/page.tsx` | The scope on the key picker |
| `messages/{en,bg}.json` | Domain, scope group and the `recall` action label |

## Decisions

- **Owner decisions of 2026-12-20**: view for OWNER, ADMIN and AI_ADMIN only
  (AUDITOR waits for counsel); recall for every product role; wildcards carry
  recall.
- **A cross-domain derivation for stored custom roles.** `DERIVED_FROM` reads a
  sibling key in the same domain, which a blob that predates the domain does not
  have. Without a derivation, a stored role resolves a missing domain to its
  base role's defaults, so an ADMIN-based role that had switched the register key
  off would have gained reading and removing memories. `DERIVED_FROM_KEY` takes
  `view` and `manage` from the blob's own `admin.agent_registry`. The inventory
  view key is deliberately not a source: AUDITOR holds it.
- **`*` carries recall, and is subtracted from view and manage.** `*` resolves
  to ADMIN's set, which holds all three. No `*` key could read memories before
  (the inventory keys are subtracted from `*` too), so view and manage stay off
  and no key issued before this step gains a read.
- **No scope carries view or manage.** Reading and removing memories is a
  person's act on the register; `manage` is refused to a key by the usecase in
  any case.
