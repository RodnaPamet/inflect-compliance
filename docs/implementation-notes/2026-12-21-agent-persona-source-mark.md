# 2026-12-21 — Persona source mark on profile versions (agent personas, Step 2)

## Design

Decision D3 (owner, 2026-12-21): each profile version records the persona and
version it started from, frozen with the version. Three nullable columns on
`AgentProfileVersion` hold it: `personaKey`, `personaVersion`,
`personaContentHash`.

```
createAgentProfile(ctx, agent, input, { personaKey })
   └─ personaSourceMarkFor(key)  ← catalogue: current version,
                                    hash of prepareVersion(personaProfileInput)
createAgentProfileVersion(ctx, agent, input)
   └─ mark = latest version's mark (carried forward, never re-based)
getAgentProfile → persona: { key, version, edited, catalogueVersion }
   edited = personaComparableHash(stored settings) !== personaContentHash
```

The database admits all three columns or none (CHECK, written with
`num_nonnulls` because a NULL CHECK passes) and the lifecycle trigger freezes
them with the rest of the version.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/personas/source-mark.ts` | The comparable hash and the stored-mark reader; server only |
| `src/app-layer/usecases/agent-profiles.ts` | Writes the mark, carries it forward, derives `edited` in the view |
| `prisma/schema/agentic.prisma` | The three columns |
| `prisma/migrations/20261221230000_agent_profile_persona_mark/` | Columns, CHECK, the lifecycle function replaced with them frozen |
| `tests/unit/agent-persona-source-mark.test.ts` | Every hashed setting; each persona's hash pinned to its version |
| `tests/integration/agent-profile-persona-mark.test.ts` | Mark, carry-forward, edited, refusal, CHECK, freeze, two tenants |

## Decisions

- **The hash is of the persona as the save prepares it**, not of the catalogue
  object. Sanitising, sorting and the memory's canonical form are applied to
  both sides by the same code, so an unedited adoption compares equal after a
  round trip through the database.
- **The mark is a profile's source, carried on every version.** A new version
  copies the latest version's mark. Edits never re-base it, so `edited` keeps
  comparing against the persona as adopted, and a newer catalogue version is
  shown beside it (`catalogueVersion`) rather than silently absorbed.
- **The hash covers flow, sub-agents, compaction and deferred tools** although
  no persona has them, so adding one reads as edited.
- **Not in the content hash.** Approval binds what the agent does; the mark
  says where the text came from. Folding it in would change the hash domain of
  every marked version for no gain to the approver.
- **The caller names a key only.** The version and hash come from the
  catalogue, so a mark can never claim a persona said something it did not.
  Only Step 3's adoption usecase will pass the key.
- **The hash lives apart from the catalogue** because it needs `node:crypto`
  and the picker (Step 4) imports the catalogue from a client component.
