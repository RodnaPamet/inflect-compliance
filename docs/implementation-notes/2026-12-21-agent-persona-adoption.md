# 2026-12-21 — Adopting a persona (agent personas, Step 3)

## Design

Starting an agent's profile from a persona is an ordinary first save with two
additions: the version carries the source mark of Step 2, and an AI system that
states no purpose gets the persona's (owner decisions D2 and D4).

```
POST …/profile/personas { personaKey, personaVersion, edited? }
  brake → register key → a person → known persona, version as shown
  createAgentProfile(ctx, agent, edited ?? persona input, { personaKey, alongside })
     one transaction: profile, version 1 (DRAFT, marked), then alongside():
        lock AiSystem row → purpose empty? → fill + AI_SYSTEM_PURPOSE_FILLED
```

GET answers what the adoption would answer, asked the same way: `blocked`,
`fillsPurpose`, and per persona the tools the agent is not granted.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/agent-persona-adoption.ts` | List and adopt |
| `src/lib/agentic/personas/brake.ts` | `AGENT_PERSONAS_ACTIVE`, false when this step shipped |
| `src/app-layer/usecases/agent-profiles.ts` | `PersonaAdoptionSource.alongside`, run in the profile's transaction |
| `src/app-layer/repositories/AiSystemRepository.ts` | `fillEmptyPurpose`, under a row lock |
| `src/app/api/t/[tenantSlug]/admin/agents/[agentId]/profile/personas/route.ts` | The route |
| `tests/integration/agent-persona-adoption.test.ts` | Every rule on the real database, two tenants |
| `tests/guards/agent-persona-adoption-seam.test.ts` | The brake is one literal, asked first; one adopter |

## Decisions

- **The brake came forward from Step 5.** The route and the picker would
  otherwise be live before the red team has read the personas. The roadmap's
  content is unchanged; only the order moved.
- **An ungranted tool is refused, not dropped.** Dropping it would save a
  persona other than the one the person read, under that persona's mark. The
  person grants it on the Tools tab, or sends an edited version without it.
- **The caller names the persona version it was shown.** The catalogue ships
  with the deployment, so it can move while an editor is open.
- **"Empty" is decided on the value read back.** The purpose column is
  encrypted, so a blank purpose cannot be asked of a WHERE clause. The row lock
  is what makes read-then-write safe against a purpose written meanwhile.
- **The purpose is filled inside the profile's transaction**, through a callback
  rather than a second call, so a refused adoption cannot leave a purpose
  behind and an adoption cannot succeed without it.
- **Only an unedited adoption fills the purpose.** The conformity draft prints
  the purpose as the system's intended purpose, and no route edits it. Filing
  the persona's sentence for a version the person rewrote would be a false
  statement they could not correct; an empty one prints as "to be completed".
  "Unedited" is the mark's own hash comparison, not whether `edited` was sent.
- **Typed error classes, not `AppError`.** The error dictionary collects only
  those, so an `AppError` sentence would reach a Bulgarian reader in English.
