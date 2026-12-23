inflect · microsoft agent 365 · design v1 · 2026-12-12

# Microsoft Agent 365 in Inflect: registering our agents in the customer's Microsoft control plane

> **Status: living design** — research into Microsoft Agent 365 (the SDK, the
> CLI, Entra Agent ID, the observability service and the Work IQ tools) and the
> plan for how Inflect's agentic engine joins that ecosystem. Step 1 (the
> blueprint connection) and Step 2 (agent identities, the run gate, the agent
> page card and the retirement disable) are
> built. The **Current state** section is true today; the **Roadmap** section is
> the plan, one pull request per step, under the epic issue that links this
> document. Facts were read on 2026-12-12 from Microsoft Learn
> (`learn.microsoft.com/en-us/microsoft-agent-365/…`, `…/entra/agent-id/…`,
> `…/graph/api/resources/agentidentity`) and from the published npm packages
> `@microsoft/agents-a365-*` 3.0.0 and `@microsoft/opentelemetry` 1.6.0. Parts
> of Agent 365 are preview (Work IQ tools, notifications, agent user accounts):
> re-read the cited page before building any step. If the code contradicts a
> fact here, the code wins and the pull request that finds it corrects this
> document.

## The answer, briefly

Agent 365 is Microsoft's control plane for agents in a customer's Microsoft 365
tenant: a registry in the Microsoft 365 admin center, Entra identities for
agents, and Purview, Defender and Entra policies applied to what those agents
do. It does not run agents. An agent built elsewhere joins it in three ways,
and Inflect uses all three:

1. **Identity.** Each agent gets an **Entra agent identity**, a service
   principal of type `agentIdentity`, created from an **agent identity
   blueprint** (an app registration that holds the credentials and the
   permissions its identities inherit). The agent then appears in the
   customer's admin center registry, carries sponsors, and can be disabled by
   the customer's own administrators. Disabling the blueprint stops every
   identity it made.
2. **Observability.** The agent posts OpenTelemetry spans to
   `agent365.svc.cloud.microsoft`, authenticated as its own agent identity.
   Those spans are what Defender, Purview and the admin center show about the
   agent. The span schema makes the prompt and response **mandatory**.
3. **Tools and channels.** The agent may call Microsoft's hosted MCP servers
   (Work IQ: Mail, Calendar, Teams, SharePoint and others) on behalf of a
   signed-in user, and may be reached from Teams and Outlook through a
   messaging endpoint.

Inflect is already the system of record for its tenants' agents (the agent
register, grants, the funnel, kill switches, retirement). Agent 365 does not
replace any of that. It gives a customer who lives in Microsoft 365 the same
agents in the place their administrators already look, under the identities
and policies their tenant already enforces. The rule that governs every step
below: **Agent 365 may narrow what an Inflect agent can do, never widen it.**
A disabled Entra identity stops the agent's runs; an enabled one grants
nothing the register has not granted.

## Current state (true today)

- **The `microsoft-agent-365` connection exists** (Step 1,
  `src/app-layer/integrations/providers/microsoft-agent-365/`). It stores the
  customer's Entra tenant id, the blueprint's client id (both GUIDs, held at
  save) and a client secret. Its Test makes one client-credentials token
  request to `login.microsoftonline.com` for Microsoft Graph and reads the
  issued token's `tid`, `appid` / `azp` and `roles`: valid only for this
  tenant, this application and `AgentIdentity.CreateAsManager`. A token whose
  claims cannot be read is refused, not passed. It creates nothing in the
  tenant and writes nothing in Inflect. It uses the generic connection form on
  Admin → Integrations, because it has no host field to hide.
- **A registered agent can be given an Entra agent identity** (Step 2,
  `usecases/agent-entra-identity.ts`, the only writer of `AgentEntraIdentity`;
  `POST/DELETE /api/t/:slug/admin/agents/:agentId/agent-365` under
  `admin.agent_registry`, a person only). Registering claims the agent with a
  PENDING row, creates the identity through the blueprint
  (`POST /beta/servicePrincipals/microsoft.graph.agentIdentity`, named
  `Inflect: <agent> (<agent id>)`) with the owner as sponsor, and records it
  ACTIVE; removing deletes it in Entra and marks the row DELETED. The sponsor
  is the owner's Entra object id from the Entra directory sync of the SAME
  tenant, by exact email, exactly one account; otherwise nothing is created.
- **The agent page shows it.** The Microsoft Agent 365 card on the agent's
  overview (`tabs/Agent365IdentityCard.tsx`, register key to read) shows the
  state, the Entra object id and the dates, and offers Register, Remove and
  "Disable in Entra" only where the server's own `offers` say so
  (`getAgentEntraIdentity` returns them for the viewer).
- **Retirement disables the identity.** After `retireRegisteredAgent` commits,
  it sets the identity's `accountEnabled` to false
  (`PATCH /beta/servicePrincipals/{id}`) and records the row DISABLED, audited
  `AGENT_ENTRA_IDENTITY_DISABLED`; an identity already gone is recorded
  DELETED. It never throws and never undoes the retirement: a disable Graph
  does not confirm leaves the row ACTIVE, and the card offers the retry
  (`PATCH …/agent-365`, a RETIRED agent only). The only body this product ever
  PATCHes is `{ "accountEnabled": false }`.
- **Run admission reads Entra for a registered agent.** `startWorkflowRun` and
  every queued segment ask `agentEntraIdentityRunRefusal`: an agent with an
  ACTIVE identity whose Entra account is disabled, deleted or unreadable, or
  whose connection is disabled, is refused by name; an agent with none is not
  read. Nothing in Inflect changes when Entra disables it.
- **An owner can opt in to the export, and runs are queued** (Step 3a,
  `usecases/agent-365-telemetry-setting.ts`, the only writer of the opt-in
  columns and, besides the trigger, of `Agent365TelemetryExport`;
  `GET/PUT /api/t/:slug/admin/agent-365-telemetry` under
  `admin.tenant_lifecycle`, a person only; the section on Admin → AI
  features). Turning it on needs the acknowledgement and exactly one enabled
  Agent 365 connection; it records who acknowledged and when, and a CHECK
  refuses an enabled switch that names nobody. Turning it off is always
  allowed and cancels every pending export in the same transaction. While it
  is on, the SECURITY DEFINER trigger `agent365_telemetry_enqueue()` inserts
  one PENDING export when a run of an agent with an ACTIVE identity reaches
  COMPLETED, ABORTED, FAILED or EMPTY_CATALOGUE (at update or at insert), at
  most one per run. `app_user` holds no INSERT on the table.
- **Queued runs are sent** (Step 3b, `usecases/agent-365-telemetry-export.ts`,
  run every two minutes by the `agent-365-telemetry-export` job). Each due row
  is claimed with a lease, re-checked (opt-in on, identity ACTIVE, or it is
  CANCELLED), and sent with the agent identity's own token: the blueprint's
  token-exchange token with `fmi_path` naming the identity, exchanged for the
  observability audience, and refused unless the final token is app-only, for
  that audience, that agent and that tenant
  (`providers/microsoft-agent-365/observability.ts`). Eligibility is read
  first; a 503 there is "ask again". The spans are one `invoke_agent` root,
  one `chat` per decision row and one `execute_tool` per tool step, built by
  the pure `src/lib/agentic/agent365-otlp.ts` from stored rows only: the
  run's input and summary, each model reply, each tool's arguments; a prompt
  and a tool result go as placeholders naming their digest, and every text
  passes `guardEgress` first. A run that read data that is a person's own (a
  module's records, or the member's mail and files) sends no text at all: each
  one goes as a placeholder saying so. The row settles from the service's per-sink
  answer, never from the 200 alone: SENT (a sink sent, none rejected),
  REJECTED, REFUSED (the token or the service; `MISSING_OTELWRITE_ROLE` by
  name), NOT_ELIGIBLE (not eligible, or no sink routed it), or FAILED after
  six attempts of back-off. The owner's section counts the last 30 days and
  words the latest problem. Metric: `agent365.telemetry.export.outcome`.
- **A member can sign in with Microsoft for Work IQ, for one run** (Step 5a,
  `usecases/agent-365-work-iq.ts`, the only writer of `Agent365WorkIqToken`;
  `GET/POST/DELETE /api/t/:slug/agent-365/work-iq` and the callback
  `/api/integrations/agent-365/work-iq/callback`; the Work IQ section inside
  the agent's Agent 365 card). The connection names the customer's own
  sign-in app (`workIqClientId`, `workIqClientSecret`, optional
  `workIqUserScope`, default `api://<blueprint>/access_agent`). The round trip
  is authorization code with PKCE, bound to the browser and the member by a
  sealed cookie, and asks for no `offline_access`, so no refresh token exists.
  The token is kept only if Entra issued it in the blueprint's tenant, for the
  blueprint, delegated, and for the member's OWN account: its object id must
  equal the member's account in that tenant's Entra directory sync (exact
  email, one account), the sponsor's match; otherwise nothing is stored and
  the failure is audited by code. It is encrypted (Epic B), staged until the
  member's next run claims it (`claimWorkIqTokenForRun`, called by Step 5b),
  ERASED by the trigger `agent365_work_iq_token_erase()` when that run
  settles, at most two hours old, and swept by `data-lifecycle` once expired.
- **A run can exchange its member's token for a Work IQ token** (Step 5b1,
  `workIqTokenForRun` in `usecases/agent-365-work-iq.ts`, the exchange in
  `providers/microsoft-agent-365/work-iq-obo.ts`). It reads the run's held
  token, the run's agent and that agent's ACTIVE Entra identity, and the
  connection the identity was made through, which must still name the same
  Entra tenant and blueprint. Then two hops to the fixed Microsoft host: the
  blueprint's token-exchange token (shared with the exporter, in
  `entra-token-exchange.ts`), and the agent identity's on-behalf-of request
  with the member's token as the assertion, for
  `api://workiq.svc.cloud.microsoft/.default`. The issued token is refused
  unless it is delegated (`scp`), for Work IQ (the URI or its application id
  as `aud`), for the run's member (`oid`), issued to the agent identity
  (`appid`/`azp`) and in the tenant (`tid`). Nothing is stored, and no
  transaction is held across Entra. The resolver calls it for a run's Work
  IQ reads (5b3).
- **Work IQ's tools are reviewed with the reviewer's own sign-in** (Step 5b2,
  `usecases/agent-365-work-iq-tool-review.ts`, the only writer of
  `Agent365WorkIqToolCatalogue`; owner decisions of 2026-12-13). A Work IQ
  server is an `mcp-server` connection whose URL host is
  `workiq.svc.cloud.microsoft` (`work-iq-server.ts`); it is never called with a
  stored credential (`authorizationFor` refuses, and the generic Test reports
  why without contacting anything). On Agents → External tools, a person with
  the register key signs in with Microsoft through the customer's sign-in app,
  which asks Work IQ's scope directly, so the app must carry Work IQ's
  delegated permissions with consent. The callback is 5a's (one redirect URI;
  the sealed flow names its purpose and the connection), checks the account is
  the reviewer's own as 5a does, reads `tools/list` ONCE, and keeps only the
  definitions, encrypted, for 15 minutes (a CHECK holds the bound), never the
  token. Approval pins from that list through the ordinary approval; without
  one the catalogue answers 409 `WORK_IQ_TOOLS_NOT_READ`.
- **A run reads Work IQ as the member who started it** (Step 5b3; owner
  decisions of 2026-12-13). Only a run the member starts themselves claims
  their staged sign-in (`runMayClaimWorkIq`: an Ask, a Test run or a run
  started by hand; never an automation rule, an API key, an A2A delivery or
  a job), and only when the agent holds a grant on a Work IQ connection, in
  the transaction that creates the run (`claimWorkIqAtAdmission`). The run
  starts whatever the answer. Each engine passes its run id to
  `resolveMcpInvocation`; for a Work IQ connection the resolver exchanges the
  run's token (5b1) once per segment, reads `tools/list` with it, and offers
  only the granted tools whose live definitions still match their pins. A
  Work IQ tool is a read only when its name is one of Microsoft's eight reads
  (`WORK_IQ_READ_TOOLS`) and the server does not declare `readOnlyHint:
  false`; an offered read takes the read path whatever its annotation omits.
  A build for no run, a run holding no sign-in or a refused exchange offers
  no Work IQ tool and logs the reason by name.
- **A run writes Work IQ as the member, on the ladder** (Step 5b4a; owner
  decisions of 2026-12-13). The four writes of Microsoft's tool reference
  (`WORK_IQ_WRITE_TOOLS`: `create_entity`, `update_entity`, `delete_entity`,
  `do_action`) are offered beside the reads, on the external write ladder;
  any other tool, one Microsoft adds later included, is still withheld.
  `update_entity` and `delete_entity` keep the prior-state rule (nominate
  `fetch` as their read); `create_entity` and `do_action` record that there
  was nothing to read (`workIqNothingToReadPriorState`), so no collection is
  read into the journal. DRY_RUN records, PROPOSE_ONLY queues a proposal, and
  AUTOMATIC needs an approved parameter set, opens the row as any unattended
  write does, then sends it inside the run on the run's own token
  (`sendWorkIqWrite`, with the dispatch pass's claim and settling
  rules). The dispatch pass never sends a Work IQ row: it leaves a fresh one
  to its run and settles one never claimed after an hour FAILED.
- **A person approving a Work IQ write sends it on their own sign-in** (Step
  5b4b, `usecases/agent-365-work-iq-write-approval.ts`; owner decisions of
  2026-12-13). On the proposals page a Work IQ write's Approve signs the
  approver in with Microsoft through the customer's sign-in app, asking Work
  IQ's scope directly (`POST /api/t/:slug/agent-proposals/:id/work-iq-approve`,
  the approve route's gate, a person only). The shared Work IQ callback holds
  the token to the approver's own account, then calls the ordinary
  `approveAgentProposal` with it, so every rule of the queue applies; a first
  signature of a tiered proposal sends nothing. `openApprovedExternalWrite`
  makes the dispatch pass's PROPOSE_ONLY drift check with that token for an
  update or a delete, opens the row and sends the write in the approver's
  name. The token is used for that write and kept nowhere. Without it,
  approving a Work IQ write is refused before anything is written, and so is
  approving one whose connection moved off Work IQ or whose record changed.
- The building blocks the plan reuses exist:
  - the `entra-id` connection provider
    (`src/app-layer/integrations/providers/entra-id/`), a customer-owned app
    registration (tenant id, client id, client secret) read through
    `safeFetch` against fixed Microsoft hosts;
  - the nightly Entra directory sync, which stores each account's Graph object
    id as `ConnectedIdentityAccount.externalUserId` (`provider = 'entra-id'`);
  - the external write ladder (DISABLED, DRY_RUN, PROPOSE_ONLY, AUTOMATIC) and
    its journal, used today for the service-principal disable;
  - the agent register (`RegisteredAgent`), its retirement cascade and its kill
    switches;
  - the per-workspace switches and acknowledgements on Admin → AI features
    (the external-AI business-data acknowledgement, #3872);
  - the harness scanner contract and ingest (the inventory step adds a source
    to scanent, not code here first).
- Inflect's own OpenTelemetry pipeline (`src/lib/observability/instrumentation.ts`)
  and the Flue telemetry span names (`invoke_agent`, `chat`, `execute_tool`)
  carry **no content** by rule. That rule stays. The Agent 365 export is a
  separate, opt-in path (decision 2).
- **A harness scan links the Entra identities Inflect created** (Step 4,
  first part; owner decision 2026-12-13). When a signed harness report names
  `entra:sp:<objectId>` and that object id is an ACTIVE `AgentEntraIdentity`
  of a live register row in the same workspace, the ingest links the
  discovered agent to that row, under the registration intake's own rule
  (#3712): a report naming another live row wins, a complete scan closes
  SHADOW_AGENT and an incomplete one holds it, and a RETIRED or deleted agent
  links nothing. When the intake's record and the identity name different
  rows, neither links. Either disagreement is audited against the identity's
  agent (`AGENT_ENTRA_IDENTITY_LINK_CONFLICT`). The decision is the pure
  `src/lib/agentic/entra-identity-harness-link.ts`, handed to the scanner
  package's planner as intake claims, so no rule is copied.

## What Agent 365 is, as documented

### Licensing, per capability

| Capability | What the customer needs |
| --- | --- |
| Agent identity and registry | Agent 365 enabled in the tenant. No extra licence. |
| Observability | At least one user with a Microsoft 365 E7 or Agent 365 licence. **Without it, spans are dropped silently and the service still answers HTTP 200.** |
| Work IQ tools | A Microsoft 365 Copilot licence (preview), delegated (on-behalf-of a user) only. |
| Notifications, agent user accounts | Frontier preview only. |

The silent drop is the fact that shapes the observability step: Inflect can
know a batch was **accepted**, never that it was **ingested**.

### Entra Agent ID

- An **agent identity** is a service principal
  (`@odata.type: #microsoft.graph.agentIdentity`, `servicePrincipalType:
  ServiceIdentity`), in Graph v1.0, with `accountEnabled`,
  `agentIdentityBlueprintId`, `createdByAppId` and a `sponsors` collection.
  Every identity, and every blueprint, needs at least one sponsor (a user or a
  group).
- A **blueprint** is an application. It holds the credential (certificate,
  secret or federated credential) and the permissions its identities may
  inherit, and its principal in the tenant holds `AgentIdentity.CreateAsManager`.
  It creates identities with `POST /beta/servicePrincipals/microsoft.graph.agentIdentity`,
  authenticated as the blueprint itself. A blueprint can be single-tenant or
  multitenant, and multitenant blueprints can be published through Microsoft's
  catalogs.
- An agent acts in one of three modes: **app-only** (the agent identity is the
  subject), **on-behalf-of** (the user is the subject, the agent identity the
  actor), and **agentic user** (Frontier preview). Some high-risk Graph
  permissions cannot be granted to agents at all.
- An agent identity's token is obtained in two hops: the blueprint's
  client-credentials grant with `fmi_path` set to the agent identity yields a
  token for `api://AzureADTokenExchange/.default`, which is then the
  `client_assertion` for the target resource.

### The CLI and the SDK

- The **Agent 365 CLI** (`a365`, a .NET 10 tool,
  `Microsoft.Agents.A365.DevTools.Cli`) is a setup tool for one tenant:
  `setup blueprint` / `setup permissions` / `setup all`, `publish`, `cleanup`,
  `develop` (MCP server discovery and a mock tooling server), `logs`,
  `query-entra`. It needs a Global Administrator (or an Agent ID Developer plus
  a GA's consent). Inflect never runs it on a customer's behalf; the customer
  may use it to create the blueprint the first step connects
  (`a365 setup blueprint --no-endpoint` makes the blueprint alone, which is
  what an externally hosted agent like Inflect's needs).
- The **Agent 365 SDK 3.0** (`@microsoft/agents-a365-runtime`, `-tooling`,
  `-notifications`, plus tooling extensions for Claude, OpenAI and LangChain)
  does not build, host or orchestrate agents. Observability moved to the
  **Microsoft OpenTelemetry Distro** (`@microsoft/opentelemetry`, Node
  `^22.23.4 || ^24.22.1 || >=26.12.1`).
- The distro is built to be the process's global tracer provider for one
  agent. Inflect is one process serving many tenants and many agents, each with
  its own identity and its own consent. So Inflect does **not** install the
  distro; it speaks the documented wire format from its own outbox (Step 3),
  and reads the distro's source only as the reference for that format.

### The observability wire format

- `POST https://agent365.svc.cloud.microsoft/observabilityService/tenants/{tenantId}/otlp/agents/{agentId}/traces`
  (app-only; the delegated route is `/observability/…`), OTLP JSON, headers
  `content-type: application/json`, `x-ms-tenant-id`, `Authorization: Bearer`.
  At most 250 KB per span; batches are split.
- The token is the agent identity's, for
  `api://9b975845-388f-4429-889e-eab1ef63949c/.default`. A registered agent
  instance needs no extra permission for app-only writes.
- `gen_ai.agent.id` must equal the URL's agent id and the token's app, or the
  service answers 403. A root `invoke_agent` span is required, or nothing
  appears anywhere.
- Mandatory attributes include `gen_ai.operation.name` (`invoke_agent`,
  `execute_tool`, `chat`, `output_messages`), `microsoft.tenant.id`,
  `gen_ai.agent.id` / `.name`, `microsoft.a365.agent.blueprint.id`, `user.id`
  (the human caller's Entra object id), `gen_ai.conversation.id`,
  `microsoft.channel.name`, `gen_ai.request.model` and `gen_ai.provider.name`
  on `chat`, and **`gen_ai.input.messages` / `gen_ai.output.messages`**.
  `microsoft.a365.agent.platform.id` may carry a non-Entra id (Inflect's
  `RegisteredAgent.id`).

### Work IQ tools and channels

- Discovery: `GET https://agent365.svc.cloud.microsoft/agents/v2/{agenticAppId}/mcpServers`;
  servers at `https://agent365.svc.cloud.microsoft/agents/servers/{name}/`.
  Each server has its own scope (`McpServers.Mail.All` and the like). A
  one-time tenant script and GA consent enable them. Delegated only.
- Teams and Outlook reach an agent through a messaging endpoint speaking the
  Bot Framework Activity protocol, registered with the CLI. Agent user
  accounts (an agent with a mailbox) are Frontier preview.

### Inventory

- `GET https://graph.microsoft.com/v1.0/copilot/admin/catalog/packages`
  (`CopilotPackages.Read.All`) lists every agent package in the tenant
  (publisher, type, blocked, deployed to, `agentIdentityId`). Block and
  unblock are preview. Agent identities themselves are listed through
  `servicePrincipals` filtered on the agent identity type.

## How it sits in Inflect

```
customer's Entra tenant                      Inflect workspace
───────────────────────                      ─────────────────
blueprint app  ◄── connection (tenant, ──── microsoft-agent-365 connection
  │               client id, secret)            │
  ├─ agent identity ◄── create / disable ─── RegisteredAgent ─ AgentEntraIdentity (1:1)
  │      │              (external write          │
  │      │               ladder, journal)        ├─ run admission: identity disabled
  │      │                                       │  in Entra ⇒ run refused
  │      └── sponsors ◄── owner's Entra object id (entra-id sync, exact email)
  │
  ├─ observability ◄── outbox after settle ─── WorkflowRun / steps / decision log
  │                    (opt-in, scanned)
  └─ registry, Defender, Purview (Microsoft's side)
scanent ── Graph packages + agent identities ──► harness report ─► discovered agents
```

Four rules hold every step:

- **Authority only narrows.** An Entra identity that is disabled, deleted or
  unreadable refuses the agent's runs; an enabled one adds no grant, scope or
  rung. Inflect's register, funnel and kill switches decide what an agent may
  do.
- **Fixed hosts.** `login.microsoftonline.com`, `graph.microsoft.com` and
  `agent365.svc.cloud.microsoft`, each a `vendorOrigin` constant reached
  through `safeFetch`. No tenant value names a host.
- **Writes into the customer's tenant are direct, audited and asked for.**
  Owner decision of 2026-12-12: the connection is the consent, so creating and
  deleting an agent identity do not use the external write ladder. Each is a
  person's explicit act on one agent, and each writes an audit row.
- **Unknown is never zero.** An export answered 200 is "accepted"; a missing
  licence, a dropped span or an unread identity is reported as unknown, never
  as success.

## Decisions for the owner

Answered on 2026-12-12:

1. **Identity model: both, customer-owned first.** Each workspace first
   connects its own blueprint (an app registration in its own tenant, created
   with the CLI or the portal), the same shape as the Entra connection. An
   Inflect-published multitenant blueprint follows later, once Inflect is a
   verified publisher with a Microsoft Partner Network account.
2. **Telemetry content: opt-in per workspace.** Off by default. An OWNER turns
   on "send agent activity to Agent 365" and acknowledges in the same act that
   prompts and responses go to their Microsoft tenant. Every span's content
   passes the egress secret scan first; a span that fails it is sent without
   its content and says so.
3. **Scope: all four.** Identity and registry, observability, inventory
   read-in, and Work IQ tools plus Teams.
4. **Inventory: a scanent source.** The scanner gains an Agent 365 / Entra
   agent-identity source and its findings arrive through the existing signed
   harness report and ingest. That needs a scanent release first.

Answered on 2026-12-12 for Step 2 (#6337):

5. **Registration is explicit per agent.** A person holding the register key
   registers one agent; nothing is created that nobody asked for.
6. **The owner is the sponsor, or nothing is created.** Matched in the Entra
   directory sync by exact email, exactly one account, same tenant.
7. **An identity Entra reports disabled refuses runs**, and changes nothing in
   Inflect; re-enabling it in Entra restores the agent.
8. **No write ladder** for identity writes: direct, audited.
9. **Retiring an agent disables its identity** in Entra, right after the
   retirement commits; it is not deleted, so the record stays in the
   customer's directory.

Still open, and asked when the step that needs it starts:

- how the sub-processor register describes the export (Microsoft acts for the
  customer, in a destination the customer chose) (Step 3).

## Roadmap (future direction)

One pull request per step, each with its tests and an implementation note.

- **Step 1 — the `microsoft-agent-365` connection.** A connection provider for
  the customer's own blueprint: Entra tenant id, blueprint client id, client
  secret. Its Test acquires a blueprint token and reads its tenant,
  application and permission claims, and writes nothing. Fixed hosts. Built.
- **Step 2 — agent identities.** Built: the table, register and remove, the
  run gate, the agent page's card, and retirement disabling the identity.
- **Step 3 — the observability export.** Built: the OWNER opt-in and
  acknowledgement, the outbox written when a run settles (3a), and a job that
  builds the `invoke_agent`
  root, one `chat` span per model call and one `execute_tool` span per tool
  call from the run's ledger and decision log, scans content, gets the agent
  identity's token and posts to the fixed endpoint. Outcomes are counted as
  accepted, refused or failed, never as ingested.
- **Step 4 — inventory through scanent.** The link of Inflect's own Entra
  identities is built (4a). Still to come: a scanent source reading the
  catalogue packages and the agent identities (the scanent session's, by
  owner decision of 2026-12-13), a scanent release, then the contract version
  bump and the source-kind classification here, so a Microsoft-side agent
  Inflect does not know about arrives as a discovered agent.
- **Step 5 — Work IQ tools.** The spike is done (#6340). 5a is built: the
  member's own sign-in through the customer's app and the per-run token. 5b1
  is built: the agent on-behalf-of exchange. 5b2 is built: the unified Work IQ
  MCP server as an external connection, its tools read and pinned with the
  reviewer's own sign-in. 5b3 is built: reads in a run behind the funnel, on
  the on-behalf-of token, and the claim at run admission. 5b4a is built:
  writes in a run (owner decisions of 2026-12-13): at AUTOMATIC a write is
  sent inside the run as the member, under an approved parameter set; the
  background external-write dispatch never sends one. 5b4b is built: at
  PROPOSE_ONLY it is sent when a person approves it, under the approver's own
  fresh Microsoft sign-in (Work IQ's scope asked directly, the token used
  once and never stored) and in their name. The
  person pinning the tool list signs in with Microsoft for that one
  `tools/list` read, and the token is never stored (5b2).
- **Step 6 — Teams and Outlook.** A messaging endpoint speaking the Activity
  protocol, as a new run trigger that maps the sender to a member and starts
  the agent's run with that member's authority. Owner decisions of 2026-12-13:
  members only, anyone else gets one fixed reply and nothing runs; one
  `MESSAGE` trigger for Teams and Outlook; such a run may claim the sender's
  staged Work IQ sign-in; the reply is the final answer (egress-scanned), any
  proposals note and a link to the run. 6a is built: every reader knows
  `MESSAGE` and the CHECK admits it. 6b is built: the endpoint
  `POST /api/agent365/:tenantSlug/messages` verifies the Bot Framework token
  for the addressed identity (audience either of its two ids, owner decision
  of 2026-12-13), matches the sender to a member both ways, and starts the run
  on the profile's `:message` key with the message as its one input (up to
  4,000 characters, the one input allowed past the usual 512; a longer message
  is refused, owner decision of 2026-12-13); a version
  can now be saved with `MESSAGE`. Microsoft does not document the reply's
  scope or the production `serviceUrl` hosts, so 6c (the reply) is built
  switched off by a source constant, sending only to a listed Microsoft host,
  until a live message to a Frontier-preview tenant proves it (owner decisions
  of 2026-12-13, #6341). 6c is built that way: database triggers queue one
  `Agent365MessageReply` per message (a refusal's fixed sentence at once, the
  run's answer when the run settles), and the every-minute
  `agent-365-message-reply` job settles each one `HELD` while
  `AGENT365_REPLIES_ACTIVE` is false. Switched on, it composes the reply from
  stored rows in the workspace's language (the answer through the egress scan,
  the proposals still waiting, the run's link), takes the documented two-hop
  token for `https://api.botframework.com/.default`, and posts to the stored
  service URL only when its host is `smba.trafficmanager.net`.
- **Step 7 — the Inflect-published blueprint.** A multitenant blueprint owned
  by Inflect, its credential federated from Inflect's own workload identity
  rather than a stored secret, offered beside the customer-owned connection.
- **Step 8 — documentation.** A help guide for setting it up, the
  sub-processor register entry, and the retention statement.
