# Onboarding a client estate to the harness scanner

How a tenant puts one client estate under the harness scanner: what to
register in Inflect, what to prepare in the estate, how to label the estate's
principals so the scanner can attribute them, and how the estate's schedule
health is judged. The scanner is scanent, the standalone scanner product
([RodnaPamet/scanent](https://github.com/RodnaPamet/scanent)), shipped as the
image `ghcr.io/rodnapamet/scanent`. Since scanent #26 it replaces Inflect's
in-repo copy, `packages/agent-harness-scanner` (#3678; its LangSmith source was
#3738), which carried the same sources and rules and was then removed. Sections
2 and 3 describe the scanner's sources and labels as that move left them;
scanent's repository is the scanner's own reference. The report the scanner
sends is specified in [`docs/agent-harness-contract.md`](agent-harness-contract.md).

An **estate** is one client environment that one scanner deployment covers: a
name, the registered scanner agent whose signed reports describe it, the
cadence a complete scan is expected at, and the sources it reads, each with a
named owner. A tenant may declare several. A scan belongs to the estate whose
scanner signed it, so each estate has a scanner of its own.

## 1. In Inflect

1. **Register the scanner** as an agent in the tenant's register. It is the
   principal that signs the estate's reports, so it has an accountable owner like
   any other agent.
2. **Trust its signing key.** Generate an Ed25519 key in the estate, print its
   public half with `public-key`, and register it at
   `POST /api/t/{slug}/admin/agents/harness-scanner-keys` (`admin.agent_registry`).
3. **Issue the ingest key**: an API key with the `admin:harness_ingest` scope,
   bound to the scanner agent. If the estate reads the register (the
   `inflect-register` source, which the pilot does), give the key `mcp:read` as
   well and grant the scanner agent the tool `get_harness_register`. The key
   holds no other scope. Tick "Agent tool calls only through a short-lived,
   tool-scoped token" when you create it: the scanner exchanges the key for such
   a token before it reads the register (#5004), and the setting is what the
   harness criterion `H2.audience_tokens` reads. It cannot be changed later; to
   move an existing key, issue a new one.
4. **Declare the estate** at `POST /api/t/{slug}/admin/agents/harness-estates`
   (`admin.agent_registry`): its name, the scanner agent, the cadence in hours
   (1 to 720), and each source kind with its owner. Every owner must be an
   active member of the tenant (owner decision, 2026-10-19), and an estate
   declares at least one source.
5. **For the third-party application report, issue a second key.** A scanner
   that also reads which applications a directory has granted access to (Entra,
   Okta, GitHub) signs a second report, `scanent-integrations/1`, with the SAME
   signing key, and posts it to
   `POST /api/t/{slug}/admin/agents/integration-scans`. That route takes
   `admin.integrations_ingest`, which an API key gets from the
   `admin:integrations_ingest` scope and from no other named scope: a key
   minted with `admin:harness_ingest` alone cannot post it, and the other way
   round (owner decision). Bind it to the scanner agent too. Its results are the
   Integrations tab on `/agents/reports`.
6. **For the agent-surface rules report, issue a third key.** A scanner with an
   MCP source, or a code source (which reads the agent skills under its roots
   unless it says `skills: false`), signs a third report,
   `scanent-agent-rules/1` (what static rules found in the MCP tool definitions
   and the skills it read), with the SAME signing key, and
   posts it to `POST /api/t/{slug}/admin/agents/agent-rule-scans` when its
   configuration names `inflect.agentRulesApiKeyEnv`. That route takes
   `admin.agent_rules_ingest`, which an API key gets from the
   `admin:agent_rules_ingest` scope; a key minted for either other report
   cannot post it. Bind it to the scanner agent too. Its results are the Agent
   surface tab on `/agents/reports`.

## 2. In the estate

| Source | Credential the scanner reads with | Hosts |
|---|---|---|
| `entra-sp` (Entra) | An Entra application holding the Microsoft Graph application permission `Application.Read.All`, with a client secret | `graph.microsoft.com`, and the token from `login.microsoftonline.com` |
| `mcp` (MCP servers) | None, or per server a READ token. For Inflect's own `/api/mcp`, an API key holding `mcp:read` and no other MCP scope | Each server's configured https endpoint, which may be the estate's own host |
| `okta-app` | An SSWS API token for a read-only administrator | `*.okta.com`, `*.oktapreview.com` |
| `vault` (Azure Key Vault) | An Entra application holding `Key Vault Reader` on each vault, with a client secret | `*.vault.azure.net`, and the token from `login.microsoftonline.com` |
| `runtime` (LangSmith) | A LangSmith service key holding the workspace Viewer role | `api.smith.langchain.com` (US) or `eu.api.smith.langchain.com` (EU), or the estate's own self-hosted LangSmith |
| `cicd` (GitHub Actions) | A fine-grained token limited to the listed repositories, holding the repository permissions Contents: read and Secrets: read | `api.github.com` |
| `gcp-sa` (Google Cloud IAM) | The JSON key of a service account holding `roles/iam.serviceAccountViewer` on the listed projects | `iam.googleapis.com`, and the token from `oauth2.googleapis.com` |
| `code` (LangChain, LangGraph, the Claude Agent SDK, and agents built directly on the Anthropic, OpenAI, Gemini or Bedrock SDK) | None: read access to the directories it is given, mounted into the scanner | None: it makes no request |
| `runtime` (OpenShell) | A renewable client credential scoped to **`sandbox:read`** — and, only if the estate opts in to reading providers, `provider:read` as well | The estate's own OpenShell gateway, the host it names in its configuration |

`Key Vault Reader` reads metadata and cannot read a secret's contents. Every
credential is supplied through an environment variable that the configuration
names; none is ever written in the configuration file.

**Entra.** Configure the directory by its id, a GUID, not by a domain: the scanner
reports an application's service principal when the application is registered in
that directory. It also reports every managed identity. It never reports a
Microsoft first-party application, nor a disabled principal. A third-party
application consented into the directory is reported only when the estate sets
`"includeThirdPartyApplications": true` (owner decision, 2026-10-19).
`Application.Read.All` lists registrations and service principals and cannot
change either; Graph never lists a secret's value, and the scanner drops the
first characters of each secret that Graph does return (`hint`) with the page.

**MCP servers.** List each server by its Streamable HTTP endpoint, and under
`agents` the `discoveredId` of each agent that uses it, as the identity source
reports it (`entra:sp:<objectId>`, `okta:app:<id>`, …). A `code` agent that
fetches a server's tools at run time needs no entry: its placeholder for the
server's URL is replaced by what the server serves. To pin a server, run one
`scan --dry-run`, read the server's `manifestHash` from the `mcp server read`
log line, and set it as `pinnedManifestHash`. From then on, a change to any of
its tools reads as unpinned. The scanner sends `initialize`, the initialized
notification and `tools/list`, and never calls a tool.

**LangSmith.** Name the workspace to read with `workspaceId` (sent as
`X-Tenant-Id`) unless the key is scoped to one workspace. The scanner sends
LangSmith GET requests only, and the Viewer role is what keeps the key read-only
on LangSmith's side; where the workspace cannot assign a key that role, the key
carries the rights of whoever issued it and only the scanner's GET-only wire
keeps the read read-only.

- **Deployments are opt-in.** By default the scanner reads tracing projects only.
  LangSmith's deployments listing carries each deployment's secrets, names and
  values, so the scanner requests it only for an estate whose configuration sets
  `"readDeployments": true`. It then keeps each deployment's id and tracing
  project, and drops the rest with the page. Leave it off for a self-hosted
  LangSmith that runs no deployment control plane.
- **A self-hosted LangSmith** is configured by its origin (`"endpoint":
  { "selfHosted": "https://…" }`) and must be a bare https origin. The scanner
  checks it when the file is read, resolves it again before every request, and
  does not send the key to a private, loopback, link-local or metadata address.
- **A self-hosted LangSmith on the estate's own network** lists the private
  ranges its host may resolve into, beside its origin:
  `"egressPrivateCidrAllowlist": ["10.20.0.0/16"]`. This mirrors the
  application's self-hosted egress allowlist (`EGRESS_PRIVATE_CIDR_ALLOWLIST`).
  Metadata, loopback and link-local (`169.254.0.0/16`, `127.0.0.0/8`,
  `0.0.0.0/8`, `fe80::/10`, `::1`, `::`) stay refused even when listed. Every
  resolved address is still checked before every request, so a name that
  resolves outside the listed ranges sends nothing. With an allowlist, an
  internal name such as `langsmith.corp.internal` is accepted.

The `code` source reads the repositories that define the estate's LangChain,
LangGraph and Claude Agent SDK agents, and the agents the estate builds
directly on a model provider's SDK: Anthropic, OpenAI or Azure OpenAI, Google
Gemini, or AWS Bedrock. On a provider's SDK an agent is **a model call that is
given tools**; a model call that is given none is a completion and is not
reported. Mount each repository read-only into the scanner's container and name
it as a root with a label: the label, never the path, is what reports and
findings carry. The source reads `.py`, `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`,
`.mts`, `.cts` and `.tsx` files that mention a framework or a provider's SDK; it does not enter
dependency or build directories (`node_modules`, virtual environments, `dist`,
`build`), and it does not follow a symbolic link, which it reports as a location
it could not read. It never imports or runs what it reads.

An agent on a provider's SDK is named by the function its call is written in
(`code:<label>/<path>#support_agent`). It reports its tools, the model it
names, the endpoint and the key of the client when the file builds the client,
and no ladder verdict. When the client is handed in from another file, the
endpoint is the place of the call and no key is claimed.

To turn this recognition off for an estate, set `"providerSdks": false` on
the `code` source. The source then parses and reports what it did before it
recognised a provider's SDK.

Two consequences, both kept by the owner on 2026-10-19:

- **A symbolic link leaves the source `INCOMPLETE` (`UNREACHABLE`).** If a
  repository relies on one, mount its target and name it as a root of its own;
  until then the source cannot read in full, so its scans neither close a
  finding on the absence of a tool nor let an `ORPHAN_CREDENTIAL` open.
- **`dist` and `build` are not read.** They hold generated output, and the
  definitions they were built from are what the source reads. An agent that
  exists only as built output is not reported.

A complete read is what closes `UNPINNED_WRITE_TOOL` for the tools an agent
defines in its code: the source reports every tool a definition binds, so a
definition read in full with no unpinned write tool left is evidence that none
remains, with no `mcp` source in the scan (owner answer, 2026-10-19,
`docs/agent-harness-contract.md`, Transport). A tool set the code fetches from
an MCP server at run time is still judged by a complete `mcp` read.

**GitHub Actions.** List each repository as `owner/repo` under `repositories`.
The scanner reads the workflow files on each one's default branch and its
Actions secrets by name; Secrets: read lists names, and GitHub has no read of a
value. A workflow is reported when it references a secret, when a job's token
may write, or when it reaches secrets dynamically. Give every job an explicit
`permissions:` map: a job without one takes the repository's default, which the
scanner does not read and so reports as possibly writing, with
`H2.tools_allowlisted` unmet. A repository secret that no workflow references
is reported unbound and raises `ORPHAN_CREDENTIAL`. Organisation and environment
secrets are not listed: a reference to one is reported with its age unknown.

**Google Cloud.** List each project by its id under `projects`. Create a
service account for the scanner that holds `roles/iam.serviceAccountViewer` on
those projects and nothing else, give it one key, and supply the key file's JSON
through the variable `keyEnv` names. The scanner reports every other enabled
account in the projects with its user-managed keys, and not its own. Each
account is keyed on its numeric id, so a principal's e-mail address never
reaches Inflect; to recognise one on the matrix, look the id up in the project.

**OpenShell.** What a read-only credential looks like depends on how your
gateway authenticates callers.

- **With OIDC bearer tokens**, scope the token to `sandbox:read` and nothing
  else. OpenShell's proto declares exactly that scope for every method the
  scanner calls, and `sandbox:write` for every method it must never call —
  creating a sandbox, executing in one, deleting one, attaching a provider. A
  gateway that enforces those declarations refuses a correctly scoped token
  before the method runs, which is a guarantee you hold rather than one we
  assert. No gateway of ours has shown that refusal, because none of ours runs
  OIDC; and if you grant `sandbox:write`, you remove it either way.
- **With mutual-TLS client certificates**, there is no read-only identity to
  issue. The gateway authorises a certificate by its role (the certificate's
  OU), not by scope, and the user role can create, execute in and delete
  sandboxes. A certificate you issue the scanner can therefore write, and the
  only bound on it is the method list below. Inflect's own gateway is in this
  position and we accepted it for our own estate; whether to accept it for
  yours is your decision. If you do, give the scanner its own certificate with a
  short lifetime: OpenShell has no certificate revocation, so expiry is how you
  retire one. Make the key on the machine the scanner runs on, and make the key
  file readable by the scanner's user alone (mode `0400` or `0600`): the scanner
  refuses a key file its group or others can read, or one that is a symbolic
  link.

The scanner calls five methods on `openshell.v1.OpenShell` and no others:
`ListSandboxes`, `GetSandbox`, `GetSandboxPolicyStatus`, and — only with the
opt-in below — `ListSandboxProviders` and `GetProviderProfile`. That list is
hashed into the scanner manifest reported with every scan, so it cannot widen
without the hash you see changing.

`ListSandboxes` and `GetSandbox` return more than the scanner reads, including
each sandbox's environment variables, which OpenShell's proto does not mark
secret. The scanner's decoder skips that member, so no value of it is parsed,
logged or reported.

**Reading attached providers is off by default, and turning it on is a
decision.** With it off, the scanner reports each sandbox and its policy
verdicts and names no credentials. With it on, it names each attached provider
by reference and can answer whether that provider's credential is scoped to
named endpoints (`H2.credential_bound`).

Two costs come with it. The token needs `provider:read` as well. And the
provider listing returns a message whose `credentials` map is marked secret in
OpenShell's own proto — the scanner never reads that member, and refuses to sign
a report containing a secret-shaped string, but **we have not established
whether your gateway populates it for a `sandbox:read` token**. If it redacts,
opting in exposes credential names. If it does not, the token you issue is one
that can read credential values. We would rather tell you the bound is unknown
than imply it is low; if that matters to your decision, it is measurable on your
gateway before you opt in.

**No labels are read for ownership.** A sandbox carries operator-chosen labels
and annotations, and the scanner reads neither to decide who owns an agent: a
label in the estate is something an estate administrator could write to make a
shadow agent look accounted for. So an OpenShell agent is reported with no
owner, and ownership for these agents comes from the register rather than from
the gateway. Label your sandboxes for your own operators by all means — the
scanner will not act on them.

## 3. Labelling the estate's principals

The scanner reports what the estate itself records, and nothing it would have to
guess. These are the **documented defaults**. Each can be overridden for one
estate in its scanner configuration, under the key named in the last column.

| What | Default | Where it is read | Override |
|---|---|---|---|
| A service app's owner in Okta | the app's `profile.owner` property | the OAuth service app's `profile` object | `ownerProfileKey` on the `okta-app` source |
| Which principal a vault credential belongs to | the tag `inflect-principal` | each Key Vault secret's or certificate's tags | `principalTag` on the `vault` source |
| A vault credential's owner | the tag `owner` | the same tags | `ownerTag` on the `vault` source |
| An Entra service principal's owner | the first user among the application registration's owners, else among the service principal's | Graph's `owners` of each | None: Entra records owners itself |

The value of `inflect-principal` is the principal's id in the source that finds
it, so the credential lands on the same agent:

| Principal | Id |
|---|---|
| An Okta service app | `okta:app:<appId>` |
| An Okta API token | `okta:api-token:<tokenId>` |
| An Entra service principal | `entra:sp:<objectId>` |
| An OpenShell sandbox | `openshell:sandbox:<sandboxId>` |
| A LangSmith deployment | `langsmith:deployment:<deploymentId>` |
| A LangSmith tracing project | `langsmith:project:<projectId>` |
| A GitHub Actions workflow | `github:workflow:<owner>/<repo>/<file>` |
| A Google Cloud service account | `gcp:sa:<uniqueId>` |

**LangSmith reads no label.** Its agents are identified by LangSmith's own ids,
and LangSmith records no owner for a project or a deployment, so each is reported
unowned. A tracing project is reported when it recorded a tool call in the
window (`windowDays`, 7 by default, at most 30); one that only called a model is
counted and reported as nothing. With `readDeployments`, every deployment is
reported as well, and its tracing project is reported as the deployment rather
than as a project of its own. Each agent's tools are the tool names its project's calls carry,
summarised over the window, and nothing of any run is read. LangSmith records no
tool definition, pin or read-only hint, and the contract counts an undeclared
hint as a write, so every LangSmith agent that called a tool raises
`UNPINNED_WRITE_TOOL` at the ingest.

What the scanner deliberately does not take from these labels:

- **A link to the register.** A label naming a registered agent is something the
  estate's own administrator can write, so the scanner reports every principal
  unregistered and the register decides.
- **Anything untagged.** A vault item with no `inflect-principal` tag is counted
  and reported as nothing; which of a vault's secrets belong to agents is the
  estate's statement to make.
- **An owner for a service account.** Google records none, so each is reported
  unowned and raises a finding until somebody registers it.
- **An owner for a workflow.** GitHub records none, and the scanner does not read
  CODEOWNERS, so each workflow is reported unowned and raises a finding until
  somebody registers it.
- **An owner for a coded agent.** The `code` source reports each agent
  definition as `code:<label>/<path>#<name>`, where the name is the variable the
  definition is bound to, with no owner: code names no accountable person. It
  raises `SHADOW_AGENT` until somebody registers it.

Every Okta API token is reported as a principal acting for the administrator who
created it, and so raises a finding until it is registered, except the token
the scanner reads with. The scanner identifies that one by its id, from
`GET /api/v1/api-tokens/current`, never by its name.

**Which finding an unregistered principal raises.** Inflect decides it from the
report, and the scanner sends nothing extra. A principal with no row in the
agent register raises `SHADOW_AGENT` (HIGH) when the report shows a sign that
it runs a model: it was found in agent code, in a tracing system or on an MCP
server, or it lists a tool or a model endpoint. A principal that shows none of
those raises `UNREGISTERED_IDENTITY` (MEDIUM), and is not held to the harness
bar. A service account, a workflow and an Okta API token usually show none, so
they are reported as unregistered automated identities; a coded agent is found
in code, so it is a shadow agent. The name of a credential is not a sign. A
scan cannot show that an identity runs no model: if one of yours is an agent,
register it from its finding and it is scored as one from the next scan; if it
is not, give it an owner where you keep such identities, or retire it. The full
rule, including what a scan that could not read every source may conclude, is
in [the contract](agent-harness-contract.md#transport).

## 4. The scanner configuration and its schedule

One JSON file per estate, strict and credential-free; scanent's repository has
the configuration's reference, and `deploy/harness-scanner/config.pilot.example.json`
is the one Inflect's own estate fills in. Set `schedule.everyHours` to the cadence declared on the estate in
Inflect. Check the report with `scan --dry-run` first, then run `schedule`,
which scans at once and then every `everyHours`, anchored to each run's start,
and carries on after a failed run.

The scanner runs in the estate as a container: scanent's public image
(`ghcr.io/rodnapamet/scanent`), pinned by its multi-arch index digest and signed
by scanent's release workflow; `deploy/harness-scanner/README.md` has the
commands that verify a digest's signature and build attestation before it is
pinned. Until scanent #26 an estate built the image from a checkout of this
repository (`packages/agent-harness-scanner/Dockerfile`, owner decision
2026-10-19); that package and its Dockerfile are gone. Inflect's own estate runs
the same image on the production VM, as the opt-in Compose overlay
`deploy/docker-compose.harness-scanner.yml`. The dispatch-only `Scanner VM`
workflow configures, checks and starts it, from credentials kept as
`production` environment secrets (`deploy/harness-scanner/README.md` has the
one-time setup, the order of the actions and how the configuration and paths
differ from the removed in-repo package's). Its default command is `schedule`.
Run it read-only, with every capability dropped, as its own non-root user
(uid 1000); mount the configuration and each `code` root read-only and readable
by that user; and supply the environment variables the configuration names from
the estate's secret store. The signing key is one of them, and the image holds
none. The overlay `deploy/docker-compose.harness-scanner.yml` is a worked
example of the user, the read-only filesystem and the dropped capabilities.

**Before the first estate scans a real LangSmith workspace** (owner decision,
2026-10-19), run one `scan --dry-run` against it and read the `runtime` entry
of `population.sources`. The paths and query parameters the source uses are in
LangSmith's published OpenAPI documents, but the members of one run facet
(`key`, `value`, `n`) are not, and neither is whether the tool-run filter
applies to the facets. The source fails closed on both, so the outcome answers
the question:

- **`COMPLETE`** with the agents and tool names the workspace is known to have:
  the assumption holds, and the estate may be scheduled.
- **`INCOMPLETE` `PAGINATION_TORN`** while the API answered (no `AUTH_FAILED`,
  `UNREACHABLE` or `RATE_LIMITED`): the response did not read as assumed. Do not
  schedule the estate. The shape is corrected in scanent's LangSmith source, in
  [scanent's repository](https://github.com/RodnaPamet/scanent).

## 5. Schedule health

The harness tab on `/agents/reports` shows each estate's last complete scan, and
each source's last scan that read it in full, with its owner. An estate is
**FRESH** while its last complete scan is no older than one and a half cadences,
and **STALE** otherwise (owner decision, 2026-10-19). A scan counts for an
estate only when every source it reported was read in full, it found agents,
and it read every source the estate declares with at least one row. A source
read in full that returned nothing is **EMPTY**, not complete. A source the
scanner could not read appears with its reason: `AUTH_FAILED` for a credential
the source refused or that was not set, and `UNREACHABLE`, `RATE_LIMITED`,
`TIME_BOX`, `BYTE_CAP` or `PAGINATION_TORN` for the rest. The `code` source adds
`UNPARSEABLE`: it read a file that does not parse, or an agent definition built
from something it cannot resolve statically — a tool list returned by a
function, a model passed in as a parameter, `**kwargs`. The agent is still
reported with what did resolve, and the source line names the reason. For a
model call on a provider's SDK the rule is: tools the reader cannot follow
make an agent with no tool listed, and the source is `UNPARSEABLE`; options
the reader cannot see at all make an agent only for a tool loop
(`toolRunner`, `tool_runner`, `runTools`), and for any other method the call
is not reported as an agent, because most model calls are completions, and
the source is `UNPARSEABLE` all the same. The report carries that status and
its reason and nothing more. The scanner's own log names the places: after the
`source incomplete` line for the `code` source it writes one `not read` line
per file and line it did not read, as a `code://<root label>/<path>#L<line>`
locator with the reason, for at most 25 places, and then the total when there
are more. A path that has a secret's shape is written as a hash of itself. A
source file over 1 MiB is not parsed: one that names no framework and no
provider's SDK (a vendored or minified bundle) leaves the source complete, and
one that names one is `BYTE_CAP` at that file, as is any file over 16 MiB. The
`cicd` source adds `UNPARSEABLE` for a workflow file that is not one YAML
document with a `jobs` mapping, or that declares a `permissions:` value it
does not know; the
repository's other workflows are still reported.

A LangSmith source's rows are the deployments and projects it listed, so a
workspace whose window held no tool call and no deployment is read in full with
rows and reports no agent. A scan that found no agent at all raises
`EMPTY_SCAN` and never counts as the estate's complete scan.

A stale estate also raises a finding (#3741, owner decision 2026-10-19). The
`agent-harness-estate-staleness` job runs daily at 06:47 UTC, judges every
estate with the same rule the card uses, and opens one `HIGH` observation per
stale estate (`sourceKind = AGENT_HARNESS`, `sourceRef = STALE_ESTATE:<estate
id>`). The finding names the estate, its scanner and each declared source that
no scan in the window read in full, and is assigned to the scanner agent's
owner. A second run leaves it as it is; an estate that goes stale again reopens
the same finding. It closes only when a complete scan of every declared source
arrives. Raising the cadence or dropping a source does not close it, even
though the card then reads FRESH, and removing the estate leaves it open for a
person to close.
