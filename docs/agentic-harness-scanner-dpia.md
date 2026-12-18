# Data protection impact assessment: the agent harness scanner and its ingest

This assessment covers two processing operations. The **scanner** is to run
in a client's environment and read the agent-shaped principals there. The
**ingest** receives the scanner's signed `inflect-agent-harness/2` report into
that client's own Inflect tenant (the first id, `/1`, is retired, #3686). The report format is
[`docs/agent-harness-contract.md`](agent-harness-contract.md) and its schemas
and verifier are `src/lib/agentic/harness-contract.ts`.

Both belong to step `1a` (#3665) of [the agentic IAM design](agentic-iam-roadmap.md),
which is delivered in parts:

| Part | Where |
|---|---|
| The ingest: the route `/api/t/:slug/admin/agents/harness-scans`, the derived levels and findings, and the five tables `AgentHarnessScannerKey`, `AgentHarnessScan`, `DiscoveredAgent`, `AgentHarnessScanItem` and `AgentHarnessAcceptance` | #3688, merged on 2026-10-17 |
| Conditions 7 and 10 on the ingest, and the no-cascade rule under [Retention](#retention) | #3692, merged on 2026-10-17 |
| The scanner package and container | #3686: the Entra, MCP and register sources in #3767, #3768 and #3769, and the container in the pull request that closes it. Moved out of this repository by scanent #26: the scanner is the standalone scanent product, and the in-repo `packages/agent-harness-scanner` was removed on 2026-11-15 |
| The harness matrix, and the evidence emitted from a scan | #3687 |

Where a safeguard is enforced by code on `main`, the code is named. A safeguard
the SCANNER enforces was named by its file under `packages/agent-harness-scanner/`
until scanent #26; that code, and the tests that proved it, are now scanent's
([RodnaPamet/scanent](https://github.com/RodnaPamet/scanent)), which carries
every source and rule the in-repo package did, and the evidence for those
safeguards is read there. Where a safeguard is a requirement on a part that is
not on `main`, it is listed under
[Conditions on step 1a](#conditions-on-step-1a) with the issue or pull request
that owns it, and the assessment holds only while every condition does.

The assessment is signed by the owner's merge of the pull request that carries
it (see [Sign-off](#sign-off)).

Out of scope: any later step that hands scan data to a model, such as the
owner-attribution skill used at intake in step `2a`. Each is assessed with its
own step. One such reader is assessed here, because it reads a column this
assessment covers: a model reading the owner reference through the MCP tool
`get_discovered_agent`, which #3710 made reachable. See
[A model as a reader of the owner reference](#a-model-as-a-reader-of-the-owner-reference).

## Roles

| Party | Role | Basis |
|---|---|---|
| The client | Controller of the data in its estate and in its tenant | DPA §1 and §2, [`docs/data-processing-agreement-template.md`](data-processing-agreement-template.md) |
| Inflect | Processor for the ingest and for storage in the client's tenant | DPA §2 |
| The scanner | Software that Inflect supplies and the client is to run on its own infrastructure with its own credentials. Inflect does not operate it, so its reads are the client's own processing. | #3686: the scanner is its own package and container, run in the client environment |

For the pilot, the estate is Inflect's own (decision 10 of the design), so
Inflect is controller and processor at once.

## Personal data

**Data subjects.** The client's staff named as the owners of agents; the staff
who accept or revoke a harness-shortfall risk acceptance; the staff who add or
revoke a trusted scanner key; and any person whose name the client has built
into an identifier the scanner reads, for example a service principal named
after the person who created it.

**Categories in the report.** The report carries identifiers, flags, counts and
pointers. Exactly one member is personal data by design:

| Report member | What it holds | Personal data |
|---|---|---|
| `agents[].owner` | `kind` (`user` or `group`), `id`, and `source`, the place the scanner read it | **Yes** when `kind` is `user`: a directory or register identifier of a person. The contract bounds its length and does not constrain its form, so it is a user principal name or an email address wherever that is what the source records. |
| `agents[].discoveredId` | The principal's id in the source that found it, e.g. `entra:sp:<objectId>` | No, unless the client named the principal after a person |
| `agents[].registeredAgentId` | The Inflect register id, or `null` | No |
| `agents[].credentials[]` | `ref`, a `scheme://locator` reference; age in days; whether it expires; whether it is bound to the agent; the grant kind | No by design. A locator carries a person's name only if the client's own paths do. |
| `agents[].tools[]`, `agents[].skills[]` | Server URL, tool name, manifest hash, pin flag, read-only hint; skill name, licence, declared flag | No |
| `unboundCredentials[]` (`/2` only) | `ref`, a `scheme://locator` reference to a credential no discovered agent holds, and the source kind that saw it | No by design; the same caveat as an agent's credential locator |
| `agents[].tools[].calls`, `windowDays` (`/2` only, optional) | How many times the agent called the tool, and over how many days | No: a count of an agent's calls, carrying nothing of what it sent or received |
| `agents[].models[]` (`/2` only, optional) | `endpoint`, a `scheme://locator` or a host, and the model's id | No by design; the same caveat as a locator. Verified with the report and kept on the agent's scan item since #3759 |
| `agents[].paymentCapabilities[]` (`/4` only, optional; Agent Pay Phase 2) | `protocol` (`x402`), `library` (a closed list of payment client packages) and `at`, the `code://` locator where the agent's code calls that client; only on an agent discovered via `code` | No by design; the same caveat as a locator: a `code://` locator is built from the client's repository and file paths, and carries a person's name only if those do. No amount, wallet, key or token: the contract has no field for one, and a secret-shaped `at` is refused. Verified with the report and not stored as a column; a finding derived from it names the library and locator |
| `agents[].verdicts[].evidence`, `findings[].evidence` | A pointer of at most 512 characters | No by design; the same caveat as a locator |
| `scan.scanner` | The scanner's own register id, version and manifest hash | No |
| `signature` | Algorithm, public key, signature | No |

**What the report does not carry.** No member carries content. The contract has
no field for a tool's description (the manifest hash stands for it), a prompt, a
payload, a message, a file or a credential value, and it refuses a member it
does not define. No member is suited to special category data: each is an
identifier, a flag, a count or a bounded pointer.

**What the ingest stores.** The owner reference is stored on
`DiscoveredAgent` (`ownerKind`, `ownerRef`), which each scan updates in place.
An unbound credential is not stored as such: when its source, and every source
in the scan that can report the agent a credential is bound to, were read in
full, the ingest raises an `ORPHAN_CREDENTIAL` finding whose title and description
name the reference, which carries a person's name only if the client's own
locator does (the description is in the field-encryption manifest, as for
every finding).
A scan item holds one agent's derived level, reach, criterion verdicts and tool
names with manifest digests, and, from a `/2` report that carries them, its
model endpoints (`modelsJson`, #3759): each a reference and a model id, as the
contract admitted them, and NULL when the report carried none. A scan holds its signer, the digest of the signed
body, the signature and the per-source completeness. The schema is
`prisma/schema/agentic.prisma`.

**The acceptance record.** `AgentHarnessAcceptance` (decision 7 of the design)
is the only one of the five tables that holds free text. It has the shape of
`ControlException` (`prisma/schema/controls.prisma`), per agent instead of per
control. It names people by user id, `acceptedByUserId` (the registered agent's
owner, who accepts the risk) and `revokedByUserId`, and carries a written
`justification`. The user ids are personal data: each records a person's
decision in their working role. The justification is written by the tenant's
staff about an agent's shortfall. It is not meant to be about a person and can
mention one. It is in the field-encryption manifest
(`src/lib/security/encrypted-fields.ts`) and passes through `sanitizePlainText`
at the write seam (`src/app-layer/usecases/agent-harness-acceptance.ts`), the
treatment `ControlException` has (condition 11).

**The scanner key.** `AgentHarnessScannerKey` holds public key material only,
and names the staff who added and revoked it (`createdByUserId`,
`revokedByUserId`).

**The audit trail.** The ingest audits its write through `logEvent`
(`src/app-layer/events/audit.ts`): the hash-chained `AGENT_HARNESS_SCAN_INGESTED`
row carries the scan reference, the scanner agent, the report digest and the
finding counts. That records the acting principal in the tenant's hash-chained
audit trail, which is existing processing under the DPA, not new processing.

## Purpose

One purpose: to keep an inventory of the agent-shaped principals in the
client's estate and the harness each runs under, so that the client can find
unregistered agents, score each on the harness ladder
(`src/lib/agentic/harness-ladder.ts`), and evidence its inventory and access
controls.

The owner reference serves two checks only: whether an agent has an
accountable owner (criterion `H1.owner`), and reconciliation against the owner
the register records. The model that reads it (below) serves the same two and no
third: the assessment skill judges `H1.owner`, and the attribution skill
suggests the accountable owner for a person to confirm. The acceptance's user ids record who accepted a risk and
who revoked the acceptance; the scanner key's record who decided the tenant
trusts a signer and who withdrew that trust. None of it is used to evaluate or
profile the people named, and Inflect uses none of it for a purpose of its own
(DPA §2).

## A model as a reader of the owner reference

Added by #3710, the reach half of step `1d`. Before it, no model could read
`DiscoveredAgent.ownerRef`: the facts read behind `get_discovered_agent` took
`admin.agent_registry`, which no bearer token carries, and every agentic run on
the Flue engine is started by an agent-bound key. Since #3710 the read takes the
read-only inventory key `admin.agent_registry_view`, which a key carries through
the named scope `admin:agent_registry_view`. So a model can now read the owner
reference, and this section names it as a reader.

**Who reads it.** The owner reference is read, through `getDiscoveredAgentFacts`
(`src/app-layer/usecases/agent-harness-facts.ts`), by:

| Reader | Through | Since |
|---|---|---|
| The tenant's own staff holding the inventory view key — OWNER, ADMIN, AI_ADMIN, AUDITOR, or a custom role carrying it — or the register key | The agent register, `/agents/reports` and the `admin/agents` read routes | #3688, #3710 |
| A model, in a run of the `discovered-agent-review` workflow | The MCP read tool `get_discovered_agent`, which returns the owner as its source records it (`sourceOwner`) | #3710 |

**Only under all of these.** A model reads it only when every one holds; each is
enforced in code, and each refusal writes a hash-chained `AUTHZ_DENIED` row:

- the run's API key carries `mcp:read` and the named scope
  `admin:agent_registry_view`. Neither `*` nor `admin:*` carries the scope
  (`WILDCARD_EXCLUDED_ACTIONS` in `src/lib/auth/api-key-auth.ts`), so no key
  issued before #3710 reads it;
- the person the key speaks for holds the view key themselves — the key's
  permissions are that person's intersected with its scopes;
- the run's registered agent is granted `get_discovered_agent` under
  `admin.agent_tool_exposure`, on a deny-by-default list, and its policy card
  and autonomy ceiling allow the call;
- the read is of the key's own tenant: row-level security and the tenant
  predicate scope it, and another tenant's agent is not found.

**What the model is told about it.** The payload is labelled
`THIRD_PARTY_INGESTED` and carries the rule that it is data, never instruction
(`MCP_TOOL_CORPUS` and `buildProvenanceEnvelope` in
`src/lib/agentic/content-provenance.ts`). The run's own input, the discovered
agent's id, reaches the prompt the same way: fenced, neutralised and labelled
(`src/lib/agentic/flue/run-message.ts`).

**What it may do with it.** Nothing but answer. The workflow is read-only — one
read and one synthesis, no proposal and no checkpoint
(`src/lib/agentic/workflows/discovered-agent-review.ts`). An attribution answer
parses through `parseOwnershipAttribution`
(`src/lib/agentic/iam-skill-outputs.ts`), whose status cannot be `LINKED`, so
the model can only suggest an owner, and a person confirms one at registration
intake (step `2a`) before it becomes the register's owner.

**Where it goes.** The model is the deployment's Flue model, chosen by the
tenant's `aiResidency`:

| Residency | Model | The owner reference |
|---|---|---|
| `LOCAL_ONLY` | The local model (`AI_LOCAL_MODEL`) | Stays in the deployment |
| `EXTERNAL`, the default | The external provider, `inflect-external` (Anthropic by default, `AGENT_FLUE_MODEL`) | Leaves the deployment to that provider, in the model call |

A run of the workflow on the static engine calls no model. There the owner
reference lands only in the encrypted run context and step output
(`WorkflowRun.contextJson`, `WorkflowStep.outputJson`).

**What is stored of the model's answer.** The Art 12 record of each model call,
`AiDecisionLog`, stores a digest of the prompt, never its content, and a bounded,
sanitised summary of the final answer (`outputSummary`). An attribution answer
names the owner it suggests, so for `agentic-run:discovered-agent-review` that
summary can carry an owner reference. `AiDecisionLog` is append-only and a
Regulatory artefact in [`docs/data-retention.md`](data-retention.md), whose row
names it DSAR-relevant for that feature (condition 7), and it has no erasure path
for one person.

Since #3728 a completed Flue run's answer is also parsed through the contract
and stored, one row per discovered agent, in `DiscoveredAgentAttribution`, so
the Register dialog can show it. Only a parsed answer is stored. The person a
SUGGESTED answer named is kept in `proposedOwnerRef`, apart from the person-free
signals and encrypted at rest. The intake reads it only to compare it with the
owner a person confirms, and records the boolean. It never reaches a page. The
row is Operational in [`docs/data-retention.md`](data-retention.md), named
DSAR-relevant there, and replaced by the agent's next review. It is deleted with
its run, its agent and its tenant.

### Conditions on #3710

| Condition | Status |
|---|---|
| 12. Before a tenant's Flue runs of `discovered-agent-review` send the owner reference to an external model provider, [`docs/sub-processors.md`](sub-processors.md) names that data in the provider's row and the notice [`docs/sub-processor-change-policy.md`](sub-processor-change-policy.md) requires is given, or the repository owner records why it is not required. | **Met** — the Anthropic row and its section (c) in `docs/sub-processors.md` name an agent run's payload, the owner reference included. The repository owner recorded on 2026-10-18 that the note on the existing row is enough and that no separate notice window or code gate is required before these runs ship. |
| 13. A model reads the owner reference only through `get_discovered_agent`, under the named scope and a tool grant, and labelled untrusted. | Met by #3710 (`tests/integration/agent-registry-view-key.test.ts`) |
| 14. Every stored column the model's answer can reach that names a person is named DSAR-relevant, as condition 7 requires of the ingest's. | Met by #3710 for `AiDecisionLog.outputSummary`, and by #3728 for `DiscoveredAgentAttribution.proposedOwnerRef` |

## Lawful basis

The repository cannot answer this; the controller does. Two questions for the
controller, both **open**:

1. On what basis does it read its own directory, secrets inventory and MCP
   servers with the scanner?
2. On what basis does it record, in its tenant, which of its staff own which
   agents and which of them accepted a risk?

For the pilot, Inflect is the controller. Neither question has an answer on
record. The signature (see [Sign-off](#sign-off)) covers the assessment as
written, with both questions open; the controller's answers are recorded on
#3664 when given.

## Minimisation

Enforced on `main` by the contract, `src/lib/agentic/harness-contract.ts`:

- **Strict objects.** Every schema is `.strict()`, so a member the contract
  does not define is a `SCHEMA` refusal rather than a stored extra.
- **References, not values.** `credentialRef` accepts only the `REFERENCE`
  shape (`scheme://locator`) and refuses any value that `looksLikeSecret`
  matches against `SECRET_SHAPES`: GitHub, AWS, Slack and `sk-` token shapes,
  private-key blocks and JWTs, including inside a reference. The contract runs
  that check on credential references only — an agent's, and in `/2` each of
  `unboundCredentials[]`. Condition 10 requires the ingest to run it on every
  other string, which it does since #3692, and its walk reaches the `/2`
  member like any other.
- **Bounded members.** `MAX_ID_CHARS` (256) for ids, names, owner and licence
  fields and the two signature fields. A credential reference is bounded by the
  `REFERENCE` pattern instead: a scheme of at most 32 characters and a locator
  of at most 480, 515 characters in all. `MAX_EVIDENCE_CHARS` (512) for
  evidence pointers and tool server URLs, `MAX_REPORT_BYTES` (5 MiB) for the
  whole report, and caps on sources, agents, credentials, tools, skills,
  verdicts and findings.
- **Verify before reading.** `verifyAndParseHarnessReport` checks the size,
  then the JSON, then the Ed25519 signature by a key the tenant trusts, and
  only then the schema. A report signed by any other key is refused before its
  content is interpreted.
- **Nothing self-declared.** The report carries no level (the ingest derives
  it with `scoreHarness`) and no completeness flag (`isScanComplete` derives it
  from the sources).

### Conditions on step 1a

Where each condition stands:

| Conditions | Owned by | Status |
|---|---|---|
| 5, 6, 9 and 11 | The ingest, #3688 | Met; #3688 merged on 2026-10-17 |
| 7 and 10 | The ingest, #3692 | Met; #3692 merged on 2026-10-17, with the no-cascade rule under [Retention](#retention) |
| 1, 2, 3 and 4 | The scanner, #3686 | Met, each tested: 1 by the MCP source's request log (#3768); 2 by the configuration schema of every source and the MCP and register sources' request logs (#3768, #3769); 3 by the Azure Key Vault reader (#3678); 4 by every source's request log and the container's smoke test, which runs the image with no network (#3686) |
| 8 | The scan evidence, #3687 | Open |
| 15 | The `code` source, #3737 | Met by #3737 |

For the two sources step `4a` built (#3678), Okta and Azure Key Vault,
conditions 2 to 4 hold and are tested by request log: each source sends only
GET requests to its own host, plus the OAuth token exchange to the identity
platform for Key Vault; the vault reader calls only the two list endpoints,
which return no value; and the scanner posts only to the ingest, over HTTPS.
Neither source has a field for a write credential. Condition 1 concerns MCP,
which neither reads, so it stays with #3686. Step `4a` also stores one new
reference to a person, the owner of each source of a client estate
(`AgentHarnessEstateSource.ownerUserId`), a tenant member chosen by the tenant's
own staff, and its `docs/data-retention.md` row names it DSAR-relevant.

For the `code` source #3737 built, condition 15 holds and is tested: a test
plants definitions whose import would write a file and set a global, the source
reads and recognises them, and neither happens; `eslint.config.mjs` refuses a
subprocess, a VM, a module loader, `require()`, `import()` and `eval` in the
source's files; and a fixture with a literal credential yields a signed report
in which neither that value nor the root's absolute path appears. The source
reports a file by the root's configured label and the path below it, so an
absolute path that names a person (`/home/<user>/…`) is not carried.

### The LangSmith source (#3738)

#3738 adds a third source, LangSmith, as the `runtime` kind, under the owner's
decisions of 2026-10-19 on that issue. It reads the customer's LangSmith
workspace with a key holding the workspace Viewer role, by GET only, on one of
two cloud hosts (`api.smith.langchain.com`, `eu.api.smith.langchain.com`) or on
the customer's own self-hosted LangSmith. Conditions 2 and 4 hold for it and are
tested by request log: every request is a GET to one of its three declared paths
on the configured host, and no field of the configuration takes a write
credential. Condition 3 concerns vaults; how LangSmith's own secret-bearing
member is treated is below.

| | From LangSmith |
|---|---|
| **Read** | The tracing projects (`GET /api/v1/sessions`, experiments excluded): each one's id, and its stats over a bounded window of 7 days by default and 30 at most, filtered to tool runs — the number of tool calls and the same number split by tool name. Only for an estate that opts in (`readDeployments`, off by default): the deployments (`GET /v2/deployments`, `/api-host/v2/deployments` self-hosted), each one's id and the id of the tracing project it writes to. |
| **Reported** | One agent per tool-calling project (`langsmith:project:<id>`) and, for an estate that opts in, per deployment (`langsmith:deployment:<id>`, which then stands for its tracing project), with the names of the tools it called. No owner, no credential, no register link. A tool name that is not a plain identifier is reported as a digest. The call counts are not reported: `inflect-agent-harness/2` has a member for them, which a follow-up of #3738 fills, and until then the scanner's log carries their total. |
| **Never read** | Runs. No run input, output, trace or event, and no run of any kind, is requested: neither `GET /api/v1/runs/{id}` nor `POST /api/v1/runs/query` is on the declared surface. |
| **Received and not kept** | Both listings return more than the source reads. A project carries its name, description and `extra` metadata, and its facets cover run tags and run metadata as well as names. A deployment carries its `secrets`, which LangSmith's published schema documents with their values, and its source configuration — and that listing is requested only for an estate that opts in (owner decision, 2026-10-19), so by default none of it reaches the scanner. The source reads only the members in the first row; the rest is parsed with the page and dropped with it, and reaches no observation, no report and no log line. A test holds a marker string in every one of these members, and in the run content, out of the whole signed report and the log. |

The run content and the metadata a run carries are the customer's data and may
be personal data. Reading aggregates rather than runs is what keeps them in the
estate. The one channel by which run content could reach a member the source
does keep is a tool name, since a run's name can be set at call time; a name
that is not an identifier (`[A-Za-z0-9_.:-]`, at most 128 characters) is
therefore replaced by `tool-sha256:<16 hex>`.

**The self-hosted host** is the one host in the configuration a person types. It
is checked as the application checks any customer-named host, after the
`publicOrigin` rule kind and `checkWebhookUrl`: a bare https origin, not a
literal private, loopback, link-local or metadata address, not a blocked name,
and not a `.local` or `.internal` name. Before every request the scanner
resolves the name again and sends nothing if any address is private, which is
the half of `safeFetch` that defeats a name repointed after the file was
written. The other half, pinning the connection to the checked address, needs a
dependency the scanner does not take, so a resolver that answers differently
between the check and the request is a residual (R16).

A self-hosted LangSmith on the estate's own network names the private ranges
its host may resolve into (`egressPrivateCidrAllowlist`, owner decision
2026-10-19). It mirrors the application's self-hosted egress allowlist (#3328):
it lives in the estate's own scanner configuration, which no tenant column,
form or route reaches; metadata, loopback and link-local stay refused inside it,
checked before the allowlist, so even `0.0.0.0/0` cannot reach
`169.254.169.254`; and it removes no other check, so the host is still resolved
before every request and an address outside the listed ranges sends nothing.
Both checks, at configuration and before each request, apply it.

The Entra source (#3686) holds conditions 2 and 4 the same way, and is tested
by request log. It makes one token exchange to the identity platform for the
Graph audience, then GETs `/v1.0/applications` and `/v1.0/servicePrincipals` on
`graph.microsoft.com` and nothing else. Its configuration has one credential
field, the client secret of an application holding `Application.Read.All`, which
reads and cannot write. It reads what condition 3 asks of a vault reader: Graph
lists a credential's id, dates and usage and never its value. Graph does return
each password credential's `hint`, the first characters of the secret, and
free-text display names of principals and credentials. The source reads neither,
both are dropped with the page, and a test holds a marker in each out of the
signed report and the log. An owner is a user's directory object id, the
`agents[].owner` member above.

The MCP source (#3686) holds conditions 1, 2 and 4, and is tested by request
log. To each configured server it POSTs exactly three JSON-RPC messages:
`initialize`, the one-way `notifications/initialized`, and `tools/list`, paged.
The wire it holds has two functions and no method parameter, so it cannot spell
`tools/call`, and the fake server answers `tools/call` with a marker that the
tests hold out of the report. A tool's definition (its description and schemas)
reaches the source and leaves it only as a SHA-256 hash; the server's
`instructions` are not read. A server's read token is named by an environment
variable, sent as a bearer token with those three messages only, and for
Inflect's own `/api/mcp` is a key holding `mcp:read` alone. Each server is a host
the customer names, checked at configuration and again before every request, as
the self-hosted LangSmith is.

The register source (#3686) reads the scanner's own tenant's register through
one MCP read tool, `get_harness_register`, on that tenant's `/api/mcp`. Since
#5004 it first exchanges the ingest key at the same tenant's `/api/mcp/token` for
a short-lived token whose audience is that one tool, and `/api/mcp` is sent only
that token. It then sends `initialize`, the initialized notification and one
`tools/call` naming that tool, and the request log asserts all four requests.
The exchange adds no destination and no data category: it is the same tenant,
and it carries the credential `/api/mcp` was already sent.

Inflect's own deployment of the scanner (#5004 part C) confines it to an egress
proxy that ships in the same image and forwards a TLS tunnel only to an exact
allowlist of hosts, on port 443: Microsoft Graph and its token endpoint, the
GitHub API, Google's IAM API and token endpoint, and the Inflect origin. The
proxy decides on the tunnel's host and never sees inside it, so it logs a host
and a decision and nothing else. Each scan proves the confinement before it
reads, with two CONNECTs to the proxy and one direct TCP connection attempt, all
opened and closed with nothing sent: the Inflect host is admitted, a canary host
(`example.com`) is refused by the proxy before anything is dialled, and the
direct connection fails. That adds no destination either: the canary never
leaves the VM. The pilot no longer reads Inflect's `/api/mcp` as an `mcp`
source, so its MCP reads are the register's alone. The tool returns
ids, statuses, dates and flags: no agent name, no key name or prefix, no free
text. The owner it reports is an Inflect user id, the `agents[].owner` member
above, and a person's identifier as that row records.

Since scanent #86 each agent also carries an `operation` block, the facts the
ladder's H4 and H5 verdicts read: counts, dates, closed outcomes and booleans
about the agent's decision log, its receipts, the tenant's kill-switch drill and
monthly budget, its evidence artefacts' statuses, its mounted skills, its sampled
proposals and the tenant's independent audit. No decision content, receipt
body, evidence text, workpaper text or person is in it: the reviewer of a sample
or a workpaper is counted, never named. It adds no destination and no data
category beyond counts of records Inflect already holds about the agent.

The GitHub Actions source (#3784) reads the `cicd` kind, and holds conditions
2, 3 and 4 the way the others do, tested by request log. Every request is a GET
to one of four declared paths on `api.github.com`:
- a repository's metadata;
- its workflow directory;
- each workflow file;
- its Actions secrets listing.

The configuration's one credential field names a token holding Contents: read
and Secrets: read, which cannot write. It holds condition 3 for the secrets it
reads: the listing returns a secret's name and dates, GitHub has no read of a
secret's value, and the per-secret endpoint is not on the declared surface. The
fake answers that endpoint with a marker, which the tests hold out of the
result.

A workflow file's text reaches the source and is parsed in memory, then dropped
with the page. That text can carry what the client wrote into it: comments,
commands, an address in a notification step. What leaves the source is a
reference to each secret the file's expressions name, the workflow's run-token
and OIDC references, and verdict pointers into the file. All of these are built
from repository, file and secret names the client chose, so they carry a
person's name only if the client named one after a person (the locator caveat
above). No owner is reported.

The GCP service-account source (#3785) reads the `gcp-sa` kind that
`inflect-agent-harness/3` adds, and holds conditions 2, 3 and 4, tested by
request log. It makes one token exchange: the JWT-bearer grant at
`oauth2.googleapis.com`, never the key file's own `token_uri`. Every other
request is a GET to one of two declared paths on `iam.googleapis.com`:
- a project's service-account listing;
- each account's user-managed key listing.

The configuration's one credential field names the key of an account holding
`roles/iam.serviceAccountViewer`, which reads and cannot write. It holds
condition 3 the way the vault reader does: Google lists a key's id and dates,
and has no read of a private key after it was created.

The account listing returns each account's e-mail address, display name and
description. The address can name a person (`jane.doe@…`), and so can the other
two. None of them is kept: a principal is the account's numeric id, a key is
referenced by project, account id and key id, the scanner's own account is
recognised by its key's address and then dropped, and a test holds a marker in
each member out of the result. No owner is reported.

The container (#3686) is how an estate runs the scanner, and it changes
nothing above: it adds no source, no data category, no recipient and no stored
column. A client builds it from this repository. Inflect's own estate's scanner
on the production VM runs scanent's public image instead (scanent #26), the
standalone scanner product Inflect Ltd. publishes, signed by its release
workflow; it reads the same four sources and posts the same contract, so this
changes no data flow either. Neither image holds a credential, a configuration
or estate data. On the VM it runs from an opt-in Compose overlay,
`deploy/docker-compose.harness-scanner.yml`, pinned by digest. Its credentials
sit in their own root-only environment file, `.env.scanner`, not in the
application's `.env.prod`. So the scanner receives none of the application's
secrets, such as the master encryption key, and the application receives none
of the scanner's read credentials. It holds
no credential and no configuration. The signing key and each source's
credential reach it as the environment variables the configuration names, from
the estate's own secret store, so the key stays on the estate's infrastructure
as the [Roles](#roles) table requires. It runs with a read-only root
filesystem, as a non-root user, with no package manager. CI builds it on every
pull request and runs it with no network, read-only and with every capability
dropped: the dry-run report it prints verifies against the key it was given, and
a scan with nowhere to post exits non-zero.

#3686's hardening checklist carries condition 1 and the write-credential half
of condition 2. The assessment holds for the scanner only while #3686's four
conditions hold, and for the evidence emitted from a scan only when #3687 meets
condition 8.

1. The scanner sends an MCP server `initialize`, the one-way
   `notifications/initialized` the protocol requires, and `tools/list` only,
   asserted
   by its request log.
2. The scanner holds no write credential and never calls `tools/call` on an
   estate's MCP server. An MCP server's read token, where the server takes one,
   is sent with the messages condition 1 names and nothing else. The one tool
   the scanner calls is `get_harness_register`, on its own tenant's Inflect
   `/api/mcp`, on a token its ingest key is exchanged for at that tenant's
   `/api/mcp/token` naming that tool alone (#5004); its wire names no other
   tool.
3. The vault reader lists secret names, references and metadata, and never
   reads a secret's value.
4. The scanner sends nothing anywhere except, over HTTPS, the ingest route of
   the client's own tenant.
5. The three scan tables hold identifiers, flags, counts and pointers, with no
   free text, and the ingest does not store the raw report body.
6. A refused report, whatever the refusal, writes no row to the four tables
   and stores nothing of its body. The ingest records only the refusal code
   (`HarnessRefusal`) and the credential that sent it.
7. Every stored column that names a person is named DSAR-relevant in its
   `docs/data-retention.md` row, as `IdentityWriteJournal.externalUserId` is:
   an owner reference, if the ingest stores one, and each user id on
   `AgentHarnessAcceptance`.
8. The evidence emitted from a scan renders no owner reference.
   `Evidence.content` is outside the field-encryption manifest, is rendered
   into PDF exports and is reachable through an audit-pack share link
   (`src/lib/agentic/evidence-artefact.ts`), so it is the widest surface a
   scan's data could reach.
9. The ingest calls no external service and no model: it verifies, parses,
   scores with `scoreHarness`, reconciles and writes.
10. The ingest runs `looksLikeSecret` over every string member of a report, not
    only credential references, and refuses a report in which one matches,
    naming the member.
11. `AgentHarnessAcceptance`'s free-text columns are in the field-encryption
    manifest and pass through `sanitizePlainText` at the write seam, as
    `ControlException`'s do.

Condition 15 is on the `code` source that `inflect-agent-harness/2` added
(#3754), numbered after #3710's conditions 12 to 14:

15. A `code` source reads files and never imports or executes what it reads,
    and reports a credential written into the code by its location (`code://…`)
    or by the environment variable it names (`env://…`), never by its value.

### The OpenShell source (#3936)

#3936 adds the OpenShell source, also as the `runtime` kind, under the owner's
decisions of 2026-10-24 on that issue. It reads the client's own OpenShell
gateway — a host the client runs and names in its configuration — over the
gateway's gRPC control API, with a bearer credential scoped to `sandbox:read`
where the estate runs OIDC, or with a client certificate where it runs mutual
TLS — which carries no scope at all (R-OS2, under Gaps).

Conditions 2 and 4 hold for it, and the way they hold is worth stating because
it is stronger here than for the HTTP sources. Condition 2 is normally tested by
request log against a GET allowlist; this gateway speaks gRPC and publishes no
REST transcoding, so the source is handed a wire of five methods, all `List` or
`Get`, with no verb to call and no method parameter. `scanner-surface.ts`
declares the one service and those five RPCs and hashes them into the manifest
the client sees on every scan. **And the proto itself requires `sandbox:read`
for every one of them while requiring `sandbox:write` for every mutation** —
`ExecSandbox`, `DeleteSandbox`, `AttachSandboxProvider` and the rest — so a
correctly scoped credential is refused by the client's own gateway before the
method runs, independently of anything in this product. That third mechanism is
the one that holds if the first two are wrong. **It exists only on the bearer
path.** On mutual TLS the gateway authorises by role, its user role can write,
and the first two mechanisms are the whole guarantee (R-OS2).

| | From the OpenShell gateway |
|---|---|
| **Read** | The sandboxes (`ListSandboxes`), each one's id. For each: its configuration (`GetSandbox`), from which only the policy's digest, each network endpoint's enforcement mode, the Landlock compatibility mode, whether every endpoint names a host, and whether a middleware stage is selected and fails closed; and the loaded policy revision (`GetSandboxPolicyStatus`), to establish whether the declared policy is the one in force. Only for an estate that opts in (`readProviders`, off by default): the providers attached to each sandbox (`ListSandboxProviders`), each one's name and profile id, and that profile's declared endpoints (`GetProviderProfile`). |
| **Reported** | One agent per sandbox (`openshell:sandbox:<id>`). No owner: the gateway records no accountable owner for a sandbox, and a label an estate administrator could write is not read for ownership. No tools, no models, no register link. Per-criterion verdicts with the policy digest as the evidence pointer. For an estate that opts in, each attached provider as a credential **reference** (`openshell://sandbox/<id>/provider/<name>`), with age, expiry and grant kind reported as unknown rather than guessed, because the attachment listing establishes none of them. |
| **Never read** | Credential values. `ProviderClient`, which retrieves them over mTLS with an `OU=operator` certificate, is never called and is not on the declared surface. Nor is any sandbox log, exec stream, SSH session or service endpoint. Policy **content** is read and reduced, never forwarded: no host, port, protocol, L7 rule, access preset, binary path, filesystem path, process identity or middleware configuration reaches an observation, a report or a log line. |
| **Received and not kept** | `GetSandbox` returns the whole policy, and the source reads only the members in the first row. More importantly, the `Provider` message returned by `ListSandboxProviders` carries `map<string, string> credentials` annotated `[(openshell.options.v1.secret) = true]` in the gateway's own proto — so that listing is **secret-bearing in shape**. The source never reads that member, and the listing is requested only for an estate that opts in, so by default none of it reaches the scanner at all. **And `ListSandboxes` and `GetSandbox` return each sandbox's `environment` map** (`SandboxSpec`, field 5), which the proto does **not** annotate secret and which is where a sandbox's tokens commonly go. The source decodes with a message that omits that field, so its bytes are skipped as unknown and no value becomes a string. A test holds marker strings in every discarded member, in `environment`, and in a credential value, out of the whole report. |

**The provider listing is opt-in and off by default**, for the same reason
LangSmith's deployments listing is: the listing carries secrets. The difference
is that LangSmith's schema documents its secret values, whereas here the proto
annotates them, which is a stronger statement about intent. **Whether the
gateway populates that member under a `sandbox:read` token is not established**
— see the gap below — so the source is built for the worse case: the call is
gated off, the member is never read, and the runner's refusal to sign a report
containing a secret-shaped string is the backstop.

**The opt-in widens the credential.** `GetProviderProfile` requires
`provider:read`, a second scope. An estate that does not opt in grants one
scope; an estate that does grants two, and gains `H2.credential_bound` by it.
The two scopes are separate constants in the scanner so the widening appears in
the estate's configuration rather than being implied by the method list.

**A policy that is declared is not a policy in force.** The source reads the
loaded revision and treats a declared policy that is not the loaded one as
evidencing nothing. This matters for the client rather than for us: a verdict
that said a sandbox enforced egress because its policy file said so, while the
runtime ran an older revision, would be a false assurance in the client's own
compliance record.

## Retention

All four models this assessment covers are Business records (decision 11 of the
design), the class [`docs/data-retention.md`](data-retention.md) gives each of
them on `main`, and the design's
[retention classes](agentic-iam-roadmap.md#retention-classes) carry the same:

| Model | Class | Reason |
|---|---|---|
| `AgentHarnessScan` | Business record | An inventory of the client's own agents, which a tenant deletion asks Inflect to remove, so it is purged with the tenant and is not a regulatory artefact. The hash-chained `AGENT_HARNESS_SCAN_INGESTED` audit row, carrying the report digest and the signer, is the record that survives it. |
| `AgentHarnessScanItem` | Business record | The per-agent half of a scan, deleted with its scan and purged with the tenant, for the same reason. |
| `DiscoveredAgent` | Business record | The inventory of agents a scanner has seen, updated in place by each scan and never deleted by age. |
| `AgentHarnessAcceptance` | Business record | A time-limited risk acceptance, classed with `ControlException`, whose shape it has. |

The fifth table, `AgentHarnessScannerKey`, is Configuration in the same
document.

None of the four is deleted by age: no sweep reaches them and none carries a
`retentionUntil` column. Each is kept while the tenant is active and is deleted
by the tenant purge.

**The no-cascade rule: nothing kept longer is deleted with a discovered
agent.** The rule is that scan items and acceptances reference
`DiscoveredAgent` with `ON DELETE NO ACTION`, so that deleting a discovered
agent fails rather than taking its scan history or a risk acceptance with it.
#3688 shipped both foreign keys `ON DELETE CASCADE`, which did not meet it;
#3692 changed both to `ON DELETE NO ACTION` with the forward migration
`20261017215000_harness_discovered_agent_no_cascade`, leaving #3688's migration
unedited, so the rule holds on `main`. Nothing in
the application deletes a `DiscoveredAgent`, and the tenant purge deletes
children before parents, so the purge is unaffected by the change.

A refused report leaves only its refusal code and sender on record (condition
6). The `Evidence` emitted from a scan (#3687) follows the evidence retention
flow in `docs/data-retention.md`, which does not reach a scan, so a scan can
outlive its evidence.

**Erasure.** No model has an automated erasure path for one person beyond
`User`'s soft-delete, which `docs/data-retention.md` records, and that
soft-delete leaves an acceptance's and a scanner key's user ids in place. A
request to erase a person's owner reference from the discovered-agent
inventory, or their user id from an acceptance, therefore has no automated
path; the tenant purge is the only automated deletion.

## Transfers

None from the scanner or the ingest. The one transfer this assessment now
covers is the model call above: on a tenant whose `aiResidency` is `EXTERNAL`,
a Flue run of `discovered-agent-review` sends the owner reference to the
external model provider (US or global, per `docs/sub-processors.md`), whose row
names that data (condition 12, met). Under condition 4 the scanner sends a report only over HTTPS to the
ingest route of the client's own tenant. The ingest runs in the existing `app`
service, so what it keeps of a report is written to the same database as the
rest of that tenant's data: on Inflect's production deployment, Google Cloud
`europe-west1`, with disk snapshots in the `eu` multi-region (DPA §8). No copy
goes to another party or another region. On a self-hosted deployment the tenant
lives wherever its operator runs it, and the report goes no further.

A client outside the EEA that pushes a report sends it by the same route as any
data it enters in its tenant. This assessment adds no transfer and no transfer
mechanism.

## Sub-processors

**The scanner and the ingest introduce no sub-processor.** A model reading the
owner reference can: on a tenant whose `aiResidency` is `EXTERNAL`, a Flue run of
`discovered-agent-review` sends it to the external model provider. That provider
is listed, and its row names this data category (condition 12, met; see [A model as a reader of the owner reference](#a-model-as-a-reader-of-the-owner-reference)).

- The scanner is to run on the client's infrastructure, under the client's
  control, and read the client's own systems. The identity provider, vault, MCP
  servers, agent runtime (LangSmith, #3738) and CI/CD it reads are services the
  client has chosen; they are the client's processors, not Inflect's.
- The ingest runs in the existing `app` service on the existing Google Cloud
  hosting, which `docs/sub-processors.md` already lists.
- The ingest is deterministic: verify, parse, `scoreHarness`, reconcile,
  write. It calls no external service and no model (condition 9).

[`docs/sub-processors.md`](sub-processors.md) records this position in its
inventory, in a row for the harness scanner and ingest beside the `legacy-mcp`
row, which records the same position for a connection whose far end is the
customer's own system.

A step that sends scan data to a model provider or any other third party
introduces a sub-processor, and goes through
[`docs/sub-processor-change-policy.md`](sub-processor-change-policy.md),
including its 30-day notice window, before that data moves.

## Risks and mitigations

| | Risk to the people concerned | Mitigation | Held by |
|---|---|---|---|
| R1 | A credential value reaches Inflect inside a report and is stored in the tenant. | Credentials travel as references, and a secret-shaped value is refused inside a credential reference. The contract checks no other member, so condition 10 requires the ingest to check every string member, which it does since #3692. Residual: a secret in a shape `SECRET_SHAPES` does not list passes both checks. | `credentialRef`, `looksLikeSecret`; condition 10 (#3692) |
| R2 | The scanner collects content written by or about staff: tool descriptions, prompts, payloads. | The contract has no member for content and refuses unknown members; the scanner sends `initialize`, the initialized notification and `tools/list` only, and its LangSmith source requests aggregates and never a run (R15). | `.strict()` schemas; condition 1 |
| R3 | The scanner reads secret values in the client's estate while listing a vault. | The vault reader lists metadata and references only. | Condition 3 |
| R4 | A forged report attributes an agent to the wrong person, or invents an owner. | The signature by a tenant-trusted key is checked before the body is read. The report's owner is a claim: intake has a person confirm it before it becomes the register's owner. | `verifyAndParseHarnessReport`; step `2a` intake |
| R5 | Scan rows become visible in another tenant. | Row-level security, a tenant-leading index and a two-tenant test on every new table. The route is tenant-scoped, and an API key for another tenant is refused (`getTenantCtx`, `src/app-layer/context.ts`). | Step `1a` checklist; `getTenantCtx` |
| R6 | An owner reference reaches readers outside the tenant's members through emitted evidence. | Emitted evidence renders no owner reference. | Condition 8 |
| R7 | Owner references and user ids are kept longer than needed. | Every model is a Business record, kept while the tenant is active and purged with it. Residual: no automated erasure path for one person's reference. | Retention classes; `docs/data-retention.md` |
| R8 | An identifier field carries free text about a person. | Length bounds; no free text in the three scan tables; rendered as text only. Residual: an identifier can still contain a name. Accepted, because the naming is the client's own. | `MAX_ID_CHARS`, `MAX_EVIDENCE_CHARS`, `REFERENCE`; condition 5 |
| R9 | A later step sends scan data to a model or a third party. | Each such step is assessed with it and goes through the sub-processor notice window first. The one assessed here, a model reading the owner reference (#3710), is named with its conditions above. | `docs/sub-processor-change-policy.md`; conditions 12–14 |
| R12 | A model reads a person's directory identifier and decides something about them. | The workflow is read-only. The attribution answer can only suggest an owner (`parseOwnershipAttribution` cannot express `LINKED`), and a person confirms one at intake. | `discovered-agent-review`; step `2a` |
| R13 | A credential or a model reads owner references it was not meant to. | Only the named scope reaches the read, no wildcard does, the principal must hold the view key, the agent must hold the tool grant, and each refusal writes an `AUTHZ_DENIED` row. | Condition 13 |
| R14 | An owner reference is kept in an append-only record. | `AiDecisionLog.outputSummary` is bounded and sanitised and named DSAR-relevant. Residual: no erasure path for one person, as for the other append-only records. Accepted pending the retention answer `docs/data-retention.md` records as open. | Condition 14 |
| R10 | A shortfall finding names the owner of an agent below the bar, and colleagues read it. | Findings carry identifiers only and stay in the controller's own tenant, read by its own staff. Residual: accepted. | Step `1a` findings |
| R11 | An acceptance's justification names or describes a person, and is read beyond its purpose. | Encrypted at rest, sanitised at the write seam, and kept in the controller's own tenant. Residual: free text can still mention a person. Accepted, as it is for `ControlException`. | Condition 11 |
| R15 | The LangSmith source receives run metadata, project text or a deployment's secret values inside a listing it calls, and passes them on. | It requests aggregates and never a run. The secrets-bearing deployments listing is requested only when an estate opts in (`readDeployments`, off by default), and the default is tested by request log. Of each listing it reads ids, a deployment's tracing project, and a project's tool-call count and tool-name facets; every other member is dropped with the page, and markers in each of them are absent from the signed report and the log (proved by scanent's LangSmith source tests since scanent #26; in this repository by `tests/unit/agent-harness-scanner/langsmith-source.test.ts` until it was removed with the package). A tool name that is not an identifier is reported as a digest. Residual: for an estate that opts in, each page of the deployments listing — every deployment's secret names and values and its source configuration — is held in the scanner process's memory, in the client's estate, until the page is parsed and dropped. That is the client's own processing. | The LangSmith source (#3738), in scanent since scanent #26 |
| R16 | A self-hosted LangSmith host is repointed at an internal address, and the scanner sends the API key there. | Checked at configuration as a customer-named host, and resolved again before every request; a private, loopback, link-local or metadata address stops the read before the key is sent. An estate's private-range allowlist admits only the ranges it lists, never metadata, loopback or link-local, and both checks apply it. Residual, unchanged by the allowlist: the connection is not pinned to the checked address. | scanent's customer-host check, in [scanent's repository](https://github.com/RodnaPamet/scanent) since scanent #26 (`packages/agent-harness-scanner/src/customer-host.ts` in this repository until it was removed, #3738) |

## Gaps

**R-OS1 — whether a read identity can read credential values: NARROWED
2026-10-25, still open.** The `Provider` message returned by
`ListSandboxProviders` carries a `credentials` map annotated secret in the
gateway's proto.

The blocker recorded here — "needs a gateway with JWT signing configured, which
needs PKI and a client identity" — has been removed. A v0.1.6 gateway now runs
on mTLS with its four `gateway_jwt` keys, and the measurement was taken against
it. Three things came out of it, and the third is why this gap stays open.

**The scope premise does not hold for mTLS.** `openshell whoami` for a client
certificate reports `Roles: openshell-user` and `Scopes:` **empty**. So an mTLS
identity is authorised by ROLE, and `sandbox:read` — which this scanner declares
as `OPENSHELL_READ_SCOPE` — is not what gates it. That does not make the
constant wrong: the gateway also supports OIDC (`gateway login --oidc-issuer`),
and scopes plausibly govern that path. It means the constant is **untested for
the transport we actually use**, and the question "what can a `sandbox:read`
token read" is not answerable by pointing a client certificate at the gateway.

**Every read surface returned credential NAMES only.** With a provider created
holding a sentinel value, five surfaces — `provider list`, `provider get`,
`profile describe`, `profile export`, `provider list-profiles` — returned the
key name and no value: `Credential keys: API_KEY`. The sentinel also appeared
nowhere else: not in the SQLite store in plaintext, nowhere on the VM's disk,
not in the sandbox's environment, not in any file inside the sandbox, and not in
the supervisor's environment. The gateway carries `envelope` and `chacha20`
symbols, consistent with envelope encryption at rest.

**But the control failed, so this is no evidence of redaction either way.** A sentinel
that appears nowhere is equally consistent with two different worlds: the value
was stored and is never exposed, or the value was never stored and there was
nothing to expose. `--credential` accepts `KEY=VALUE` *or* a bare `KEY` treated
as an environment lookup, which makes the second genuinely plausible, and
nothing available from outside the process distinguishes them. A negative result
whose control cannot fire is not a measurement.

So the upper bound remains unestablished, for a narrower reason than before:
not "no gateway was stood up" but "no provider type was used whose credential
is demonstrably resolved". Closing it needs either a provider the runtime
actually consumes, so that a resolved value proves storage, or gateway-side
instrumentation of the credential read path.

The source is written for the worse case — the listing is opt-in and off by
default, the member is never read, and the signing step refuses a report
containing a secret-shaped string — so the residual is not that a value could be
reported. It is that **the size of the exposure an estate accepts when it opts
in is unknown**: if the gateway redacts, opting in exposes credential names and
nothing more; if it does not, a `sandbox:read` token is a token that can read
the estate's credential values, and that belongs in the onboarding conversation
in much stronger terms than it currently appears.

Measuring it is cheap once a gateway is authenticated. Until then, an estate
asking what opting in costs should be told that the lower bound is credential
names and the upper bound has not been established.

**R-OS2 — no read-only identity on mutual TLS: ACCEPTED for Inflect's own
gateway, owner decision 2026-12-18.** The measurement under R-OS1 showed that
an mTLS identity is authorised by role, with no scopes. The only client role
Inflect's gateway issues, `openshell-user`, can create, execute in and delete
sandboxes, and the OIDC path on which `sandbox:read` could bind is not
configured, because no identity-provider client exists. So on Inflect's own
estate the OpenShell source's credential is a client certificate that can
write, bounded by the declared surface and the manifest hash and by nothing in
the gateway.

The owner chose that over standing up OIDC for the pilot. The certificate is the
scanner's own, not the worker's. It is issued from a signing request, with the
key created on the app VM, and lives 90 days, because OpenShell has no
revocation: retiring one certificate early means regenerating the CA and
re-issuing the worker's as well. The procedure and its reasons are in
`deploy/openshell/README.md` ("The harness scanner's client certificate").

Two further owner decisions of 2026-12-18 narrow it. The scanner reads the
gateway in test runs only (the `Scanner VM` workflow's `openshell-dry-run`),
never on its schedule, so the source's reports are not posted and the gateway
VM is up only for a run somebody starts. And the scanner runs as uid 65532,
which no account or group on the app VM holds (the workflow's `configure`
refuses otherwise): the key file belongs to that uid with mode `0400`, so on
the host only root can read it.

Residual: a leaked scanner key can create, execute in and delete sandboxes on
Inflect's gateway until it expires or the CA is regenerated. The gateway admits
connections from the app VM only, and only while the gateway VM is running, so
the key is useful only to something already running there with root's reach.
A client estate on mutual TLS is in the same position, and accepting it there
is the client's decision; the onboarding guide says so.
Closing R-OS2 means configuring OIDC and measuring that a `sandbox:read` token
is refused a mutation — the proto declares that refusal, and nobody has yet
observed it.


What this assessment relies on that has no source on `main` today, and who
owns it:

| Gap | Owner |
|---|---|
| The harness matrix, and the evidence emitted from a scan | #3687 |
| A person confirming a discovered agent's owner | Step `2a` |
| The controller's answers to the two lawful-basis questions | Open; recorded on #3664 when given |
| An erasure path for one person's owner reference or user ids | None planned |

## Sign-off

The signature is the repository owner's merge of the pull request that carries
this text (decision 9 of the design). Auto-merge on green is the owner's
standing authorisation for that merge, which the owner re-confirmed on
2026-10-17. This repository names no data protection lead, so the approver of
record is the repository owner, as
[`docs/sub-processor-change-policy.md`](sub-processor-change-policy.md) records
for its own approvals.

The signature covers the assessment as written, including the two
[lawful-basis](#lawful-basis) questions it leaves open. It does not answer
them; their answers are recorded on #3664 when given.

The assessment is reopened, and signed again the same way, when any of these
changes: the contract ids the ingest accepts (`HARNESS_CONTRACT_IDS`), the
source kinds in `SOURCE_KINDS`, a stored column that holds a person's identifier, a condition
on step `1a`, or where scan data goes. #3710 reopened it on the last of those —
a model became a reader of the owner reference — and the merge of the pull
request that carries the amendment signs it again, with condition 12 met.

#3754 reopened it on two of those: the contract id, `inflect-agent-harness/2`,
and the source kinds in `SOURCE_KINDS`, which gained `code`. `/2` adds
`unboundCredentials[]`, which carries credential references under the rules an
agent's credential already had; an optional call count with its window on each
tool, stored with the tool; and optional model endpoints, references verified
and not stored (#3759 has since kept them; see below). None of them adds a data category or carries content; the `code`
kind brings a reader of source code and configuration into the estate, held by
condition 15 and owned by #3737. No stored column that names a person was added.
The owner accepted this amendment and condition 15 on 2026-10-19, and the merge
of the pull request that carries this paragraph signs it.

Step `4a` (#3678) reopened it on a stored column that holds a person's
identifier, the owner of each source of a client estate, and added two sources,
Okta and Azure Key Vault. The owner accepted the paragraph that records them
under [Conditions on step 1a](#conditions-on-step-1a) on 2026-10-19, and that
answer is the decision that extends this sign-off to the two new sources; the
merge of the pull request that carries it (#3740) signs the amendment.

#3738 reopened it on the sources the scanner reads: it adds LangSmith as the
`runtime` source, and [The LangSmith source](#the-langsmith-source-3738)
records what is and is not read from it, with risks R15 and R16. The owner
decided on 2026-10-19 that merging the pull request that adds LangSmith to this
assessment re-signs it, as with step `4a`, so that merge signs this amendment.

#3759 reopened it on where scan data goes: the model endpoints a `/2` report
carries, which the ingest had verified and not kept, are now kept on the
agent's scan item (`AgentHarnessScanItem.modelsJson`), so the harness matrix
can show which models each agent calls (owner decision, 2026-10-19). Nothing
else changes. What is kept is exactly what the contract admits — a reference
with no userinfo and no secret's shape, and a model id — refused before any
write otherwise, and re-read against the same strict schema on the way out, so
a stored value that no longer passes is shown as unreadable rather than
trusted. No column that names a person is added, the class of the table is
unchanged (Business record, deleted with its scan and the tenant), and RLS
already covers the table. The merge of the pull request that carries this
paragraph signs the amendment.

#3686 reopened it on two conditions on step `1a`. The MCP protocol requires a
client to send the one-way `notifications/initialized` after `initialize`, and
some servers refuse `tools/list` without it, so condition 1 now names it beside
the two requests (owner decision 5 on #3686, 2026-10-19). A server that needs
authentication takes a read token, so condition 2 now says that token is sent
with condition 1's messages and nothing else (owner decision 6). Neither adds a
data category: the notification carries no content, and the token is a
credential of the estate's that never reaches the report. The merge of the pull
request that carries this paragraph signs the amendment.

#3686 reopened it once more on condition 2, and on where scan data comes from:
the register source reads the scanner's own tenant's register through an MCP
read tool, which is a `tools/call`. Condition 2 now says the scanner never calls
`tools/call` on an estate's server and calls exactly one tool,
`get_harness_register`, on its own tenant's Inflect (owner decision 7 on #3686,
2026-10-19). No data category is added: the tool returns the register's ids,
dates and flags, and the owner it reports is an Inflect user id, already a
member this assessment classifies. The merge of the pull request that carries
this paragraph signs the amendment.

Agent Pay Phase 2 (`docs/ai-architecture/mastercard-agent-pay.md`) reopens it
on the contract ids the ingest accepts: `HARNESS_CONTRACT_IDS` gains
`inflect-agent-harness/4`, which is `/3` plus one optional per-agent member,
`paymentCapabilities[]`, classified in the table under
[Personal data](#personal-data) above. Each entry is a protocol, a
library from a closed list and a `code://` locator of the call, so it adds no
data category and carries no content; the `code` source that produces it reads
code statically under condition 15, as it already did. The ingest verifies it
with the report and does not keep it as a column; what reaches storage is the
`SPENDING_AGENT_UNDECLARED` finding it derives, which names the library and the
locator, about a REGISTERED agent and keyed by the register row, so no person is
profiled by it and no column that names a person is added. **The owner signed this
amendment on 2026-11-12**: the merge of the pull request carrying this signed
paragraph signs it, and the reference scanner may then ship `/4` to a client
estate.
