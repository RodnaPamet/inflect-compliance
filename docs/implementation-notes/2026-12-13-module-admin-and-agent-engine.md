# 2026-12-13 — One admin console and one agentic engine across modules

The module-boundary checks (`2026-12-13-module-boundary-checks.md`) made the
task engine the Platform layer every module attaches its work to. The owner
decided the same for two more layers on 2026-12-13: one admin console (U24) and
one agentic engine (U25), with module users getting a lightweight agent builder
on that engine rather than the full agent register. This change records both in
the ownership map and adds the checks that keep a module from growing its own.

## Design

The map moves the shared surfaces to Platform and leaves the register where it
is:

| Moved to Platform | Stays GRC |
| --- | --- |
| `admin/ai-features` (page and API), `admin/agent-driver`, `admin/managed-agents`, `admin/hosted-managed-agents`, `admin/flue-wiring` | `agents`, `admin/agents` (the register: profiles, grants, kill switch, harness, probes), `admin/a2a`, `admin/agent-oversight` |
| `agent-runs`, `agent-proposals` (pages and APIs) | `assistant`, `ai`, `agent-receipts`, flat `mcp` and `a2a` |
| `org-api:agent-switches`, `org-api:agent-turn-caps` | `agentic.prisma` (every table) |
| jobs `agent-invoke-dispatch`, `agent-proposal-expiry`, `agent-run-execute`, `agent-run-reaper`, `managed-agents-provision-in-force` | every other agent job (hygiene, recertification, harness, narrative) |

Three layers of checks, each where it can see its subject:

| Check | Holds |
| --- | --- |
| `local/module-boundaries` (Lint) | a module loads no model or agent SDK (`AGENT_PACKAGES`); from `src/lib/agentic`, `src/lib/mcp` and `src/lib/ai` it takes only `import type` from `src/lib/mcp/tools/types`, and only in `src/lib/modules/<m>/agent-tools.ts` (`AGENT_ENGINE_SEAMS`); the tool registry imports that file through a `SEAMS` entry, and nothing else of the engine may |
| `module-admin-console` (Ratchets) | the console and the U24 settings roots are PLATFORM; a module's settings are a section at `admin/<module>…`, never a `settings`/`admin`/`config` segment under its own pages, never nested under another console root; the organization's module grants are PLATFORM when they land |
| `module-agent-engine` (Ratchets) | the engine's surfaces and jobs are PLATFORM and the register stays GRC; no module model, enum, job or route is agent machinery of its own; module code touches no engine table whatever its owner; `AGENT_PACKAGES` covers every model SDK in `package.json`; the one engine seam is the file the registry imports |

## Files

| File | Role |
| --- | --- |
| `docs/inflect-business/ownership-map.json`, `ownership-map.md` | the moves above, with notes naming U24, U25, U26 and what P11 decides |
| `eslint-rules/module-boundaries.js` | `AGENT_PACKAGES`, `AGENT_ENGINE_TREES`, `AGENT_ENGINE_SEAMS`, the registry seam, `isAgentPackage`, `agentEngineTreeOf`, `agentEngineSeamFor` |
| `eslint-rules/rules/module-boundaries.js` | messages `agentPackage` and `agentEngine` |
| `eslint-rules/__tests__/module-boundaries.test.ts` | the agent-tools file, the registry seam, every refusal |
| `tests/guardrails/module-admin-console.test.ts`, `module-agent-engine.test.ts` | the two guardrails, each with fixtures proving its rule |

## Decisions

- **The dependency points from the engine to the module.** A module declares
  its tools as data in `src/lib/modules/<m>/agent-tools.ts`, typed by the shared
  tool types; `src/lib/mcp/tools/registry.ts` imports that file and offers the
  tools only while the module's grant holds; handlers call the module's own
  usecases. Agreed with the phase thread, which builds it in P11. A type-only
  seam cannot start a run, and a module that cannot import the engine cannot
  drive it around the funnel, the grants or the kill switch.
- **Engine tables are refused by kind, not by owner.** `agentic.prisma` is GRC
  today, so the data rule already refuses it. The engine-table check holds
  regardless, because P11 may make the builder's tables Platform, and a
  Platform table a module writes directly is a run that skipped the funnel.
- **Names are judged on words, not substrings.** A CRM has human sales and
  support agents, so "agent" alone never matches; an agent's run, profile, tool,
  skill or session does, as do LLM, prompt, embedding, copilot, MCP and A2A.
  The route check reads a segment after any `crm-`/`erp-` prefix, so `crm-mcp`
  is caught.
- **Module settings sit directly under `admin`.** `admin/modules` is the
  OWNER-only module switch, and a route rule matches by prefix, so a CRM
  section nested there would demand the tenant-lifecycle key for day-to-day
  settings. The check generalises that: a module section is at `admin/crm…` or
  `admin/erp…`, never under another console root.
- **The register and the assistant stay GRC for now.** Module users get the
  builder, not the register (the owner's words). Where the builder's routes and
  tables sit, and whether the assistant becomes the engine's chat for every
  module, are P11's decisions; the map notes say so, and the register roots are
  pinned GRC so the heavy register cannot become every module's by a map edit.
- **The organization's grant roots are checked before they exist.**
  `org-api:modules` and `org-page:modules` are P02's (U26). The map test refuses
  an entry for a route that is not on disk, so the guardrail checks them when
  they appear rather than reserving them now.
