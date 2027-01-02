# Sub-processors

The third-party services that process data on Inflect's behalf. This is
the **customer-facing source of truth** for "who can touch my data," and
the canonical list the [Data Processing Agreement](./data-processing-agreement-template.md)
Annex C points at. Adding or changing a sub-processor follows the
[sub-processor change policy](./sub-processor-change-policy.md).

Each entry carries a **codebase cross-reference** (file + line) so an
auditor can verify the inventory is accurate, not merely asserted.

> **Self-hosted ≠ sub-processor.** Some external-looking components are
> self-hosted by default and are NOT sub-processors unless an operator
> routes them off-box: the **OTel stack** (collector/Prometheus/Tempo/
> Grafana — see [`docs/observability/01-deployment-topology.md`](./observability/01-deployment-topology.md))
> and **ClamAV** antivirus (`CLAMAV_HOST`, an in-VPC daemon the project
> module's file check asks — `src/lib/pm/files/scanner.ts`). If an operator points telemetry at a
> managed Grafana Cloud / AWS Managed Prometheus, that managed service
> becomes a sub-processor and must be added here. Of an agent's work the
> traces hold ids, tool and model names, token counts and the class of an error,
> and no prompt, answer or tool argument
> ([the list](./observability.md#the-spans-of-an-agents-work)); the message of an
> error that fails a job or a request is on that job's or request's span.

## Inventory

| Name | Data shared | Purpose | Region | Retention | Operator-optional? |
|------|-------------|---------|--------|-----------|--------------------|
| Google Cloud (Compute Engine + Persistent Disk + Cloud Storage) | Everything the deployment holds: encrypted business data, user PII, the hash-chained `AuditLog`, uploaded files, and the runtime secrets in `/opt/inflect/.env.prod` — all on one persistent disk, except files moved to the files bucket; the database also in a nightly dump in a private bucket, and, while [continuous backup](disaster-recovery.md#continuous-backup) is on (since 2026-12-28), its changes and the uploaded files in the same bucket | Hosting, database, object storage, queue and backup | `europe-west1` (Belgium); backups and the files bucket in the `eu` multi-region | Customer-controlled; backups 30 days; a deleted file in the bucket 30 days | No (load-bearing) |
| Google OAuth | User email, profile photo, name | Auth provider | Global | Standard | Yes (operator may disable) |
| Microsoft Entra ID | User email, profile photo, name | Auth provider | Global | Standard | Yes |
| Resend (inbound email of the PM module) | **NOT IN USE: off in production until the operator sets `PM_INTAKE_EMAIL=1` (intake) or `PM_EMAIL_COMMENTS=1` (comments by email).** Each email somebody sends to a project's intake address, or a member's emailed reply to a comment: sender and recipient addresses, sender name, subject, text and attachments | Receiving the emails that become PM intake requests, and a member's replies that become comments | US | 30 days at Resend (from Islestone's review; confirm before turning it on) | Yes (default off) |
| Stripe | Tenant billing contact email; plan; payment method (held by Stripe — we do not store it) | Billing | US | Per Stripe agreement | Yes (self-hosted mode disables) |
| SMTP relay (operator-chosen) | Recipient email; message body (verification tokens, notification text — may include names + tenant slug) | Email delivery | Per operator | Per operator | No (delivery surface) |
| OpenRouter | Risk-assessment prompt text (risk titles/descriptions — business content) | AI risk suggestions | US/global | Per OpenRouter | Yes (default `stub`; off unless enabled) |
| Anthropic (Claude API) | Posture summary: aggregate metrics only (counts + percentages — no PII, no entity text). Risk suggestions: risk-assessment prompt text (risk titles/descriptions, asset names — business content). Agent runs (Flue, tenants with `aiResidency=EXTERNAL`): the run's prompt — workflow description, declared run input and read-tool output; for `discovered-agent-review` that includes a discovered agent's source owner reference (`DiscoveredAgent.ownerRef`, a person reference from the customer's directory). Agent profile runs (Tool Runner engine, tenants with `aiResidency=EXTERNAL`): tenant-authored agent instructions, and the output of the read tools the profile names; for a work item handed to an agent also what people wrote to it there, and from the project-management module's read tools work items, their comments and the members' names (see (d)). A version that uses agent memory also sends the memories that `recall_memory` returns: facts its agent kept from earlier runs, and facts a person gave it; one that remembers makes two further Messages API calls when the run completes, carrying the run's task, its tool results and its answer, then the new facts with the agent's stored memories they resemble. Memories are short facts and can name workspace members by work email address (see (d)). Retrieved knowledge passages (the `search_knowledge` read tool, tenants with `aiResidency=EXTERNAL`, only once its mount gate is open): decrypted passages of the tenant's approved policy text, controls, saved questionnaire answers, evidence files' text and vault notes with the cited record's title, which can name people these texts name, as a read-tool result in an agent run or an assistant turn. Assistant turns (tenants with `aiResidency=EXTERNAL`, the default): the person's question, up to six earlier exchanges of the conversation as their browser sends them, the page they are on (route, entity type, filters, selected record ids), the system prompt, and the output of the read tools the asker may call — which includes personal data: control owners' and task and finding assignees' names and work email addresses, audit-log actors' names, a discovered agent's source owner reference, and, from the project-management module, members' names, work items, their comments and the text of written pages. External NIS2 assessment evaluation (tenants with `aiResidency=EXTERNAL` and the business-data acknowledgement): the gap questions and the client evidence passages uploaded into an external NIS2 assessment that are nearest them, which can name people the client's documents name — see (h) A module's question (tenants with `aiResidency=EXTERNAL`; none is open yet): the facts of the person's own records that the question names; for a status report's text the project's name, its figures, and the keys, titles and dates of the work items in them, whose titles can name people — see (i) **Hosted Managed Agents runs — IN EFFECT since 2026-12-26 (see (g)), only for a workspace whose Owner opts in.** For such a tenant: each run's session event history, stored at Anthropic until Inflect deletes the session when the run ends — the tenant-authored agent instructions, the run's task and declared input, the model's messages and tool calls, and every tool result (read-tool output, which includes personal data as in (f), and the instructions of any skill the run mounts); and agent objects that cannot be deleted, only archived, holding Inflect's fixed preamble and tool schemas and no tenant text | AI posture summary; AI risk suggestions; agent runtime (Flue, Tool Runner); the in-product assistant; external NIS2 assessment evaluation; a module's question (none open yet); hosted Managed Agents runs for tenants with no Anthropic account of their own (opt-in, see (g)) | US/global; hosted Managed Agents: stored in the US | Per Anthropic; hosted Managed Agents: sessions deleted when the run ends, archived agents kept indefinitely, no Zero Data Retention | Yes, but NOT off by default: the posture summary and risk suggestions default `stub`, while the assistant calls Anthropic wherever `ANTHROPIC_API_KEY` is set, unless `AI_ASSISTANT_ENABLED` or `AI_RISK_ENABLED` is `false` or the workspace turns it off or sets `aiResidency=LOCAL_ONLY` — see (f); hosted Managed Agents: operator-optional, and per-tenant opt-in only — see (g) |
| HaveIBeenPwned | SHA-1 prefix of a chosen password (k-anonymity; no PII) | Password breach check | Global | Volatile (no log) | No (security primitive) |
| tldraw (`cdn.tldraw.com`) | What any web request carries, from the browser of a person who opens a process canvas or a canvas page of the PM module: their IP address, their browser's version and this deployment's address. No cookie, no account or workspace, nothing of the canvas | The drawing library's own licence check: it asks for one small image when it runs in production without a licence key. Not a service Inflect uses; the owner decides whether it stays | Global (a content network) | Per tldraw | No (the library asks by itself) |
| GitHub | Repo metadata (per-tenant integration only) | Repo sync | Global | Token lifetime | Yes (per-tenant opt-in) |
| Microsoft SharePoint | Document metadata (per-tenant integration only) | Document sync | Global | Token lifetime | Yes (per-tenant opt-in) |
| Anthropic — the customer's own workspace (`anthropic-workspace`) | **Anthropic acts as the customer's own processor, used at the customer's direction, listed as an opt-in per-tenant integration like GitHub and SharePoint** (owner decision 5, 2026-10-30). Today Inflect stores the customer's workspace API key (encrypted, as every connection secret) and workspace ID, and its only request is the connection test, which lists at most one agent in that workspace and sends the key and the `anthropic-workspace-id` header, never tenant data. Once the Managed Agents engine is switched on (Steps 5b to 5d of docs/claude-managed-agents-design.md), Inflect creates agents, one environment and sessions in that workspace, and a session holds the run's tenant-authored instructions, what people wrote to the agent on a work item handed to it, and read-tool output. For an agent profile version that remembers (agent memory, Step 7), Inflect also makes two Messages API calls in that workspace after the session ends, with the same key and the run's model: they carry the run's task, its read-tool output and its answer, and the agent's existing memories the facts resemble, and the Messages API stores nothing. Each session is deleted when its run ends unless the customer ticked "Keep sessions in my workspace" on the connection (owner decision 4), and a kept session is still deleted on tenant purge, connection removal and a DSAR erasure | Managed Agents runs for agent profiles that need a sandbox | US (Anthropic workspace storage) | In the customer's own workspace; sessions deleted at settle unless kept | Yes (per-tenant opt-in: the workspace's owner turns the Managed Agents engine on, unless the deployment's `AGENT_MANAGED_AGENTS` overrides every workspace) |
| Microsoft Entra — the customer's own Agent 365 blueprint (`microsoft-agent-365`) | **Microsoft acts for the customer, in the customer's own tenant, at the customer's direction; listed as an opt-in per-tenant integration like the Entra directory sync.** Inflect stores the customer's Entra tenant ID, the agent identity blueprint's client ID and a client secret (encrypted, as every connection secret). It sends a registered agent's name and Inflect id, and its owner's Entra object id as sponsor, to Microsoft Graph when a person registers the agent, and reads, disables and deletes that identity. A workspace owner may opt in, with an acknowledgement, to sending agent runs to Agent 365 observability: each finished run of an agent with an Agent 365 identity is then sent to the customer's own tenant with that identity's token, built from what Inflect stores (the run's input and summary, each model reply, each tool's arguments; prompts and tool results as placeholders), every text secret-scanned first. A Work IQ run uses the member's own Microsoft 365 as them, and a message from Teams or Outlook starts a run as its member: Inflect records the sender's Entra object id and the conversation, keeps the text only as the started run's input, and replies are switched off in code | Entra agent identities for registered agents (Agent 365) | Global (the customer's Entra tenant) | Tokens: their lifetime, a Work IQ sign-in one run (at most two hours); message records: see docs/data-retention.md | Yes (per-tenant opt-in) |
| TypeSafe AI (Jev) | **WITHDRAWN 2026-10-14 — no data reaches it.** Was active 2026-10-11 to 2026-10-14 and processed nothing in that window (`LegacyMatchVerdict` = 0 rows). Would have shared, per residue account: the legacy account's username and its tokens, neutralised display name, given and family names, email **local part only**, department, title, account type, and transliteration variants; plus up to five HR candidates' name parts (middle and preferred included) with variants, department and title. Excluded by construction: email domains, employee numbers, dates, employment status, managers, entitlements, privilege flags, unmapped columns | Identity adjudication for legacy access recertification | US (West Coast) | Zero retention, required in the signed DPA | **No — unreachable.** `TYPESAFE_SUBPROCESSOR_ACTIVE` is `false`, so no value of `legacyMatchAiMode` reaches it |
| Okta | Directory account metadata — email, status, MFA/admin flags (per-tenant integration only; read-only pull) | Identity posture sync | Global | Token lifetime | Yes (per-tenant opt-in) |
| Google Workspace (`google-workspace`) | Directory account metadata — email, status, 2SV/admin flags (per-tenant integration only; read-only pull) | Identity posture sync | Global | Token lifetime | Yes (per-tenant opt-in) |
| Microsoft Entra ID / Azure AD (`entra-id`) | Directory account metadata — email, status, MFA-registration/admin flags, domain federation (per-tenant integration only; read-only Graph pull; also covers on-prem AD synced via Azure AD Connect) | Identity posture sync | Global | Token lifetime | Yes (per-tenant opt-in) |
| Google Calendar & Outlook Calendar (`calendar`) | A person who connects completes an OAuth sign-in at Google or Microsoft, and Inflect STORES that person's OAuth token (access token, refresh token, expiry), encrypted under the workspace's own key: one connection for the whole product. Inflect makes a calendar named "Inflect" in that person's account (owner decision 856) and writes only there; for Google it asks for `calendar.app.created`, which reaches no other calendar. A nightly job WRITES into it one all-day event per compliance deadline they own or are assigned, over the next 90 days, and nobody else's (owner decision 2026-11-25): the event's title (the deadline kind in the workspace's default language and the item's own title, e.g. "Evidence review: <item title>"), its date, the item's short detail line and a link to the item in Inflect. Each event is private, shown as free (Google `transparency: transparent`, Outlook `showAs: free`), carries no attendees and no location, uses the calendar's default reminders, and holds a private marker naming it as Inflect's (a hashed id, no personal data). An event is updated when its deadline changes and removed when the deadline is finished or no longer applies, when the person may no longer see it, or when they disconnect; the calendar then goes too, if nothing else is in it. An event an earlier release wrote into the person's first calendar is removed from there. The grant is not revoked at Google, because sign-in uses the same app: the person removes it in their Google account. Consent is per person for Google, and for Microsoft a workspace admin authorises the organisation once, after which each person still signs in for their own token (owner decision, #1999, confirmed 2026-11-25). A person connects from "Sync to my calendar" on the calendar page, and an administrator authorises Microsoft for the organisation on Admin → Integrations ([`docs/calendar-push-design.md`](./calendar-push-design.md)) | Personal calendar push of the person's own compliance deadlines | Global | The token: until the person disconnects (destroyed once the pushed events are removed, or after 7 days of failed removals), or the provider refuses a refresh (destroyed then; the row is kept). The events: in the person's own calendar account, until Inflect removes them as above or the person deletes them | Yes (per-tenant admin consent for Microsoft, then per-user connect) |
| Google Calendar & Outlook Calendar, the PM module's sync (`pm-calendar`) | **NOT IN USE: off everywhere until the operator sets `PM_CALENDAR_SYNC=1`, a workspace turns it on and a member asks for it.** A feed on the connection above, with no token of its own. The title, due date and link of the member's own open assigned work items, and of the dated milestones of the projects those items are in | The same calendar "Inflect" in the member's own account; a day the member moves there is read back | Per the person's Google or Microsoft account | Removed when the member takes their items out or disconnects, leaves the workspace, or the workspace turns it off | Yes (default off) |
| Slack, connected to the PM module (`pm-chat`) | **NOT IN USE: off everywhere until the operator registers a Slack app and sets `PM_SLACK=1`, and an administrator of a workspace connects Slack.** Sent: the app's own credentials and the sign-in codes Slack issued. Received and kept: the Slack workspace's id and name and the bot token (the name and the token encrypted), and, for a member who links their own account by signing in with Slack, their Slack user id alone. Read when a member uses it: the text of the message a member turns into a work item, which becomes the item's description, and the display names of the people it mentions. Sent: to that member alone, the names of the projects and types the form offers and the new item's key and title; to the channel, when a linked member posts a link to a work item, its key, title, state, assignee's name, due date and project key, and, to a channel an administrator added, the words of an automation rule with the same fields of the item it is about; neither ever into a channel shared with another organization. The name of an added channel is kept, encrypted. No description or comment is sent | Creating work items from messages, previewing links to them and posting automation rules' notices to channels | US (Salesforce) | The connection until an administrator disconnects or the app is removed in Slack; a linked account until the member or an administrator unlinks it, their sessions are all revoked, or they leave the workspace | Yes (default off) |
| Atlassian Jira Cloud, read for an import of the PM module (`pm-import`) | **Off by default**, behind two operator switches (`PM_IMPORTS=1` and `PM_IMPORT_JIRA=1`), and used only once a workspace administrator connects a site. It reads the customer's own Jira Cloud site at the customer's direction and writes nothing there. Sent: the Atlassian account's email and API token the workspace gives, and the requests themselves (a project's catalogue, the issue search with its filter, comments, change histories, attachment downloads). Received: that project's issues with their text, people's names and, where Jira shows them, their addresses | Importing a Jira project into the PM module | The customer's own Jira Cloud site | Nothing is stored at Atlassian by Inflect | Yes (default off) |
| Linear, read for an import of the PM module (`pm-import`) | **Off by default**, behind two operator switches (`PM_IMPORTS=1` and `PM_IMPORT_LINEAR=1`), and used only once a workspace administrator connects a Linear workspace. It reads the customer's own Linear workspace at the customer's direction and writes nothing there. Sent: the personal API key the workspace gives, and the requests themselves (the workspace's name, its teams, one team's statuses, its issues page by page, the size and the bytes of the files their text names). Received: that team's issues with their text, comments and histories, and people's names and addresses | Importing a Linear team into the PM module | Linear's United States or European region, whichever the customer's workspace is in | Nothing is stored at Linear by Inflect | Yes (default off) |
| On-prem Active Directory (`active-directory`) | Directory account metadata — sAMAccountName/UPN, email, enabled/disabled status, group membership, last-logon (per-tenant integration only; read-only LDAPS bind to the customer's own domain controller — no data leaves the customer network except the metadata pulled into Inflect) | Identity posture sync | Customer-hosted DC | Sync retention | Yes (per-tenant opt-in) |
| European Commission VIES (`ec.europa.eu`, ERP's VAT number check) | **On since 2027-01-01 (owner decision); `ERP_VIES_LOOKUP_ACTIVE` in `src/lib/erp/checks/lookup-brake.ts` stops it everywhere.** Not a sub-processor: a public EU service that answers for the member states, without an account. A person's click sends two VAT numbers and nothing else: a customer's or supplier's, and the company's own. A VAT number can be one person's. No name, address, amount, document, workspace or person is sent | Show that a customer's or supplier's VAT number was checked | EU | The Commission keeps the consultation under its own rules; Inflect keeps the answer with the books | Yes (asked only when a person asks; a check can be typed by hand) |
| European Central Bank (`www.ecb.europa.eu`, ERP's reference rates) | **On since 2027-01-01 (owner decision); `ERP_ECB_RATES_ACTIVE` in the same file stops it everywhere.** Not a sub-processor: no data is sent. Inflect downloads the bank's public file of the last ninety days, the same request whoever asks | Propose the euro rate of a bill in another currency | EU | None | Yes (read only when a person asks; a rate can be typed by hand) |
| Legacy application via MCP (`legacy-mcp`) | **Not a sub-processor — the far end is the customer's own system.** Inflect PULLS a read-only view of a legacy application's access table from an MCP server the CUSTOMER runs, over HTTPS to an endpoint they configure: account identifier, display name, email local part, department, title, status and the columns their manifest declares. Nothing is sent except the request itself, and no third party is involved — the operator is the data controller on both ends. Listed here because the inventory is the register of every external connection, and a reader checking whether a new integration shares data with somebody needs to find the answer rather than an absence | Legacy access recertification | Customer-hosted MCP server | Snapshot retention (see docs/data-retention.md) | Yes (per-tenant opt-in) |
| A2A peer agent (`a2a-peer`) | **Not a sub-processor — a peer is the customer's own vendor (owner decision, 2026-10-19).** The tenant registers the peer, pins its agent card, issues its inbound credential and decides which of its agents may send it a task, so the processing relationship is between the customer and its counterparty, as it is for an MCP server the customer connects. Inflect carries the traffic on the tenant's instruction: an outbound task carries the text an Inflect agent wrote under the tenant's external write ladder, and an inbound task becomes a labelled, scanned run input. Each message is signed with the tenant's own key and kept as a receipt. Listed here for the reason the `legacy-mcp` row is | A2A messaging (agentic IAM step 4b) | The peer's own endpoint, which the customer chose | Receipts are a regulatory artefact (see docs/data-retention.md) | Yes (per-tenant opt-in) |
| Document parser (`docling`) | **Not a sub-processor — it runs inside the deployment.** docling-serve on CPU (D-L4-4, kept by D-L4-12), a container in the production Compose file that only exists from 00:15 to 01:45 UTC: host timers start it and remove it each night. When the operator sets `DOC_PARSER_BASE_URL` (unset as shipped, so the paragraph stub parses and nothing calls it), the worker sends it a document's bytes and media type over the internal `parser` network and receives the extracted sections, tables and text; the tenant's file name is never sent. Nothing leaves the stack: the network has no route out, and the models are in the image. It keeps nothing: a read-only root, its scratch store on tmpfs, no volume, single-use results dropped 10 s after they are fetched, and the container removed at the end of every window (the Parse fidelity workflow's holds-nothing step, ragflow.md 1.6). No third party is involved. Listed here for the reason the `legacy-mcp` row is: a host outside the deployment named in `DOC_PARSER_BASE_URL` would be a sub-processor, and the client refuses it (`EGRESS_REFUSED`) | Document parsing for the knowledge index (ragflow.md Phase 2 wires it in; nothing calls it yet) | Inside the deployment (`europe-west1`, the production VM) | None: nothing outlives a parse, and nothing outlives the window | Yes (operator: `DOC_PARSER_BASE_URL`) |
| Agent harness scanner and ingest | **Not a sub-processor — the ingest runs in the existing `app` service, and the scanner is to run on the customer's own infrastructure and read the customer's own systems.** Both belong to step `1a` (#3665) of the agentic IAM design: the ingest is on `main` (#3688), and the scanner is #3686. The customer's scanner is to PUSH a signed report of the agent-shaped principals in its estate to its own tenant's ingest route, `/api/t/:slug/admin/agents/harness-scans`: identifiers, flags, counts, evidence pointers, credential references and owner references, never content and never a credential value. The ingest calls no external service and no model. No third party is involved. Listed here for the reason the `legacy-mcp` row is; the assessment is [`docs/agentic-harness-scanner-dpia.md`](./agentic-harness-scanner-dpia.md) | Agent inventory and harness scoring | Customer-hosted scanner; what the ingest keeps is stored with the tenant | Business record, purged with the tenant (see docs/data-retention.md) | Yes (per-tenant opt-in) |
| BambooHR (`hris`) | Employee roster metadata — name, work email, employment status, department (per-tenant integration only; read-only pull) | HRIS sync | Global | Token lifetime | Yes (per-tenant opt-in) |
| Workday (`workday`) | Employee roster metadata — name, work email, employment status, department, manager (per-tenant integration only; read-only OAuth2 pull from the customer's own Workday tenant) | HRIS sync | Customer-selected Workday data centre | Token lifetime | Yes (per-tenant opt-in) |
| OrangeHRM (`orangehrm`) | Employee roster metadata — name, work email, employment status, department, manager, hire and termination dates (per-tenant integration only; read-only OAuth2 pull from the customer's own OrangeHRM instance). The connector's host allowlist admits only OrangeHRM-operated hosts (`*.orangehrm.com`, `*.orangehrmlive.com`), so a self-hosted instance on a customer domain cannot be connected without a reviewed allowlist change | HRIS sync | OrangeHRM-operated | Token lifetime | Yes (per-tenant opt-in) |
| ServiceNow (`servicenow`) | Change-management records — change number, short description, approval state, assignment group, requester (per-tenant integration only; read-only pull from the customer's own ServiceNow instance) | Change-management evidence | Customer-selected ServiceNow data centre | Session lifetime | Yes (per-tenant opt-in) |

> **Customer-configured SSO IdPs.** A tenant may configure its own SAML
> or OIDC identity provider (`src/app/api/auth/sso/saml/*`,
> `src/app/api/auth/sso/oidc/*`). That IdP is the **customer's own**
> provider, chosen and controlled by the customer — it is not an Inflect
> sub-processor. Inflect receives the assertion/claims the customer's IdP
> sends (email, name, group memberships).

---

## Per-sub-processor detail

### Google Cloud — hosting, database, storage, backup

The production deployment is a **single Compute Engine VM** running Docker
Compose. Postgres, Redis, the app, the worker and ClamAV are containers on that
VM; there is no managed database and no managed secret store. Uploaded files are
on the VM's disk, and may be moved to a Cloud Storage bucket in the `eu`
multi-region, beside the bucket that holds the database backups. That is why one entry replaces what earlier revisions of this
document listed as five separate AWS services.

- **PII shared:** all of it. User email, name, membership and role; business
  records; the hash-chained `AuditLog`; uploaded evidence files
  (on a Docker volume while `STORAGE_PROVIDER=local`, as today, or in the files
  bucket); session rows carrying
  `ipAddress` and `userAgent`; and the master KEK itself, which lives in
  `/opt/inflect/.env.prod` on the same disk. Business-content fields are
  envelope-encrypted with a per-tenant DEK (Epic B) and every tenant table is
  under RLS, but the disk holds the ciphertext and the wrapping key together.
- **Legal basis:** performance of contract (GDPR Art. 6(1)(b)) — hosting the
  service is the service.
- **Processing instructions:** run the workload and store its data; no
  independent use. Google Cloud does not read application data.
- **Transfer:** the VM is in `europe-west1` (Belgium), and backups and the files
  bucket are in the `eu` multi-region, so primary data and backups stay in the EEA.
- **Retention:** governed by the application's own retention rules
  ([`docs/data-retention.md`](./data-retention.md)). Database dumps are kept 30
  days by the bucket's lifecycle rule. A file deleted from the files bucket can be
  brought back by an operator for 30 days (soft delete), and is gone after that.
- **Vendor pages:** https://cloud.google.com/security/gdpr · https://cloud.google.com/terms/data-processing-addendum
- **Codebase:** `deploy/docker-compose.prod.yml`; env `DATABASE_URL`,
  `DIRECT_DATABASE_URL` (`src/env.ts`), `REDIS_URL`, `FILE_STORAGE_ROOT` and
  `STORAGE_PROVIDER`; for the files bucket `S3_BUCKET`, `S3_REGION`,
  `S3_ENDPOINT` (`https://storage.googleapis.com`), `S3_ACCESS_KEY_ID` and
  `S3_SECRET_ACCESS_KEY`. Recovery posture in
  [`docs/disaster-recovery.md`](./disaster-recovery.md).

> **An earlier revision of this list named AWS S3, RDS, ElastiCache, KMS and
> Secrets Manager as non-optional sub-processors.** None of them has ever been
> provisioned: the Terraform describing them was never applied. Naming the wrong
> processor is a disclosure defect rather than doc rot — it is the field a
> customer's DPIA and transfer assessment key on — so it is corrected here
> rather than annotated. See
> [#2226](https://github.com/RodnaPamet/inflect-compliance/issues/2226).
>
> The application speaks to any S3-compatible object storage
> (`src/lib/storage/s3-provider.ts`, selected by `STORAGE_PROVIDER=s3`). This
> deployment's bucket is Google Cloud Storage, the processor above. An operator
> who points it at another provider adds that provider as a sub-processor and
> must record it here.

### Optional external services this deployment does not use

Named so the inventory stays a complete triage of `src/env.ts` rather than a
list of only what happens to be switched on. Each is unset in production today;
enabling any of them adds a sub-processor and requires an entry above.

| Env | Service it would introduce | Status here |
|---|---|---|
| `DATABASE_READ_URL` | A read replica of the primary database — a second managed database instance if pointed off-box | Unset. `prismaRead === prisma`; single-DB mode. |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Any S3-compatible object-storage provider other than Google Cloud (AWS S3, Cloudflare R2, …) for uploaded files | None. These name Google Cloud Storage here, which is the hosting entry above and no new processor; the key is unset until an operator places it. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Upstash — managed Redis over REST, used as the rate-limit backend when set | Unset. Rate limiting falls back to the in-process/in-VM Redis. |

### Google OAuth — authentication
- **PII shared:** user email, profile photo URL, display name (returned by Google on sign-in).
- **Legal basis:** consent (Art. 6(1)(a)) at sign-in + performance of contract.
- **Processing instructions:** authenticate the user; return profile claims.
- **Transfer:** Google is global; covered by Google's SCCs for EU→US.
- **Vendor pages:** https://policies.google.com/privacy · https://cloud.google.com/terms/data-processing-addendum
- **Codebase:** `src/auth.ts:251` (`Google({...})`); env `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (`src/env.ts:113`).

### Microsoft Entra ID — authentication
- **PII shared:** user email, profile photo, display name.
- **Legal basis:** consent + performance of contract.
- **Processing instructions:** authenticate; return profile claims.
- **Transfer:** Microsoft global; covered by the Microsoft DPA SCCs.
- **Vendor pages:** https://www.microsoft.com/licensing/docs/view/Microsoft-Products-and-Services-Data-Protection-Addendum-DPA
- **Codebase:** `src/auth.ts:262` (`AzureAD({...})`); env `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID` (`src/env.ts:115`).

### Stripe — billing (SaaS mode only)
- **PII shared:** tenant billing-contact email; plan; for an organization that pays for modules by card, its name and the number of seats, and nobody's email; payment method, billing address and VAT number are entered into Stripe directly — **Inflect never stores card data**.
- **Legal basis:** performance of contract (Art. 6(1)(b)).
- **Processing instructions:** process subscription billing.
- **Transfer:** Stripe US; SCCs per the Stripe DPA.
- **Vendor pages:** https://stripe.com/privacy · https://stripe.com/legal/dpa
- **Codebase:** `src/lib/stripe.ts:18` (`new Stripe(key)`); env `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID_PRO`, `STRIPE_PRICE_ID_ENTERPRISE`, `STRIPE_PRICE_ID_MODULE_CRM`, `STRIPE_PRICE_ID_MODULE_ERP`, `STRIPE_PRICE_ID_MODULE_BUSINESS`, `STRIPE_PRICE_ID_MODULE_PM` and `STRIPE_PORTAL_CONFIGURATION_ID_MODULES` (`src/env.ts`). Self-hosted mode (no `STRIPE_SECRET_KEY`) disables Stripe entirely — see [`docs/billing.md`](./billing.md).

### SMTP relay — email delivery
- **PII shared:** recipient email address; message body (may include the recipient's name, the tenant slug, verification/reset tokens, and notification text). A completed checklist record's email in the PM module (A33e) also carries the record's PDF: the names of whoever recorded and signed it, their remarks and the pictures of its evidence.
- **Legal basis:** performance of contract + legitimate interest (transactional email).
- **Processing instructions:** deliver the message; no independent use.
- **Transfer:** depends on the operator-chosen provider (SES / SendGrid / Postmark / …). The operator MUST register their chosen provider here (see [`docs/deployment.md`](./deployment.md)).
- **Vendor pages:** provider-specific (the operator records the chosen provider's DPA link).
- **Codebase:** `src/lib/mailer.ts:56` (`nodemailer.createTransport`); env `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (declared in `src/env.ts`; the sender is resolved by `src/lib/email/sender-identity.ts`).
- **The support mailbox** (`SUPPORT_EMAIL`): the application only shows its address, and sends nothing to it. Whoever hosts that mailbox receives what customers write there, with their name and address, so the operator registers that host here too, once the address is shown.
- **The status page** (`STATUS_PAGE_URL`): the application only links to it, and sends nothing to it. Whoever hosts it (Better Stack by owner decision 870, not set up yet) sees the internet address of everybody who opens the page, and asks the app's `/api/readyz` for its state, which names no person. The operator registers that host here too, once the page is linked.

### Resend — inbound email of the PM module (optional, off)
- **PII shared:** every email sent to a project's intake address: the sender's name and address, the subject, the text and any attachments. The application stores the text, name and address encrypted and keeps no attachment; it sends Resend nothing but the id of an email to fetch. With comments by email open (A38a), also every member's reply to an email about a comment: the same fields, the quoted comment included where their mail program quotes it. Of a reply the application stores the text above the quote, encrypted, as that member's comment, and no address, subject or attachment.
- **Legal basis:** performance of contract (the workspace turns on its project's address).
- **Processing instructions:** receive mail for the intake domain, notify the webhook, hold the message until it is fetched.
- **Transfer:** US. A signed DPA is required before the switch is turned on.
- **Vendor pages:** https://resend.com/legal/privacy-policy · https://resend.com/legal/dpa
- **Operator-optional:** closed in production unless `PM_INTAKE_EMAIL=1` or `PM_EMAIL_COMMENTS=1` (each opens only its own kind of email), either of which a production process refuses without `PM_RESEND_API_KEY` and `PM_RESEND_WEBHOOK_SECRET` (`src/lib/security/startup-pm-intake-email-check.ts`).
- **Codebase:** `src/lib/pm/intake/email/resend-api.ts`, `src/lib/pm/intake/email/resend-download.ts`, `src/app/api/pm-email/resend/route.ts`.

### Google Calendar and Outlook Calendar — the PM module's calendar sync (optional, off)
- **PII shared:** per connected member, one all-day private event per open work item assigned to them (title, due date, one link) and per dated milestone of those items' projects. No description, comment, attachment, other person or key outside the link. Nothing else of the calendar is read: Google's scope covers only calendars this app made, and the reads name the calendar "Inflect" alone.
- **Legal basis:** consent (the member connects their own account, once for the whole product, and may take their items out or disconnect at any time).
- **Processing instructions:** store the events in the member's own calendar.
- **Transfer:** to the account the member already holds with Google or Microsoft, under that account's terms.
- **Operator-optional:** closed in every environment unless `PM_CALENDAR_SYNC=1`, which a production process refuses without a complete Google or Microsoft sign-in app (`src/lib/security/startup-pm-calendar-sync-check.ts`).
- **Codebase:** `src/app-layer/integrations/providers/pm-calendar/`, over `src/app-layer/integrations/providers/calendar/`; `src/app-layer/usecases/pm/calendar-sync-run.ts`.

### Slack — connected to the PM module (optional, off)
- **PII shared:** in a preview and in an automation rule's post, the assignee's name beside the work item's title, and whatever a title says of people. Slack tells Inflect the id of a member's Slack user when that member signs in with Slack to link it; the name in the sign-in token is not kept.
- **Legal basis:** performance of contract (the workspace connects its own Slack); consent for a linked account (the member signs in, and may unlink at any time).
- **Processing instructions:** authenticate the installation and the member; deliver the app's own events and what a member does with the app; show the create form to that member, a link's preview in the channel it was posted in, and an automation rule's notice in the channels it names.
- **Transfer:** US, unless the customer's Slack plan keeps its data elsewhere. A signed DPA is required before the switch is turned on.
- **Vendor pages:** https://slack.com/trust/privacy/privacy-policy · https://slack.com/terms-of-service/data-processing
- **Operator-optional:** closed in every environment unless `PM_SLACK=1`, which a production process refuses without `PM_SLACK_APP_ID`, `PM_SLACK_CLIENT_ID`, `PM_SLACK_CLIENT_SECRET` and `PM_SLACK_SIGNING_SECRET` (`src/lib/security/startup-pm-slack-check.ts`).
- **Codebase:** `src/app-layer/integrations/providers/pm-chat/`, `src/app-layer/usecases/pm/chat-connection.ts`, `src/app-layer/usecases/pm/chat-identity.ts`, `src/app-layer/usecases/pm/chat-create.ts`, `src/app-layer/usecases/pm/chat-preview.ts`, `src/app/api/pm-chat/slack/`.

### Atlassian Jira Cloud — an import of the PM module (optional)
- **PII shared:** the email address and API token of the Atlassian account a workspace gives, sent to Atlassian as the sign-in of each request. Nothing of Inflect's own data is sent. What comes back is the customer's own: issues, comments and histories, which name people.
- **Legal basis:** performance of contract (a workspace administrator connects the site and starts each import).
- **Processing instructions:** answer reads. The reader has no write.
- **Transfer:** to and from the customer's own Jira Cloud site, under the customer's agreement with Atlassian.
- **Hosts:** `<name>.atlassian.net`, `api.atlassian.com` (a scoped token, under `/ex/jira/<cloudId>/` only) and `api.media.atlassian.com` (one redirect of an attachment's download, sent no credential). `tests/guards/pm-import-egress.test.ts` holds that nothing else is reached.
- **Operator-optional:** closed in every environment unless `PM_IMPORTS=1` and `PM_IMPORT_JIRA=1`; a production process refuses the second without the module's files (`PM_FILES=1`), whose store and malware check every attachment goes through.
- **Retention here:** the token is kept encrypted under the workspace's key until the site is removed, the person who gave it leaves, or 30 days pass without use, and is then destroyed. Removing it here revokes nothing at Atlassian.
- **Codebase:** `src/app-layer/integrations/providers/pm-import/`; `src/app-layer/usecases/pm/import-source.ts`, `import-jira-run.ts`.

### Linear — an import of the PM module (optional)
- **PII shared:** the personal API key a workspace gives, sent to Linear as the sign-in of each request. Nothing of Inflect's own data is sent. What comes back is the customer's own: issues, comments and histories, which name people and carry their addresses.
- **Legal basis:** performance of contract (a workspace administrator connects the workspace and starts each import).
- **Processing instructions:** answer reads. The reader has no mutation.
- **Transfer:** to and from the customer's own Linear workspace, under the customer's agreement with Linear.
- **Hosts:** `api.linear.app` (its `/graphql` address only) and `uploads.linear.app` (the files Linear keeps; no redirect is followed). `tests/guards/pm-import-egress.test.ts` holds that nothing else is reached.
- **Operator-optional:** closed in every environment unless `PM_IMPORTS=1` and `PM_IMPORT_LINEAR=1`; a production process refuses the second without the module's files (`PM_FILES=1`), whose store and malware check every file goes through.
- **Retention here:** the key is kept encrypted under the workspace's key until the source is removed, the person who gave it leaves, or 30 days pass without use, and is then destroyed. Removing it here revokes nothing at Linear.
- **Codebase:** `src/app-layer/integrations/providers/pm-import/`; `src/app-layer/usecases/pm/import-source.ts`, `import-linear-source.ts`, `import-linear-run.ts`.

### OpenRouter — AI risk suggestions (optional)
- **PII shared:** the risk-assessment **prompt text** — risk titles/descriptions, which may contain business content. No user account PII is sent.
- **Legal basis:** legitimate interest (Art. 6(1)(f)); only active when the operator opts in.
- **Processing instructions:** generate a completion; per OpenRouter's terms.
- **Transfer:** OpenRouter US/global; per its terms.
- **Vendor pages:** https://openrouter.ai/privacy · https://openrouter.ai/terms
- **Operator-optional:** default `AI_RISK_PROVIDER=stub` (a local template provider — no external call). Set `AI_RISK_PROVIDER=openrouter` + `OPENROUTER_API_KEY` to enable.
- **Also used by** the inbound-questionnaire autofill (PR-9): env `AI_QUESTIONNAIRE_PROVIDER` (default `stub`; `openrouter` + `OPENROUTER_API_KEY` to enable) — routes questionnaire questions + grounding through OpenRouter (`src/app-layer/ai/questionnaire/openrouter-provider.ts`).
- **Not shared: retrieved knowledge passages.** The `search_knowledge` read tool's output reaches a model only through an agent run or an assistant turn, and neither has an OpenRouter route (the agent runtime's and the assistant's external provider is Anthropic, (c)–(f) below); the questionnaire autofill's grounding does not call it.
- **Not used by the assistant.** The in-product assistant has no OpenRouter route: its only model provider is `AnthropicAssistantProvider` (`src/app-layer/ai/assistant/turn-provider.ts`), and `AI_RISK_PROVIDER` / `AI_QUESTIONNAIRE_PROVIDER` play no part in it. See Anthropic (f).
- **Codebase:** `src/app-layer/ai/risk-assessment/openrouter-provider.ts:14` (`https://openrouter.ai/api/v1/chat/completions`); env `AI_RISK_PROVIDER`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` (`src/env.ts:213`).

### Anthropic (Claude API) — AI compliance-posture summary, AI risk suggestions, agent runs and the in-product assistant (optional)

Uses (a) to (f) and (h) share ONE credential (`ANTHROPIC_API_KEY`) but send a
**materially different payload**. The posture summary (a) and risk
suggestions (b) are each enabled by their own env var, so an operator can run
either alone. The agent runtimes (c, d) run only where an engine is switched on
and chosen. The assistant (f) needs no switch of its own: it is on wherever the
key is set, until it is turned off. The NIS2 assessment evaluation (h) runs only
when an administrator presses its button, and only for a workspace that has
acknowledged sending business data to an external model.

(g), hosted Managed Agents runs, is **in effect since 2026-12-26**, for a
workspace whose Owner opts in. It is set out after the common terms of (a) to
(f), with terms of its own, because it is the first use that stores data at
Anthropic beyond a Messages API call.

**(a) Compliance-posture summary** — `AI_POSTURE_PROVIDER=anthropic`
- **PII shared:** **none** — only AGGREGATE metrics (control-coverage %, per-framework coverage counts, open-risk counts by severity, overdue evidence/task/policy counts). No entity names, free text, IDs, or account PII leave the process.
- **Codebase:** `src/app-layer/ai/compliance-posture/anthropic-provider.ts` (`https://api.anthropic.com/v1/messages`).

**(b) Risk suggestions** — `AI_RISK_PROVIDER=anthropic`
- **PII shared:** none by design, but the payload is **business content**, not aggregates: risk-assessment prompt text (risk titles/descriptions, asset names, tenant industry/context). Same payload the OpenRouter risk provider sends — the sanitiser and egress guard in the risk-assessment path apply identically regardless of which provider serves the request.
- **Residency:** a tenant with `aiResidency=LOCAL_ONLY` NEVER reaches this provider — the factory short-circuits to the local gateway or the deterministic stub before any external provider is constructed (`tests/guards/ai-residency-enforcement.test.ts`).
- **Codebase:** `src/app-layer/ai/risk-assessment/anthropic-provider.ts` (`https://api.anthropic.com/v1/messages`).

**(c) Agent runs (Flue agent runtime)** — the external provider `inflect-external`, model `AGENT_FLUE_MODEL`
- **Data shared:** the run's prompt — the workflow's description and step labels, the run's declared input (labelled as data, `src/lib/agentic/flue/run-message.ts`) and the output of the read tools the agent is granted, labelled `THIRD_PARTY_INGESTED` where it came from outside the tenant. For `discovered-agent-review` that output includes the discovered agent's source owner reference (`DiscoveredAgent.ownerRef`), a person reference from the customer's own directory (#3710; `docs/agentic-harness-scanner-dpia.md`, condition 12).
- **Residency:** a tenant with `aiResidency=LOCAL_ONLY` never reaches this provider; its runs use the local model.
- **Owner decision (2026-10-18):** naming this data category on the existing Anthropic row is sufficient; the agent runtime ships without a separate notice window or a code gate for it.
- **Worker role (D-L3-1, 2026-11-11):** a run's subagents may run on a second model on the same provider, `AGENT_FLUE_WORKER_MODEL` (unset: the run's own model). Same key, same endpoint, same data category — a subagent sees a subset of what its run sees — so this row does not change.

**(d) Agent profile runs (Tool Runner engine)** — the Messages API, model `AGENT_TOOL_RUNNER_MODEL_BALANCED` / `AGENT_TOOL_RUNNER_MODEL_DEEP` by the profile's tier
- **Data shared:** **tenant-authored agent instructions**: the instructions a workspace writes on an agent's Behaviour tab, sent as the operator's own fenced block, under the hash its approval pinned. When the version carries a drawn flow (the canvas editor, `docs/ai-architecture/langflow.md` 5.2), its step labels and the tools they name travel in the same block, as the operator's text. With them, the run's fixed task sentence and the output of the read tools the profile names and the agent is granted, labelled as data. A Test run is read-only, so it offers no propose tool.
- **An item handed to an agent** (project-management module, 6.3c; `src/app-layer/usecases/pm/delegate-runs.ts`): the run's task is then no fixed sentence but a text of at most 4,000 characters (`composeRunText`, `src/lib/pm/delegate/run-text.ts`). It names the work item by its key and carries **what people wrote to the agent on that item**, and what the agent itself asked, answered and gave as the reason of its proposals in earlier runs of the same session. Whose messages they are is not said. The item's title and text are not in it: the agent reads them with its tools.
- **The project-management module's read tools** (`src/lib/modules/pm/agent-tools.ts`), for an agent that is granted them: work items with their title, description, dates, estimate, custom fields and relations, and their comments, among them what came in through an import, a public form or an email (a requester's name and address are not part of the item and are not sent); the names of projects, teams, statuses, labels, cycles, milestones, custom fields and their options, and firms; for a person who may read goals, the goals' titles; **the members' names, user ids and roles in the module** (`getAgentWorkSetup`, `src/app-layer/usecases/pm/agent-reads.ts`), and the user ids of an item's assignee and creator and of a comment's author; and, only as (e) below says, passages found by meaning. No page is read for an agent.
- **PII shared: possibly.** What people write to an agent, in an item or in a comment can name anybody, and the members' names are sent as they are.
- **Agent memory** (`docs/agent-memory-design.md`), only for a version whose approved behaviour asks for it and only while the workspace's owner has memory turned on (off by default):
  - **Recalled memories:** when the model calls `recall_memory`, the matching facts this agent holds (at most 10 a call and 50 a run), decrypted from `AgentMemory.memoryText`, travel as a read-tool result. They are the facts it kept from earlier runs and the starting facts a person gave it (owner decision D-MEM-12, 2026-12-24).
  - **Two further calls for a version that remembers**, made after the run's own calls when it completes, with the same client, key and model. The first carries the run's task, its tool results (cut to 2,000 characters each) and its final answer, at most 30,000 characters. The second, made only when a new fact resembles a memory the agent holds, carries the new facts and the text of those stored memories (at most five per fact). A Test run makes neither, and neither does a run that read a module's records or a member's own mail and files.
  - **PII shared: possibly.** A memory can name an active member of the workspace by work email address, and the run's tool results carry whatever the tools returned.
- **Residency:** a tenant with `aiResidency=LOCAL_ONLY` never reaches this provider: `clientForRun` refuses it (`TOOL_RUNNER_LOCAL_ONLY_UNSERVED`) before anything external is read. A work item handed to an agent in such a workspace starts no run at all, and the item says that the agent cannot run there (`src/app-layer/usecases/module-agent-runs.ts`).
- **Nothing stored at Anthropic beyond the Messages API call:** the client reaches `/v1/messages` only, and refuses to build while `ANTHROPIC_CUSTOM_HEADERS` is set (`src/lib/agentic/tool-runner/client.ts`).
- **Owner decision (2026-10-25, Agent SDK design decision 2):** naming this data category on the existing Anthropic row is sufficient, matching the 2026-10-18 decision for Flue. The engine ships without a separate notice window; it runs only where it is available and a workspace owner chooses it (Step 2c, #4150). Available means the operator set `AGENT_DRIVER_TOOL_RUNNER=1`, or left it unset and the workspace's organization turned the engine on (#4557, owner decision 2026-10-30); any other set value makes it unavailable everywhere.

**(e) Retrieved knowledge passages** — the `search_knowledge` read tool (vector store Phase 3, `docs/ai-architecture/weaviate.md`), in an agent run (c, d) or an assistant turn (f)
- **Data shared:** passages of the tenant's APPROVED policy text, of its controls (code, name, objective, success criteria, testing methodology), of its saved questionnaire answers with their questions, of its evidence files' text and of the notes in the workspace's vault, decrypted from `KnowledgeChunk.text` (encrypted at rest by the manifest), each with its similarity score and the cited record's id, title and version — up to 20 passages per call. An evidence file's and a note's passages go only for a caller who may download evidence and holds the write tier (`assertCanSearchEvidenceFileText`). An Owner or Admin imports the notes, and the import page says before the first one is sent that found passages go to the AI provider. A control's and a saved answer's passages go for a caller who may read controls. The PM module's work items, pages and comments, which a deployment may let into the index with `PM_KNOWLEDGE` (closed by default), are not among them: this tool never asks for a module's passages. The module's own tool, `pm_find_related`, does: up to 20 passages per call of the work items and their comments that the caller may see, and of pages only for a signed-in person who asks the assistant, as a read-tool result like any other of the module's. It is offered only with that switch on and a passing evaluation record of its own, and no such record exists.
- **PII shared: possibly.** An evidence file, a note, a control or a saved answer can name people. They travel as a read-tool result, scanned by `guardUntrustedInput` and `guardEgress` before they leave (G4). The vectors themselves never leave Postgres (D-L4-2), and the question is embedded inside the deployment (`tei-embed`), never by a vendor.
- **Residency:** a tenant with `aiResidency=LOCAL_ONLY` never reaches this provider, as for (c), (d) and (f).
- **When:** only while the tool's mount gate is open — `VECTOR_STORE_BACKEND=pgvector`, an embedding route configured, and a passing RAG evaluation record for the deployment's retriever revision (`src/app-layer/services/knowledge-search-mount.ts`). None of the three holds by default. The production deployment has had all three since 2026-12-12, so passages are sent there when an agent or the assistant searches.
- **Codebase:** `src/lib/mcp/tools/knowledge-tools.ts`, `src/app-layer/usecases/knowledge-search.ts`.

**(f) The in-product assistant** — the Messages API, model `AGENT_FLUE_MODEL`
- **What it is:** the conversational assistant in the product's side sheet, behind `POST /api/t/:slug/assistant/stream` and `POST /api/t/:slug/assistant/ask`. One turn is a tool-use loop of up to six `POST /v1/messages` round trips (`DEFAULT_LOOP_BOUNDS` in `src/app-layer/ai/assistant/tool-loop.ts`), and every round trip resends everything listed below.
- **Data shared, per round trip:**
  - **The question**, as the person typed it: free text, up to 8,000 characters, scanned by `guardUntrustedInput` and otherwise sent unchanged.
  - **The person's own standing instructions**: up to 2,000 characters they wrote on their My assistant page (`src/app-layer/usecases/assistant-profile.ts`), sent before the question in every round trip, scanned by `guardUntrustedInput` with each question. Only while an owner has turned personal instructions on for the workspace (`assistantInstructionsEnabled`, off by default), and never for an API key or an agent.
  - **Parts of the person's own earlier chats**: when the model calls `search_my_chats`, at most eight earlier questions with up to 300 characters of the question and 1,000 of the answer each, at most twice a question (`src/app-layer/ai/assistant/chats-tool.ts`). An answer repeats what was read for it, so it can name people. Only the asker's own chats, only while an owner has turned saved chats on (`assistantChatsEnabled`, off by default) and the person has not turned them off, and never one that used something the person can no longer open.
  - **What the assistant remembers about the person**: at most 50 short facts and 6,000 characters they told it about themselves (`src/app-layer/usecases/assistant-memory.ts`), sent before the question in every round trip, scanned by both guards when kept and by `guardUntrustedInput` with each question. Only while an owner has turned memory on for the workspace (`assistantMemoryEnabled`, off by default) and the person has not turned it off, and never for an API key or an agent. Remembering makes no model call of its own.
  - Saved chats are otherwise only stored in Inflect. A person who goes on from one sends its earlier turns as any conversation does.
  - **Earlier turns of the conversation**: up to six earlier question-and-answer pairs and 24,000 characters in total (`src/app-layer/ai/assistant/limits.ts`), as the browser sends them, as plain user and assistant messages. An earlier answer is the text the person was shown, so it carries whatever earlier tool results the model put in it.
  - **The page context**: the nav route the person is on (with the workspace prefix removed), whether it is a single record, the entity type, the visible filter pairs and up to 50 selected record ids (`src/app-layer/ai/assistant/page-context.ts`). Identifiers by schema, never prose, and scanned by the input guard. On a page of CRM or ERP the words of a search are not sent, only that there is one: they can be a telephone number or somebody's name.
  - **The system prompt**: fixed product text — the assistant's scope and rules, the propose kinds this asker can queue, and the product's route table (`assistantSystemPrompt` in `src/app-layer/usecases/assistant.ts`, `src/app-layer/ai/assistant/nav-routes.ts`). For a person who has the assistant through a module alone, the module's scope, rules and pages only. With CRM or the project-management module, for a person who may open it, **the asker's user id** stands in the module's rules, so that "my deals" can be asked for. With CRM or ERP, the person's date stands there too.
  - **The tool catalogue**: each offered tool's name, description and input schema.
  - **Read-tool results**: the output of the read tools the asker could call themselves (the MCP read registry, `src/lib/mcp/tools/registry.ts`, filtered to their own permission keys; `src/app-layer/ai/assistant/tools.ts`), at most 24,000 bytes per result. A person who has the assistant through a module alone is offered that module's tools and no other, so no compliance record is sent for them. Each call passes `guardEgress` on its arguments, then the read funnel, then `guardUntrustedInput` and `guardEgress` on its result before the model sees it; a result either guard refuses is replaced by an error line before the model sees it, and a review flag stops the turn (`src/lib/agentic/engine-tools/run-guarded-tool.ts`). Tenant text that passes the guards is sent as it is.
  - **CRM records**, in a workspace that holds CRM and for a person with `crm.view` (`src/lib/modules/crm/agent-tools.ts`): deals with their title, stage, amount, dates, lost reason, the owner's user id and the customer's name; the six sales figures; and the records behind one, which are deals, follow-up tasks with their text and the user ids of whoever has them and whoever made them, and accepted quotes and issued invoices with the quote's number and their amounts, and what of an invoice is paid. A customer's name can be a person's. **For the person who asks in the assistant's window, and never for an agent or an API key**, also (`src/app-layer/usecases/crm/assistant-reads.ts`): customers with their name, status and the owner's user id; **the names of contact persons and the role each has at a customer**, as somebody typed it; and sales orders with their customer, deal, quote number, status, dates and amounts, and each line's text, unit and how much was ordered, delivered and returned. **A contact's e-mail address and telephone number are never sent**, only whether one is on record: the person's own browser reads them from Inflect and shows them below the answer. Nothing else is read: no lead, company number, postal address, note, history, mail, booking or marketing record, and not the references or the note of an order. All of it is only what this person may open in CRM.
  - **ERP bank transactions**, for a person an Owner gave the bank key (`erp.bank_view`; no role and no API key has it; `src/lib/modules/erp/agent-tools.ts`): the day, amount and currency of transactions still to be matched, and what one may have paid: document number, the customer's or supplier's name, due day and amounts. Nothing the bank wrote is sent: no payer, text, reference or account number. No balance, ledger, payroll or tax record is read.
  - **Charts and files**: nothing new. The assistant's own `show_chart` and `offer_file` (`src/app-layer/ai/assistant/answer-attachments.ts`) read only results already listed above, and send back the figures counted from them, or how many rows a file has. The file itself is written in the browser and is not sent.
  - **Propose-tool results**: when the model calls a propose tool, the funnel's own result (counts, proposal ids, the kind and a fixed sentence).
- **PII shared: yes.** The question, the standing instructions and earlier turns are whatever the person writes. The read tools return personal data the asker can already see: `list_controls` returns each control owner's name and email address, `list_tasks` and `list_findings` each assignee's name and email address, `get_tenant_context` gives a caller who may read the audit log its latest entries (at most ten, entries about a module's records left out) with the acting user's name, `list_risks` and `get_harness_register` return user ids, and `get_discovered_agent` returns a discovered agent's source owner reference (`DiscoveredAgent.ownerRef`, a person reference from the customer's own directory). In a workspace that holds the project-management module and for a person with a role in it, the module's own read tools (listed under (d)) return its members' names, user ids and roles in the module and the work items and comments that person can see, which can name anybody, and `pm_get_page` the text of a written page the person can open, which can name anybody (the people it mentions by their names). Business content goes too: risk, control, finding and task text, the module's work items, comments and pages, and, while its mount gate is open, approved policy passages ((e) above). The module's figures and forecasts (`pm_get_analytics`, `pm_get_cycle_progress`, `pm_get_forecast`) are about work: they say nothing of who does it, and hold the names of projects, cycles and other records and the titles of the ten items longest in progress, as people wrote them. Why a work item or a milestone is late (`pm_explain_dates`) says nothing of who does it either, and holds the keys, titles and dates of the items that hold it up, at most fifteen in the chain and ten late ones of a milestone, all of them items that person can see. A list put together from the person's words (`pm_show_list`) holds the names of what it is filtered by, members included, the titles of its first five work items and, for a name that is not clear, up to eight records that person can see, with members by name and never by email address.
- **Not sent:** the asker's name, email or role, and the workspace's name or slug (the request carries no metadata, and the page route is sent without its workspace prefix); the Art. 12 decision-log row and the answer seal, which stay in Inflect.
- **Agent-bound API keys:** for a signed-in person no external connection tool is offered, because a person has no agent tool grants. These routes also admit an API key, and an unmapped path admits only a `*`-scoped one (`src/lib/auth/api-key-path-scope.ts`). A `*` key bound to a registered agent gives the turn that agent's identity, so the turn is offered the external tools the agent is granted (MCP server tools, A2A sends) as well, and their results reach Anthropic. Before the turn's first model call the assistant asks the same external-AI transfer gate the Flue and Tool Runner engines ask (`externalResidencyRefusal`, `src/lib/agentic/external-residency-gate.ts`; `src/app-layer/usecases/assistant.ts`), over the tools it offered: when a connection marked as carrying third-party business data has no acknowledgement on record for the workspace, the whole turn is refused (`assistant_external_ai_business_data_unacknowledged`) and nothing is sent to Anthropic.
- **Residency:** only an `EXTERNAL` workspace reaches Anthropic, and `EXTERNAL` is the column default. `assistantProviderFor` returns no provider for a `LOCAL_ONLY` workspace (there is no local tool-use provider), so its assistant answers from a deterministic keyword router that calls no model at all, or, for a person who has it through a module alone, says that no model is available. `AnthropicAssistantProvider` also refuses, before sending, any model specifier not addressed to `inflect-external`.
- **When it is on:** wherever `ANTHROPIC_API_KEY` is set. It reads no `AI_*_PROVIDER` variable. It is off when `AI_RISK_ENABLED=false` (every AI feature) or `AI_ASSISTANT_ENABLED=false`, for a workspace whose AI master switch or assistant switch is off (`aiEnabled`, `aiAssistantEnabled`, both default on), and, where `AI_RISK_PLAN_REQUIRED` is set, below that plan (`src/app-layer/ai/risk-assessment/feature-gate.ts`). A member whose role can write (Editor, Admin, Owner, or a custom role that can write) and holds `controls.view` can ask. With `AI_ASSISTANT_MODULE_ACCESS=1` (unset by default) so can a member of a workspace that holds CRM, ERP or the project-management module, with or without the compliance product, when they may open the module (`crm.view`, the bank key `erp.bank_view`, `pm.view`) and may write in Inflect or in the module (`src/lib/modules/assistant-access.ts`); what they ask, and the module's records their questions read, then go to Anthropic under the same daily number. With no key, or no provider, every workspace's assistant falls back to the keyword router and sends nothing. While a workspace's agents, or the whole platform's, are stopped (`src/lib/agentic/kill-switch.ts`), its assistant is stopped with them: no further request is sent, also in the middle of a turn (`src/app-layer/ai/assistant/agents-stopped.ts`).
- **Nothing stored at Anthropic beyond the Messages API call:** the provider is its own `fetch` to `https://api.anthropic.com/v1/messages`, whose body is the model, `max_tokens`, the system prompt, the messages and the tools, and nothing else — no thread, container, file or MCP server field. It does not go through `clientForRun`, so it reads no `ANTHROPIC_CUSTOM_HEADERS`; it does send the `anthropic-workspace-id` header when `ANTHROPIC_WORKSPACE_ID` is set.
- **Codebase:** `src/app-layer/usecases/assistant.ts` (`runGoverned`, `answerFromToolLoop`), `src/app-layer/ai/assistant/` (`turn-provider.ts`, `tool-loop.ts`, `tools.ts`, `history.ts`, `limits.ts`, `page-context.ts`), routes `src/app/api/t/[tenantSlug]/assistant/{ask,stream}/route.ts`.

**(h) External NIS2 assessment evaluation** — the Messages API, model `claude-opus-5-5` (a code constant, owner decision 2026-12-10)
- **What it is:** "Evaluate evidence" on an external NIS2 assessment (`/audits/nis2-gap/external/:id`, #6288). An administrator uploads a CLIENT's documents into the assessment; the evaluation drafts a verdict for each of the 116 gap questions from them. One streamed `POST /v1/messages` per question domain (15 per run).
- **Data shared, per call:** the system prompt (fixed product text); the domain's gap questions and their legal basis (product reference content); and **client evidence passages uploaded into an external NIS2 assessment** — the passages of the uploaded documents nearest the domain's questions, up to 120,000 characters, fenced as data with the file name, page and section they came from. The passages are chosen inside the deployment by embedding search; the embedding model runs in the deployment (`src/lib/ai/embeddings/select.ts`) and nothing about the search reaches Anthropic.
- **PII shared: possibly.** The passages are whatever the client's documents say, and policies, procedures and registers can name people (owners, approvers, contacts). Nothing about the workspace or the person pressing the button is sent.
- **Residency and consent:** a workspace with `aiResidency=LOCAL_ONLY` never reaches this provider — the start refuses, and the run refuses again when it starts, before any passage is read (`src/app-layer/ai/nis2-external-evaluation/index.ts`, pinned by `tests/unit/ai/nis2-external-evaluator.test.ts`). An `EXTERNAL` workspace also needs the business-data acknowledgement on record (Admin → AI features, #3872), checked at both points; without it the run is refused and nothing is sent. The AI feature switch and quota apply as for (b).
- **Nothing stored at Anthropic beyond the Messages API call:** the call is a `fetch` to `https://api.anthropic.com/v1/messages`, streamed, with structured output and server-side refusal fallback. Each call is recorded in the AI decision log (EU AI Act Art. 12) by digest and counts, never passage text.
- **Owner decision (2026-12-10, epic #6286 decision 5):** naming this data category on the existing Anthropic row is sufficient; the evaluation ships without a separate notice window.
- **Codebase:** `src/app-layer/ai/nis2-external-evaluation/anthropic-evaluator.ts`, `src/app-layer/services/nis2-external-evaluate.ts`; the call itself in `src/app-layer/ai/structured-call/index.ts`.

**(i) A module's question** — the Messages API, model `AGENT_FLUE_MODEL`
- **What it is:** one door through which a module of the product may have a text drafted from its own records (`docs/module-questions.md`): one `POST /v1/messages`, no tools, on a person's click. The door is closed unless `AI_MODULE_QUESTIONS=1`, and each question until a model has passed its evaluation. The two questions below have passed it (27 December 2026), so what holds them back is the switch alone: **nothing is sent through this door until it is open.**
- **Data shared, by every question:** the system prompt (fixed product text), the language of the answer, and the facts the question names, as far as the person who asks may read them. The records' ids, the person and the workspace are not sent. **A module that adds a question lists it here, in the same pull request:** its name, the records and fields it sends, and whether they can name people.
- **`pm-status-report`, the text of a project's status report** (project management, Islestone module 7.4d; `src/app-layer/domain/pm/status/report-question.ts`). Sent: the project's name and key; the period and the day the figures were read; how many work items are open, finished, added, left, blocked, or due later than before; and, of each of these lists and of the two risk lists that the report has a section for, up to ten items with their key and title. Beside an item stand the days the figures give it (finished, added, left, due, due before and after, started), how it was added or left, how many working days it is late or have passed since it was started (and how many the team usually needs), and the key and title of up to three items it waits for or holds up. **Not sent:** who works on, created or finished anything, descriptions, comments, files, estimates, hours, money, and whatever people wrote in this report or an earlier one. An item of a project that not every reader of the report may see is a number, without a key or a title. **PII shared: possibly.** No field holds a person, but a project's or an item's title is free text and can name one.
- **`pm-request-triage`** (project management, "Suggest with AI" on an open request of the intake queue, for whoever may accept it). It sends the request: its title, its text, its form's name, and the labels and answers of the form's fields, but for links; and the key of the project it arrived in. And what can be chosen: the names and keys of up to 80 projects the person sees, a private one they are in included, with the names of the projects' teams; the names of up to 40 work item types and 120 labels; the four priorities. **It can name people.** Strangers write to this queue through public forms and by email. The sender's name, where the product holds it, and every email address are taken out of the request's words first. Anybody else the text names stays in it, and so do a phone number and a sender who signs with a name the product does not hold. Never sent: who sent the request or their address as the product holds them, attachments or how many there are, later emails of the sender, the remark for the people who decide, members' names.
- **Residency and switches:** a workspace with `aiResidency=LOCAL_ONLY` never reaches this provider: the door refuses before it reads a fact (pinned by `tests/integration/module-answers.test.ts`). The AI master switch, the workspace's assistant switch and the stop switches count as for (f).
- **Before anything leaves:** every fact passes `guardUntrustedInput`, and the whole message `guardEgress`; a flag refuses the call.
- **Nothing stored at Anthropic beyond the Messages API call:** the call is the one of (h), `src/app-layer/ai/structured-call/index.ts`. Each is recorded in the AI decision log by digest and counts.
- **Codebase:** `src/app-layer/usecases/module-answers.ts`, `src/lib/modules/questions.ts`.

Common to (a) to (f), (h) and (i):
- **Legal basis:** legitimate interest (Art. 6(1)(f)); only active when the operator opts in.
- **Processing instructions:** generate the requested completion; per Anthropic's terms.
- **Agreement (recorded 2026-11-23, #5865):** Anthropic's standard Commercial
  Terms of Service with the Data Processing Addendum they incorporate, accepted
  when the API account was set up (acceptance date not recorded). They commit
  Anthropic not to train on Inflect's API data. There are no custom retention
  terms: Anthropic's published retention applies, including up to two years for
  inputs and outputs its safety systems flag.
- **Transfer:** Anthropic US/global. Mechanism: the EU Standard Contractual
  Clauses incorporated in Anthropic's DPA (recorded 2026-11-23, #5865).
- **Transfer impact assessment:** not obtained. The repo owner accepted proceeding
  without one on 2026-11-23 (#5865), as *Sub-processors: who confirms which half
  of step 2* in [`docs/change-management-policy.md`](./change-management-policy.md)
  requires it to be recorded.
- **Vendor pages:** https://www.anthropic.com/legal/privacy · https://www.anthropic.com/legal/commercial-terms
- **Operator-optional:** the posture summary (a) and risk suggestions (b) default to `stub` (deterministic local providers — no external call). Set `AI_POSTURE_PROVIDER=anthropic` and/or `AI_RISK_PROVIDER=anthropic`, plus `ANTHROPIC_API_KEY` (model via `ANTHROPIC_MODEL`), to enable. `…=openrouter` routes the same respective payload through OpenRouter instead. The assistant (f) does NOT default off: setting `ANTHROPIC_API_KEY` — which the agent runtimes need as well — turns it on for every `EXTERNAL` workspace until `AI_ASSISTANT_ENABLED=false`, `AI_RISK_ENABLED=false` or the workspace's own switch turns it off.
- **Workspace:** an API key created inside an Anthropic workspace needs nothing more. An ORGANISATION-level key is refused by Anthropic with HTTP 400 unless each request names its workspace, so set `ANTHROPIC_WORKSPACE_ID` (a `wrkspc_…` identifier, not a secret) and every request to the Anthropic API — (a) and (b), the Flue agent runtime's external provider and the assistant, which use the same key — carries the header `anthropic-workspace-id: <id>`. Unset, no request carries it. The header names which of the operator's own workspaces the request is billed and governed under; it sends no customer data and changes nothing about what each payload contains (`src/lib/ai/anthropic-workspace.ts`).
- **Model:** the two features above share `ANTHROPIC_MODEL` (default `claude-haiku-4-5`). The Flue agent runtime's external provider, which uses the same key, names its own model, `AGENT_FLUE_MODEL` (default `claude-sonnet-5-5`), so the agent runtime and these two features can run on different models without a second credential. The assistant names `AGENT_FLUE_MODEL` too, through the same model selection, whether or not the Flue engine is switched on. Neither variable changes what any payload contains.
- **Env:** `AI_POSTURE_PROVIDER`, `AI_RISK_PROVIDER`, `AI_RISK_ENABLED`, `AI_ASSISTANT_ENABLED`, `AI_MODULE_QUESTIONS`, `AI_RISK_PLAN_REQUIRED`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_WORKSPACE_ID`, `AGENT_FLUE_MODEL`, `AGENT_FLUE_WORKER_MODEL`, `AGENT_DRIVER_TOOL_RUNNER`, `AGENT_TOOL_RUNNER_MODEL_BALANCED`, `AGENT_TOOL_RUNNER_MODEL_DEEP` (`src/env.ts`).

**(g) Hosted Managed Agents runs (shape MA-C1) — IN EFFECT since 2026-12-26**

This is step 1 of the [sub-processor change policy](./sub-processor-change-policy.md)
for new processing by Anthropic as **Inflect's own** sub-processor: agent runs
on Claude Managed Agents in Inflect's own Anthropic organisation, for a tenant
that has no Anthropic account of its own (`docs/claude-managed-agents-design.md`,
"MA-C1", Steps 6a to 6c). **It is in effect since 2026-12-26** (Step 6c): the
notice window closed on 2026-12-24 and no objection was sustained. The hosted
path (Step 6b of that design) sits behind the source constant
`HOSTED_MANAGED_AGENTS_ACTIVE`, which is `true`
(`src/lib/agentic/managed-agents/hosted-activation.ts`). Data of a workspace
reaches Inflect's Anthropic organisation only when all of these hold: the
deployment names its hosted workspace pair, the workspace's Owner has opted in,
in person, its residency is not `LOCAL_ONLY`, its plan includes the entitlement
(ENTERPRISE), and it has not connected an Anthropic workspace of its own (the
separate `anthropic-workspace` row below, which then wins). Setting the
constant back to `false` withdraws hosting: the one reader of Inflect's
workspace pair, `inflectHostedWorkspace`
(`src/lib/agentic/managed-agents/workspace.ts`), then returns before it reads
either variable, and no run, provisioning or opt-in reaches Inflect's
workspace. The common terms of (a) to (f) above do not apply to (g).

- **What is stored at Anthropic, per run** — the session's event history. A
  session of the Step 5b engine holds exactly this:
  - **Instructions:** Inflect's fixed preamble, the catalogue of the skills the
    run mounts (name and short description), and the **tenant-authored agent
    instructions** of the approved profile version, as the session's `system`
    override (`sessionSystemFor`, `src/lib/agentic/managed-agents/definition.ts:391`).
  - **The opening message:** the run's task and its declared run input.
  - **The model's work:** its messages, its reasoning, and the tool calls it
    makes, with the arguments it wrote.
  - **Every tool result Inflect returns:** the output of the read tools the
    profile names and the agent is granted (which includes personal data, as
    listed for the assistant in (f): names and work email addresses of control
    owners and assignees, audit-log actors' names, user ids, a discovered
    agent's source owner reference), the funnel's result for a propose tool,
    refusal sentences, and the full instructions of any skill the run
    activates, which can be a tenant-authored skill.
  - **Session metadata:** the tenant's id and the run's id, never a name or a
    slug (`sessionMetadataFor`, `definition.ts:406`), and a dollar spending cap.
  - **Not stored:** files, credentials, MCP servers, built-in tools and
    memory. The engine's one client refuses a session that names `resources`
    or `vault_ids` and an agent that names anything but custom tools
    (`managedAgentsRequestRefusal`, `src/lib/agentic/tool-runner/client.ts`).
- **What is stored at Anthropic, kept indefinitely** — **agent objects, which
  cannot be deleted, only archived**, with every version kept. Each holds an
  opaque name (`inflect-profile-<profile id>`), the profile id as metadata, the
  model id, Inflect's fixed preamble as `system`, and the tool definitions
  (name, description and input schema from Inflect's catalogue, plus
  `activate_skill`, whose schema names no skill). **No tenant-authored text is
  ever written to an agent** (`agentBodyFor`, `definition.ts:172`). An
  environment object holds only an opaque name and a sealed network
  configuration (`cloud`, `limited`, no allowed hosts; `environmentBodyFor`,
  `definition.ts:197`).
- **Purpose:** hosted agent runs for agent profiles, for tenants with no
  Anthropic account of their own.
- **Region:** **US.** Anthropic's workspace geography (where data is stored at
  rest) is `us` only. The engine pins no `inference_geo`, so model inference
  follows the workspace's default inference geography, which Inflect's
  workspace configuration sets (`us` or `global`).
- **Retention:**
  - **Sessions:** deleted by Inflect when each run ends, in the run's `finally`,
    after the session leaves `running` (`DELETE /v1/sessions/{id}`,
    `src/lib/agentic/managed-agents/execute.ts:1248`); Anthropic's delete
    removes the session's record, events and sandbox. There is no option to
    keep a session in Inflect's organisation: "Keep sessions in my workspace"
    (owner decision 4) applies only to a customer's own workspace, and a
    hosted workspace resolves with keep-sessions off whatever any setting
    says. A delete that fails is recorded (`SESSION_DELETE_FAILED`) and stays
    Inflect's to delete: the periodic reconciliation retries it by its
    recorded id, reaching every tenant Inflect provisioned in its own
    workspace, and the clean-up takes it again on an opt-out and on tenant
    purge (`src/app-layer/usecases/managed-agents-cleanup.ts`). A purge of
    Inflect's own workspace that cannot finish is retried, because its key is
    Inflect's and is not destroyed with the tenant's rows (owner decision 7
    keeps no CUSTOMER key; it does not bear on this one).
  - **Agents:** archived on an opt-out and on tenant purge, never deleted.
  - **No Zero Data Retention.** Anthropic lists Managed Agents as not
    eligible for ZDR. Anthropic also states that, under any arrangement, it may
    keep data where the law requires it, and inputs and outputs of a session
    its trust and safety systems flag for up to 2 years.
- **Who can see it:**
  - **In the Claude Console**, the session viewer shows the whole transcript,
    and is "only accessible to Developers and Admins": the members of
    Inflect's Anthropic organisation who hold the Developer or Admin role. Step
    6c lists the people who hold those roles, on its pull request.
  - **Inflect's application** reads sessions through the API with the
    deployment's own key, by the ids it recorded.
- **Operator-optional, and per-tenant opt-in only**, as Step 6b builds it: a
  deployment without a workspace pair of Inflect's own
  (`AGENT_MANAGED_AGENTS_HOSTED_WORKSPACE_ID`, `AGENT_MANAGED_AGENTS_HOSTED_API_KEY`
  in `src/env.ts`) offers no hosting (the self-hosted case); in one that has
  it, a workspace is hosted only after one of its Owners opts in, in person
  (`TenantSecuritySettings.hostedManagedAgentsOptIn`, written only by
  `src/app-layer/usecases/hosted-managed-agents-opt-in.ts`, audited), and
  nothing of a workspace that has not opted in is sent or stored. A workspace
  that has connected its own Anthropic workspace runs there instead. A
  `LOCAL_ONLY` workspace is refused, as the driver already refuses it before it
  reads anything (`MANAGED_AGENTS_LOCAL_ONLY_UNSERVED`,
  `src/lib/agentic/managed-agents/driver.ts`). Hosted runs also need the plan
  entitlement `hostedManagedAgents` (`src/lib/billing/entitlements.ts`), which
  ENTERPRISE includes and FREE, TRIAL and PRO do not (owner decision,
  2026-12-26; a self-hosted workspace resolves to ENTERPRISE), and are capped per tenant and per
  deployment (`src/lib/agentic/managed-agents/hosted-capacity.ts`).
- **Env:** `AGENT_MANAGED_AGENTS_HOSTED_WORKSPACE_ID` (not a secret) and
  `AGENT_MANAGED_AGENTS_HOSTED_API_KEY` (a secret), one pair per deployment,
  production and staging never sharing one (`src/env.ts`). Read only by
  `inflectHostedWorkspace`, and only once `HOSTED_MANAGED_AGENTS_ACTIVE` is
  true.
- **Data processing agreement, transfer mechanism and transfer impact
  assessment:** recorded 2026-11-23 (Commercial Terms with the incorporated DPA;
  the EU SCCs in it; no transfer impact assessment, the repo owner accepting
  proceeding without one — see the Anthropic (Claude API) entry above). They are
  recorded ONCE, for every use of Anthropic
  as Inflect's sub-processor (the Messages API engines and the assistant above,
  and this entry), on #5865, by the repo owner, naming each person (owner
  decision, 2026-11-23; decision 6; *Sub-processors: who confirms which half of
  step 2* in [`docs/change-management-policy.md`](./change-management-policy.md)).
  They are not specific to hosting, so this entry cites that record rather
  than holding its own.
- **Live terms read:** 2026-11-23, quoted in "MA-C1" of
  `docs/claude-managed-agents-design.md`, from
  https://platform.claude.com/docs/en/managed-agents/overview ·
  https://platform.claude.com/docs/en/manage-claude/api-and-data-retention ·
  https://platform.claude.com/docs/en/manage-claude/data-residency ·
  https://platform.claude.com/docs/en/managed-agents/agent-setup ·
  https://platform.claude.com/docs/en/managed-agents/session-operations ·
  https://platform.claude.com/docs/en/managed-agents/observability
- **Codebase:** the Step 5b engine this entry describes, in
  `src/lib/agentic/managed-agents/`: `definition.ts` (`MANAGED_AGENTS_PREAMBLE`
  re-exported :64 from `preamble.ts`, `agentBodyFor` :172, `environmentBodyFor`
  :197, `sessionSystemFor` :391, `sessionMetadataFor` :406), `provision.ts`
  (`provisionManagedAgent`), `execute.ts` (`sessions.create` :705, the delete
  at settle :1248), `driver.ts` (`runManagedAgentsDriver`), `cleanup.ts`
  (purge: session delete and agent archive by recorded id); the one client
  constructor, `managedAgentsClientFor`
  (`src/lib/agentic/tool-runner/client.ts:577`). The Step 6b hosted path,
  switched on by Step 6c and unreachable again whenever the constant is false: `hosted-activation.ts`
  (`HOSTED_MANAGED_AGENTS_ACTIVE`), `workspace.ts` (`inflectHostedWorkspace`,
  the key's one reader; `resolveManagedAgentsWorkspace`, the one resolution;
  `INFLECT_HOSTED_CONNECTION_ID`, the connection id every hosted record
  carries), `hosted-capacity.ts` (`claimHostedSlot` and the SQL function
  `hosted_managed_agents_claim_slot`); the opt-in writer
  `src/app-layer/usecases/hosted-managed-agents-opt-in.ts` and its route
  `src/app/api/t/[tenantSlug]/admin/hosted-managed-agents/route.ts`; the
  clean-up of Inflect's workspace in
  `src/app-layer/usecases/managed-agents-cleanup.ts`.
- **Customer notice (issued 2026-11-24):**
  [`docs/notices/2026-11-23-anthropic-hosted-managed-agents.md`](./notices/2026-11-23-anthropic-hosted-managed-agents.md).

**Policy progress for (g)** — recorded as a list, one line per step of the
[policy](./sub-processor-change-policy.md):

- Step 1, engineering proposes: this entry, drafted 2026-11-23 (Step 6a).
- Step 2, compliance / legal review: done 2026-11-23. The agreement, the
  transfer mechanism and the transfer impact assessment decision are recorded on
  #5865 for all of Inflect's use of Anthropic; the repo owner approved this
  change and the notice on the Step 6a pull request.
- Step 3, customer notice (30 days): issued 2026-11-24; the objection window
  closes 2026-12-24.
- Step 4, activation: done 2026-12-26 (Step 6c). The window closed on
  2026-12-24, and the repo owner confirmed on 2026-12-26 that no objection was
  sustained. `HOSTED_MANAGED_AGENTS_ACTIVE` is set `true` in a commit of its
  own; setting it back to `false` is the rollback. The members of Inflect's
  Anthropic organisation who can see transcripts are listed on the Step 6c pull
  request. Production proof (one opted-in run, one refused tenant) is recorded
  in the Phase 6 evidence row of `docs/claude-managed-agents-design.md`.

### HaveIBeenPwned — password breach check
- **PII shared:** **none** — only the first 5 hex chars of the SHA-1 of a candidate password (k-anonymity range query). The full hash/password never leaves the server.
- **Legal basis:** legitimate interest (Art. 6(1)(f)) — credential-stuffing defence (Epic A.3).
- **Processing instructions:** range lookup; no logging of the prefix to PII.
- **Transfer:** k-anonymity prefix carries no personal data, so no transfer concern.
- **Vendor pages:** https://haveibeenpwned.com/Privacy
- **Codebase:** `src/lib/security/password-check.ts:75` (`https://api.pwnedpasswords.com/range`).

### tldraw — the drawing library's licence check
- **PII shared:** the IP address and browser version of a person who opens a canvas, as with any web request, and this deployment's address as the referrer. The request is made by their browser, not by the server, and carries no cookie, account, workspace or canvas content.
- **Legal basis:** not settled. The request is the library's own and serves nobody here; the owner decides whether to keep it.
- **Processing instructions:** none given. The answer, an image, is not used.
- **Transfer:** one `GET` each time a canvas opens, of `https://cdn.tldraw.com/<version>/watermarks/watermark-track.svg`, only on an `https` address that is not `localhost`. A licence key ends it, and so would a `connect-src` that does not admit the host (today's admits any `https:` address).
- **Everything else tldraw can load** is served from this deployment: the fonts, icons and message files under `public/vendor/tldraw/`.
- **Vendor pages:** https://github.com/tldraw/tldraw/blob/main/LICENSE.md
- **Codebase:** `src/components/processes/TldrawProcessCanvas.tsx`; `src/components/pm/canvas/CanvasEditor.tsx`; the request is in `@tldraw/editor`'s `LicenseManager`.

### GitHub — repository integration (per-tenant, optional)
- **PII shared:** repository + commit metadata for the connected org; the connecting user's OAuth token. Only when a tenant enables the GitHub integration.
- **Legal basis:** consent (the tenant admin connects it) + performance of contract.
- **Processing instructions:** read repo metadata for compliance sync.
- **Transfer:** GitHub global; Microsoft/GitHub DPA SCCs.
- **Vendor pages:** https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement
- **Codebase:** `src/app-layer/integrations/providers/github/` (`client.ts`, `sync.ts`).

### Microsoft SharePoint — document integration (per-tenant, optional)
- **PII shared:** document + site metadata; the connecting user's OAuth token. Only when a tenant enables the SharePoint integration.
- **Legal basis:** consent + performance of contract.
- **Processing instructions:** read document metadata for evidence sync.
- **Transfer:** Microsoft global; Microsoft DPA SCCs.
- **Vendor pages:** https://www.microsoft.com/licensing/docs/view/Microsoft-Products-and-Services-Data-Protection-Addendum-DPA
- **Codebase:** `src/app-layer/integrations/providers/sharepoint/` (`client.ts`, `docx.ts`).

### Anthropic — the customer's own workspace (per-tenant, optional)
- **Framing (owner decision 5, 2026-10-30):** Anthropic acts as the customer's own processor, used at the customer's direction, listed as an opt-in per-tenant integration like GitHub and SharePoint. It is a separate relationship from the Anthropic row above, which is Inflect's own sub-processor for the Messages API and, for workspaces that opt in, for hosted Managed Agents runs in Inflect's own organisation ((g)).
- **PII shared today (Step 5a):** none. The connection stores the customer's workspace API key, encrypted at rest through the connection-secret path, and the workspace ID. Testing the connection sends one `GET /v1/agents?limit=1` with that key and the `anthropic-workspace-id` header, keeps nothing it reads, and creates nothing in the workspace.
- **Once the Managed Agents engine is on (Steps 5b to 5d):** agents holding Inflect's fixed preamble and tool schemas, one environment, and sessions holding the run's tenant-authored instructions and read-tool output, including the agent's stored memories a version with memory recalls. For a version that remembers (agent memory, Step 7), Inflect also makes two Messages API calls in that workspace after the session ends, with the same key and the run's model: the first carries the run's task, tool results and answer, the second the new facts and the agent's stored memories they resemble, which can name members by work email address. The Messages API stores nothing. Sessions are deleted at settle unless the customer keeps them (owner decision 4); kept sessions are deleted on tenant purge, connection removal and a DSAR erasure (Step 5c).
- **Host:** `api.anthropic.com`, fixed. The connection's host field is a `vendorOrigin` rule naming that one host, and no surface offers it for typing.
- **Transfer:** per the customer's own agreement with Anthropic; workspace storage is in the US.
- **Codebase:** `src/app-layer/integrations/providers/anthropic-workspace/` (`index.ts`).

### Microsoft Entra — the customer's own Agent 365 blueprint (per-tenant, optional)
- **Framing:** Microsoft acts for the customer, in the customer's own Entra tenant, at the customer's direction (owner decision 1 of docs/microsoft-agent-365-integration-design.md, 2026-12-12: the customer-owned blueprint first).
- **PII shared today:** the owner of a registered agent, by Entra object id. The connection stores the customer's Entra tenant ID, the blueprint's client ID and a client secret, encrypted at rest through the connection-secret path. Testing the connection sends one client-credentials token request and keeps nothing. Registering an agent (a person, explicitly, per agent) creates an Entra agent identity named after the agent, with its owner's Entra object id as sponsor; Inflect then reads its enabled state before each run, disables it on retirement and deletes it on removal.
- **Agent runs (opt-in, owner-acknowledged):** a workspace OWNER may turn on sending agent runs to Agent 365 observability, acknowledging that run content goes to their Microsoft tenant (owner decision 2, 2026-12-12; decided 2026-12-13 to be this same customer-directed processing, with no notice window). While on, each finished run of an agent with an ACTIVE identity is queued in an outbox (`Agent365TelemetryExport`) and sent within minutes to `agent365.svc.cloud.microsoft` with the agent identity's own token. What is sent is what Inflect stores, nothing reconstructed (owner decision 2026-12-13): the run's input and final summary, each model reply (the decision log's bounded summary), each tool call's arguments, model and token counts, and timings; a model prompt and a tool result, which Inflect does not keep, are sent as a placeholder naming their digest. Every text passes the egress secret scan first and is replaced by a placeholder when it fails. A run that read data that is a person's own (a module's records, or a member's mail and files through Work IQ) sends none of its text, only placeholders. The person is named by their Entra object id when the directory sync matches the run's starter, otherwise by the agent's sponsor. Turning the opt-in off cancels what waits.
- **Work IQ (per member, per run):** a member may sign in with Microsoft through the customer's own sign-in app so an agent run can use Work IQ as them. The token is checked to be the member's own account, encrypted, held for one run at most two hours and erased when that run settles; no refresh token is asked for. Only a run the member starts themselves claims it (never an automation rule, an API key or a job). The run exchanges it, through the agent identity, for a Work IQ token that is never stored, and uses that token to call the Work IQ tools a person approved: reads, whose answers are the member's own Microsoft 365 content handled as any external tool result, and writes, which go on the external write ladder (recorded, proposed, or sent inside the run as the member only under an approved parameter set); a write's arguments and, for an update or a delete, the record it replaces are kept encrypted in the write journal. To review Work IQ's tools, a person with the register key signs in the same way; their token is used for one `tools/list` read of `workiq.svc.cloud.microsoft` and not kept, and the tool definitions (names, descriptions, input schemas) are kept encrypted for 15 minutes so the person can approve from them.
- **Messages from Teams and Outlook (per agent version):** when an agent version allows the Teams or Outlook trigger, Microsoft delivers a message sent to the agent to Inflect's endpoint with a Bot Framework token, which Inflect verifies against `login.botframework.com`'s published keys for the addressed agent identity. Inflect records the delivery (`Agent365Message`): the sender's Entra object id, the conversation and activity ids, the service URL Microsoft named in the signed token, and the decision. The message's text is never logged and is not stored on that record: it starts a run only when the sender is a member of the workspace in a role that runs agents, and that run holds it as its sealed input. Anyone else is refused, nothing runs and the text is dropped. Each message is answered once (`Agent365MessageReply`): the reply text is composed when it is sent, from the run's stored answer after the egress secret scan, and is not stored. Sending replies is switched off in code until a live message has proved the exchange, so today every reply is held unsent; when switched on, the agent identity gets a token for `api.botframework.com` and the reply goes only to a listed Microsoft host (`smba.trafficmanager.net`).
- **Host:** `login.microsoftonline.com`, `graph.microsoft.com`, `agent365.svc.cloud.microsoft`, `workiq.svc.cloud.microsoft`, `login.botframework.com` (token keys, read), `api.botframework.com` (token scope only) and `smba.trafficmanager.net` (replies, switched off), fixed in code; no configuration field names a host (a Work IQ server is recognised by its connection URL's host, and a reply's service URL must also be on the listed hosts).
- **Transfer:** per the customer's own agreement with Microsoft.
- **Codebase:** `src/app-layer/integrations/providers/microsoft-agent-365/` (`index.ts`).

---

### TypeSafe AI (Jev) — identity adjudication for legacy access recertification (WITHDRAWN)

- **Activation status:** proposed-inactive (withdrawn 2026-10-14)

**This processor is WITHDRAWN and no data reaches it.**
`TYPESAFE_SUBPROCESSOR_ACTIVE` is `false`, so `getDecisionProvider` returns the local
provider or the stub for every mode and no tenant path can obtain a Jev provider whatever
`legacyMatchAiMode` is set to.

**It was active from 2026-10-11 to 2026-10-14, and it processed nothing in that window.**
That is a measurement, not a presumption: `LegacyMatchVerdict` holds **0 rows** in
production. The path was reachable at the time — `LAYA_BASE_URL` was configured and a tenant could have
selected `EXTERNAL` — and it produced no verdicts because no evaluation record was ever
committed, so the gate refused every batch as `NO_EVALUATION`.

**Why it was withdrawn rather than completed.** The owner's decision on 2026-10-14, on the
balance of what the relationship cost against what it delivered:

- it delivered **nothing measurable** — zero verdicts, ever;
- it cost a **US transfer** of legacy-account and candidate name data, a DPA obligation
  that was never discharged (no executed DPA is held here), a compliance review that was
  waived rather than performed, and a customer-notice window that had to be run;
- the model that would have made it useful on-premises instead measured **0.571 held-out
  precision** and answers that track prompt LENGTH rather than content (#3490), so the
  local alternative did not rescue the feature either;
- an open prompt-injection finding against the vendor remains unresolved (#3461).

Withdrawing closes steps 2 and 3 by removing their subject rather than by completing them,
which is the honest way to describe it: **the obligations did not get discharged, they
stopped applying.**

The code is kept rather than deleted, so this entry continues to describe something that
exists and the decision is one constant away from reversible. Deleting the ~9,600 lines of
adjudication path is a separate decision.

**Steps 2 and 3 of [`docs/sub-processor-change-policy.md`](./sub-processor-change-policy.md)
were not performed.** See *Policy progress* below. That is recorded here deliberately
rather than left as "pending" beside a live integration: a record that disagrees with
reality is worse than an unflattering one, and
`tests/guardrails/sub-processor-record-agrees-with-code.test.ts` now fails if the two
drift apart in either direction.

- **PII shared on activation:** one request per residue account, carrying an allowlisted
  JSON state and two typed questions — a `choice` over up to five candidate letters plus
  `NONE`, and a boolean *is this account used by one individual*. The state holds:
  - **the legacy account** — username and its tokens, the neutralised display name, given
    and family names, the **email local part only**, department, title, account type, and
    the transliteration variants tagged by scheme;
  - **up to five HR candidates, labelled `A`–`E`** — name parts including middle and
    preferred names, with variants, department and title.
- **Excluded by construction:** email domains, employee numbers, dates, employment status,
  managers, entitlements, privilege flags and unmapped columns. The letter-to-employee
  mapping never leaves Inflect. Vetoes, the re-keyed-person rule and the timeline stay
  deterministic, so the model judges identity and nothing else.
- **Legal basis:** legitimate interest (Art. 6(1)(f)), active only where a tenant selects
  `EXTERNAL`.
- **Processing instructions:** answer two typed questions with calibrated probabilities.
  The model returns probabilities only — it generates no text, and it creates no link: a
  person confirms every link.
- **Transfer:** US West Coast, under **Standard Contractual Clauses**. The vendor holds
  **no EU-US Data Privacy Framework certification**, so the SCCs plus a transfer impact
  assessment are the sole mechanism. The SCCs are the *instrument* permitting the
  transfer, not a statement about where the data lands — `LEGACY_MATCH_PROCESSOR`
  recorded the region as `EU` on that misreading until #3419, and the value is written
  into the immutable audit log.
- **Retention:** zero data retention, required in the signed DPA, together with the
  vendor's commitment not to train on customer data.
- **Operator-optional:** yes, and tenant-optional. `legacyMatchAiMode` defaults to `OFF`.
  Selecting `EXTERNAL` is refused under tenant AI residency `LOCAL_ONLY`.
- **Local alternative:** there is none as of 2026-10-14. A tenant choosing
  `LOCAL_ONLY` used to be served by Laya on infrastructure the operator runs; the
  owner retired that estate and `LOCAL_ONLY` is now refused at the settings
  boundary, so the only accepted mode is `OFF`. Laya was **never** a sub-processor
  and had no entry here — open weights on our own infrastructure, with no personal
  data leaving it — which is why its removal changes nothing in this register.
- **Vendor pages:** [API reference](https://docs.typesafe.ai/api) and
  [model list](https://docs.typesafe.ai/models), both re-verified 2026-10-08 by Step 6b.
  The verification corrected one row of the design document's vendor table: the model
  identifier is `jev-1.13.0`, not `jev-1.13`.
- **Codebase:** `src/app-layer/ai/identity-match/` holds the wire codec and
  `JevDecisionProvider`; the endpoint `https://api.typesafe.ai/v1/systemone` is a **code
  constant** so no configuration can redirect it.
  **`TYPESAFE_SUBPROCESSOR_ACTIVE` is `true`**, so `getDecisionProvider` returns a Jev
  provider for an `EXTERNAL` tenant *when `TYPESAFE_API_KEY` is also set*. Those are two
  separate acts and only the second moves data:
  - the flag is a code constant, changed by a reviewed pull request. On its own it is
    **inert** — with no key present the factory falls through to the local provider
    (`src/app-layer/ai/identity-match/index.ts:112-117`), so merging the flip sends
    nothing anywhere. What it does do is permit a tenant admin to select `EXTERNAL`,
    which `tenant-security-settings.ts:463` refuses while the flag is false.
  - `TYPESAFE_API_KEY` is deployment configuration, read once at startup through the
    validated `env` object. **Setting that key on the host is the act that starts the
    transfer**, and it needs a restart to take effect.

  Pinned by `tests/guards/ai-residency-enforcement.test.ts` (the gate still precedes the
  external construction), `tests/unit/identity-match-provider-factory.test.ts` (the
  active-path behaviour, including that `OFF` and `LOCAL_ONLY` stay local with the key
  present) and `tests/guardrails/sub-processor-record-agrees-with-code.test.ts` (this
  entry agrees with the constants).

**Policy progress**

| Step | State |
|------|-------|
| 1 — engineering proposes (this entry) | **Complete** — merged 2026-10-08 in #3246 |
| 2 — compliance / legal review | **Never performed** — waived 2026-10-11, then MOOT from 2026-10-14 |
| 3 — customer notice (30 days) | **Issued 2026-10-14**, window would have closed 2026-11-13; MOOT from 2026-10-14 |
| 4 — activation | **Reversed** — active 2026-10-11, **withdrawn 2026-10-14** |

- **Notice sent:** a notice was issued to the public list on 2026-10-14
  ([`docs/notices/2026-10-13-typesafe-ai-sub-processor.md`](./notices/2026-10-13-typesafe-ai-sub-processor.md)),
  and the processor was withdrawn the same day. The notice is superseded rather than
  completed: it announced a processor that no longer receives data. No customer was emailed,
  because there were no customer tenants to email — the eleven rows in production are the
  owner's own and test fixtures.
- **Objection window closes:** not applicable — no notice was sent, so no window ran.

**Activation waiver — 2026-10-11**

Activation was authorised by the repository owner on 2026-10-11 with steps 2 and 3
deliberately not performed. Recorded here because the alternative is a register reading
"pending" next to a live transfer, which is the one state that would mislead a reader who
trusted this document.

What specifically did not happen, so nobody has to reconstruct it later:

- **Step 2 (review).** `docs/sub-processor-change-policy.md` requires a compliance/legal
  review before activation. #3246 — the pull request that added this entry — merged with
  **zero reviews** and all four of its legal checkboxes unticked. Four sections of
  `docs/data-processing-agreement-template.md` are marked `[LEGAL REVIEW REQUIRED]` and
  no legal or compliance function is named anywhere in this repository
  (`docs/change-management-policy.md` records that as an open policy question).
  Of the four confirmations step 2 calls for, three are clerical and checkable from the
  signed DPA; the fourth — whether the SCCs plus a transfer impact assessment are an
  adequate basis given the vendor holds no DPF certification — requires legal competence
  that nobody in this repository has been identified as holding. **None of the four were
  recorded.**
- **Step 3 (notice).** The policy promises customers 30 days' notice before a new
  sub-processor begins processing. The notice was never sent and no window ever started.
  This register previously read "Notice sent: pending", which was accurate at the time
  and would have become false the moment the flag flipped.

**What a customer asking "were we notified?" should be told:** no. There is no evidence of
notice either way, because no notice was issued. That is an absence, not a denial, and it
is recorded here rather than inferred from a silent register.

**A notice was ISSUED on 2026-10-14** —
[`docs/notices/2026-10-13-typesafe-ai-sub-processor.md`](./notices/2026-10-13-typesafe-ai-sub-processor.md).
Posted to this public list; the objection window closes **2026-11-13**.

**The email leg was not performed, because there were no customers to email.**
The policy's email requirement protects the objection right of an EXISTING
customer whose data is about to reach a new processor, and on 2026-10-14 the
deployment had no live customer tenants — the eleven rows in production are the
owner's own and test fixtures. So the window runs against this public list
alone. That is recorded rather than smoothed over: "emailed every customer" and
"there were no customers" are different postures and only one is true. A
customer onboarded after that date receives this list as it then stands, which
is the ordinary path and not a notice event.

So the answer above changes on 2026-11-13, not before: step 3 is **performed in
part** from 2026-10-14, and complete once the window closes with no sustained
objection. Step 2 remains **not performed**.

**Zero retention** remains stated as "required in the signed DPA" above. That requirement
has **not** been confirmed against an executed DPA in this repository — no signed DPA is
held here, only the template. Treat the retention row as the commitment sought, not as a
commitment verified.

## SaaS mode vs. self-hosted

- **Stripe** applies only in SaaS mode (`STRIPE_SECRET_KEY` set); self-hosted deployments resolve every tenant to ENTERPRISE and never call Stripe — see [`docs/billing.md`](./billing.md).
- **AWS** services are present whenever the operator deploys on AWS (the reference architecture). A non-AWS operator substitutes equivalents and records them here.
- **OpenRouter, GitHub, SharePoint** are off unless explicitly enabled.

See also: [`SECURITY.md`](../SECURITY.md), [`docs/encryption-data-protection.md`](./encryption-data-protection.md) (the technical "how data is protected"), and [`docs/data-processing-agreement-template.md`](./data-processing-agreement-template.md).


> The `identity` directory under `integrations/providers/` is **not a provider
> at all** — it holds the shared primitives (`NormalizedIdentityAccount`, the
> per-account check evaluation) that Okta, Google Workspace and Entra ID each
> reuse. It contains no client, calls no external service, and appears here
> only because it sits alongside the real providers on disk. It is **not** a
> sub-processor.

> The `personnel` integration provider is **internal** — it evaluates the
> employee roster against already-connected identity accounts (offboarded
> access, onboarding SLA, manager coverage). It calls no external service, so
> it is **not** a sub-processor.


> The `device` integration provider is **internal** — it evaluates the
> device inventory (encryption, screen lock, antivirus, password manager). It
> calls no external service, so it is **not** a sub-processor. (A future MDM
> connector — Jamf / Intune — would be added here as a real sub-processor.)


> The `training` integration provider is **internal** — it evaluates
> training-assignment completion + background-check status from data entered
> manually or via a future KnowBe4 / Certn connector. It calls no external
> service today, so it is **not** a sub-processor.
