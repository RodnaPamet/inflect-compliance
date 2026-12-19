# 2026-12-19 — The lightweight agent builder (Inflect Business P11.3c)

## Design

U25 asks for one agentic engine shared by every module, and for module users a
lightweight builder rather than the full agent register: choose a template or
describe the job, pick tools from the modules the workspace holds, set the
triggers, test it, and switch it on. The register itself (`admin/agents`) is
GRC, so a workspace whose organization holds CRM alone cannot reach it.

The builder is a PLATFORM root, `admin/agent-builder`, over the register's own
usecases. It holds no authority of its own:

```
POST admin/agent-builder/agents
  ├─ refuse before writing: tools outside the held modules, a template of a
  │  module not held, a version the profile save would refuse
  ├─ advisory lock agent-builder:<tenant>, same-name check, registerAgentInTx
  │     (the agent and its EU AI Act entry, classified by the person)
  ├─ grantAgentTool per tool (scope, tier and module checks)
  ├─ createAgentProfile (version 1)
  └─ submitAgentProfileVersion
then, per agent, the register's own acts behind a builder check:
  approve / reject (four eyes) · Test run · risk assessment · switch on / off
```

What makes an agent the builder's is its authority: live, not an auditor or a
legacy placeholder, and every grant a module tool (`isBuilderAgent`). An agent
holding a legacy tool is the full register's, and the builder answers 404 for
it, so the builder can never move an agent the register governs.

Templates are module data: each module declares its own
(`src/lib/modules/<m>/agent-templates.ts`), and one registry reads them through
a seam in `eslint-rules/module-boundaries.js`. CRM ships two, a pipeline review
and a weekly sales brief, over its three read tools.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/agent-builder.ts` | the builder: what it offers, the next step, build, revise, and the register's acts for a builder agent |
| `src/app-layer/schemas/agent-builder.schemas.ts` | strict build and behaviour bodies |
| `src/app/api/t/[tenantSlug]/admin/agent-builder/**` | ten routes, each `requirePermission('admin.agent_registry')` behind the profile switch |
| `src/lib/modules/agent-template-types.ts`, `agent-templates.ts`, `crm/agent-templates.ts` | the template shape, the registry, CRM's templates |
| `src/app-layer/usecases/agent-registry.ts` | `registerAgentInTx`, the registration's body in the caller's transaction |
| `src/app-layer/usecases/agent-profiles.ts` | `checkAgentProfileVersionInput`, the save's pure half |
| `src/lib/auth/guard.ts`, `src/lib/security/route-permissions.ts`, `src/lib/modules/policy.ts`, `docs/inflect-business/ownership-map.*` | the root's registrations |

## Decisions

- **A sibling of `admin/agents`, not a child.** That subtree is GRC and its
  `[agentId]` segment would read `agent-builder` as an agent id (the same
  reason `admin/a2a` sits beside it).
- **AI_ADMIN reaches it.** `ai-admin-handler-authz` allows a route outside the
  AI_ADMIN prefixes to name only keys a READER holds; every builder route takes
  `admin.agent_registry`, which an AI_ADMIN holds, over the same usecases it
  already reaches under `admin/agents`. Same authority, same keys.
- **Derived, not asked.** The register asks for an autonomy level, a data scope,
  reversibility and provenance. The builder derives the first two from the
  tools (the highest autonomy any needs, the widest rung any reaches) and fixes
  the rest (first party, a deployer's, reversible), so a module user is never
  asked a question whose wrong answer widens an agent. The EU AI Act
  questionnaire stays the person's: an unanswered entry is never a quiet
  MINIMAL.
- **Refuse before writing.** The tools, the template and the version's text are
  checked before the registration, so a refusal leaves nothing behind. A later
  failure (a grant racing a change) leaves a builder agent whose next step says
  what is missing, and saving its behaviour again finishes it.
- **No new audit action.** Every write is the register's, and each writes its
  own audit row.
- **Read only for now.** The builder offers the modules' read tools. Proposals
  from module agents join the one proposal queue in a later step.
