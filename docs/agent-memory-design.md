inflect · agentic · agent memory · design v1 · 2026-12-20

# Agent memory — what a registered agent remembers between runs

> **Status: living design** — the owner approved a memory layer for agents on
> 2026-12-20: mem0's algorithm over an IC-owned store, scoped to one agent,
> written by the platform after a run, and read and deleted by people under the
> agent register's Views menu. The **Current state** section is true today; the
> **Roadmap** section is the plan, one pull request per step, and Steps 1 to 4
> are built. This document is the source of truth for intent. If the code
> contradicts a fact here, the code wins and the pull request that finds it
> corrects this document. If a step would have to deviate from a decision below,
> stop and ask the owner.

## What this is

An agent built in IC (a registered agent, usually with an agent profile) keeps a
small set of facts between runs: how this tenant prefers work done, what a
previous run found, a procedure that worked. A later run of the same agent
recalls the facts that match its task, as data, never as an instruction.

The shape is [mem0](https://github.com/mem0ai/mem0)'s: after a run, extract
short facts from what the run saw, compare each with the nearest existing
memories, and decide ADD, SUPERSEDE or NONE. The code is IC's own. mem0's
`Memory` class cannot sit over an IC store: its vector store factory is a closed
switch, its adapters create their own tables with no tenant column or RLS, keep
plaintext payloads, look rows up by id without a scope, and its history table
keeps raw messages after a delete. So IC keeps the algorithm and owns the
table.

## Owner decisions (2026-12-20)

| Id | Decision | Effect |
| --- | --- | --- |
| D-MEM-1 | **mem0's algorithm, IC's store** | One RLS-protected, field-encrypted table in the primary database (`AgentMemory`). No mem0 package, no second persistence path: the refusal of `@flue/postgres` ("a second persistence path around RLS, the encrypted-field manifest and the hash-chained audit trail") binds this store too |
| D-MEM-2 | **Per agent only** | A memory is its agent's alone. No shared pool across agents or tenants |
| D-MEM-3 | **Committed directly, guarded and audited** | A memory is written without a proposal, by the platform after the run, never by a tool the agent calls (an agent-callable write would collide with the MCP surface's ban on write tools). Every fact passes the input guard, is sanitised and is audited by id |
| D-MEM-4 | **Read and delete under Views** | One page, folded under the agent register's Views menu: people read an agent's memories and delete one or all. No editing |
| D-MEM-6 | **Its own permissions** | `agent_memory`: `recall` for every product role; `view` and `manage` for OWNER, ADMIN and AI_ADMIN only (AUDITOR waits for counsel). API keys: `agent_memory:read` and every wildcard carry `recall` and nothing else |
| D-MEM-5 | **Settings on the profile version, plus a workspace veto** | An agent's memory settings (mode, retention, kinds) live on `AgentProfileVersion` and nowhere else: the version is approved by a person other than its author and frozen, so its approval is the authority. No policy-card ceiling. The workspace's owner switch, off by default, can only take memory away |

## Current state (true today)

Steps 1 to 4 are built: the store, each version's memory settings with the
workspace's switch, the embedding, and the permissions. Nothing in production writes or reads a memory yet:
there is no route, tool, page or job that does, so a version that asks for
memory and a workspace that allows it change nothing until recall and remember.

- **The table** is `AgentMemory` in `prisma/schema/agentic.prisma`, migration
  `20261220130000_agent_memory`. Tenant-scoped under RLS + FORCE with the
  insert policy. Per agent by a WHERE in every read and write.
- **Append-only, held by the database.** The trigger `agent_memory_append_only`
  admits only the one-time `supersededAt` stamp and the key-rotation re-wrap of
  the two encrypted columns. A change of fact is a new row naming the one it
  replaces (`supersedesId`), and the trigger
  `agent_memory_supersedes_own_agent` refuses one naming another agent's row. A
  person deletes rows outright.
- **One live row per agent and fact.** A partial unique index on
  `(tenantId, agentId, textDigest) WHERE supersededAt IS NULL`. The digest is
  `keyedChangeDigest('agent-memory', tenantId + NUL + normalised text)`: it
  dedupes without the text and cannot be compared across tenants.
- **Encrypted.** `memoryText` and `memoryEmbedding` are in the Epic B manifest,
  under names no other model uses. The vector is encrypted too (unlike the
  knowledge store's), because recall ranks one agent's few hundred rows in
  process after decrypting them (`src/lib/agentic/memory/similarity.ts`) and
  needs no ANN index.
- **The one writer** is `AgentMemoryRepository`
  (`tests/guards/agent-memory-single-write-seam.test.ts`), reached through
  `src/app-layer/usecases/agent-memory.ts`:
  - `listAgentMemories`: a holder of `agent_memory.view`.
  - `deleteAgentMemory`, `wipeAgentMemories`: a person holding
    `agent_memory.manage`, never a key, an agent or a job.
  - `writeExtractedMemories`: only a context whose `agentId` is the agent, so no
    person writes a memory and no agent writes another's. The agent must be
    ACTIVE, the write is at most 50 facts, the live set at most 500, and a full
    memory refuses the whole write. The caller hands text only: the write
    embeds it (below), so no caller supplies a vector or a revision.
- **Never in a sink.** Audit rows carry ids, counts and digests; the audit
  extension records no value of an encrypted column. Every write names the
  agent and the card version (`local/require-agent-attribution`).
- **Closed vocabularies.** Categories `FACT`, `PREFERENCE`, `PROCEDURE`,
  `OUTCOME` (`src/lib/agentic/memory/categories.ts`, held equal to the CHECK).
  Personal and health categories do not exist.

### The settings (Step 2)

- **Three columns on `AgentProfileVersion`**: `memoryMode` (`OFF`, `RECALL`,
  `RECALL_AND_REMEMBER`), `memoryRetentionDays` (7, 30, 90, 180 or 365, set
  exactly when the version remembers) and `memoryCategories` (the kinds above,
  empty exactly when the mode is `OFF`). Migration
  `20261220150000_agent_profile_memory`; the CHECK
  `AgentProfileVersion_memory_shape` holds the vocabulary and the shape, and
  the lifecycle trigger freezes the columns with the rest of the version. They
  are not in the content hash, as the tool list is not. Every version written
  before Step 2 reads `OFF`.
- **One pure rule** (`src/lib/agentic/memory/profile-memory.ts`):
  `checkProfileMemory` refuses a broken setting by name (`MEMORY_*`) at save
  and again at approval; `parseStoredProfileMemory` reads a stored setting back
  strictly, so a run executes what was approved or nothing; and
  `effectiveProfileMemory` is the one place the version and the workspace meet.
- **The run definition** carries the setting as `ProfileRunSpec.memory`, absent
  for `OFF`, so every existing version compiles as it did.
- **The workspace's switch** is `TenantSecuritySettings.agentMemoryEnabled`, an
  agent oversight setting (`usecases/agent-oversight-settings.ts`, the one
  writer): an owner in person, off by default, audited
  `AGENT_OVERSIGHT_SETTINGS_CHANGED`. The profile view reports it, and the
  Behaviour tab says when it keeps a version's memory off.
- **The editor** has a Memory block (mode, retention when remembering, kinds),
  and each version shows its setting to the approver.

### The embedding (Step 3)

- **One wrapper**, `src/app-layer/services/agent-memory-embedding.ts`:
  `embedMemoryPassages` for a write, `embedMemoryQuery` for recall (Step 5).
  It routes by the tenant's residency through `getEmbeddingProvider`, the
  in-deployment TEI route, in batches of `INDEX_EMBED_BATCH`.
- **All or nothing.** A call returns a vector for every text or one named
  refusal: `ROUTE_REFUSED` (with the route's reason), `EMBED_FAILED` (with the
  seam's), `UNUSABLE_VECTOR` (another model or dimension than the provider's,
  a wrong count, a short, non-finite or all-zero vector) or
  `REVISION_UNREPRESENTABLE`.
- **The revision is the answer's**: `<model>@<dims>`
  (`src/lib/agentic/memory/embedding-revision.ts`), the model the service
  reported and never the provider id, so a CPU and a GPU arm of one model are
  one revision. Recall scores only rows of the query's revision.
- **The write embeds before its transaction**, each distinct fact once, in its
  first spelling, and stores the seam's vector, revision and length on every
  row. A refusal refuses the whole write, `MEMORY_EMBEDDING_UNAVAILABLE` (409,
  naming the embedding reason): a memory nobody can recall is not stored.
- **Metric** `agent_memory.embed` { input_type, outcome, reason }; no text
  reaches a log line or a metric.

### The permissions (Step 4)

`agent_memory: ['recall', 'view', 'manage']` in `PERMISSION_SCHEMA`
(`src/lib/permissions.ts`), by decision D-MEM-6:

| Role | recall | view | manage |
| --- | --- | --- | --- |
| OWNER, ADMIN, AI_ADMIN | yes | yes | yes |
| EDITOR, READER, AUDITOR | yes | no | no |
| External auditor, Client | no | no | no |

- **Recall is every product role's** because a run acts as the person who
  started it: a role without it would make the agent run without its memory
  for that person. Recall reads only the agent's own memories, inside its run.
- **AUDITOR does not read memories**, though it reads the rest of the agent
  inventory: a memory can name a person, and that read is open with counsel.
- **A custom role saved before Step 4** takes `view` and `manage` from its own
  `admin.agent_registry` (`DERIVED_FROM_KEY`), never from its base role, so it
  reads and removes memories exactly when it could before and an AUDITOR-based
  role gains nothing. `recall` comes from the base role. A new save states the
  domain, like every other.
- **API keys**: `agent_memory:read` carries `recall` and nothing else, and so do
  `agent_memory:*` and `*` (owner decision). No scope carries `view` or
  `manage`, so no key reads or removes memories.

### What main already had, and the design now uses

The first draft of this design was written against main 3.95.0. By 3.596.0 main
had grown three things the draft would have built again, and one it assumed:

| The draft assumed | Main has | This design now |
| --- | --- | --- |
| A new text-embeddings sidecar | `tei-embed` in `deploy/docker-compose.prod.yml` behind `src/lib/ai/embeddings/` (`inflect-local/…`, `intfloat/multilingual-e5-small`, 384 dimensions, routed by residency, refusing rather than falling back) | Embeds through that seam. No new container |
| No vector store | The pgvector knowledge store behind `VectorRepository` | Not used for memory: its search filters by source model only, so one agent's recall would be a tenant-wide top-k filtered afterwards, and `KnowledgeChunk` is the only home of chunk text by decision D-L4-2 |
| Columns `content`, `embeddingJson` | A manifest field name is encrypted on every model outside the manifest (#6123) | `memoryText`, `memoryEmbedding` |
| A persona library (`personaUrn`) | No persona library. The customisation surface is the agent profile (`AgentProfileVersion`, approved by a second person) | Scope by agent; each memory pins the card version and the profile version its run had |

## Roadmap (future direction)

One pull request per step, each following `docs/new-subsystem-checklist.md`.

1. **The store** — built (above).
2. **Embedding** — built as Step 3 (above).
3. **Permission domain** — built as Step 4 (above).
4. **Authority** — built as Step 2 (above), by decision D-MEM-5: the settings
   live on the profile version, with the workspace's switch as the veto. The
   policy-card ladders the first draft proposed are not built. What remains is
   a per-run cap on how many memories recall returns, which belongs with
   recall (step 5).
5. **Recall.** `recall_memory`, one MCP read tool riding `runReadTool` (every
   gate, the guard, the review latch, the provenance block marked not an
   instruction). The agent comes from the context, never an argument.
6. **Remember.** After a run on IC's engines, a platform-side extraction
   (mem0's two-call shape, ADD / SUPERSEDE / NONE) over the run's guarded tool
   results, refused for a flagged run, a killed or inactive agent, an AUDIT-mode
   guard and a spent budget; each fact guarded, sanitised, capped and written
   through `writeExtractedMemories`.
7. **Customisation UI** — built with Step 2: the Memory block in the profile
   editor (mode, retention, kinds) and the setting on each version.
8. **Retention and DSAR.** A sweep deleting expired and superseded rows; the
   DSAR erasure deletes memories naming the person (`subjectUserId`) and is
   declared in `ERASURE_DISPOSITIONS`.
9. **The page.** `/agents/memory` under the register's Views menu: one list per
   agent, delete with the undo toast, wipe behind a typed confirmation, the
   tenant veto on Admin → Security.
10. **Evaluation and red team.** Planted instructions in tool results stay data;
    a recalled memory never changes a tool set; isolation across agents and
    tenants under load.

### Open items

- Counsel: whether a memory naming a person needs its own Article 30 entry, and
  whether an AUDITOR may read memories (until then it may not: D-MEM-6).
- Ops: none. The embedding reuses `tei-embed`; a deployment without
  `AI_EMBED_LOCAL_*` refuses every memory write by name.
