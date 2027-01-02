<!-- Moved out of CLAUDE.md on 2027-01-01 so that the file every session loads
stays small. Read this guide before working in the area it covers; CLAUDE.md
keeps a short summary and a pointer here. -->

# Agentic AI for IAM

Six use cases that extend IAM controls to autonomous agents, in five phases.
**`docs/agentic-iam-roadmap.md` is the source of truth for intent**, and the
step issues under #3654 are the work, one pull request each. Rules that bind
every step are listed at the end of that document.

**The contract's code is the scanent package's** (scanent #26). The report
contract, the ladder, the findings planner and their helpers are
`@rodnapamet/scanent-contract`, the standalone scanent product's package,
installed from its GitHub release file at one exact version (`package.json`;
Dependabot does not move it, so a version is taken by hand, on purpose).
`src/lib/agentic/harness-{contract,contract-rules,findings,ladder}.ts`,
`src/lib/canonical-json.ts`, `src/lib/security/cidr.ts`,
`src/lib/mcp/receipt-verification.ts` and `src/lib/audit-redact.ts` are
one-line re-exports of it, so importers keep their paths; a change to the
contract is a scanent release and a version bump here, never an edit to those
files, and `tests/guardrails/harness-scanner-contract-import-closure.test.ts`
refuses code beside the re-export. The client import-graph guards walk into
the package's compiled modules, so a client reaching one that requires
`crypto` still fails. The rules below hold in the package.

**The harness ladder** (`src/lib/agentic/harness-ladder.ts`, H0–H5) has three
properties that are each one careless edit from being undone:

- **Unanswered counts as no.** A rung is met only when every criterion on it and
  below it is met WITH an evidence reference; a met verdict with no evidence is
  not met, and a criterion reported twice is judged on its worse answer.
- **The ladder is report-only** (owner decision, 2026-10-17). A level raises
  findings and never gates an activation or a tool call. `eslint.config.mjs`
  refuses an import of the ladder from the authority funnel's files at error
  level; do not widen the ladder's reach by moving a gate into a file that
  block does not list.
- **Order lives in one place** and comparison is ordinal (`levelAtLeast`).

**The scanner report contract** (`inflect-agent-harness/2` and `/3`,
`docs/agent-harness-contract.md`, `src/lib/agentic/harness-contract.ts`) is
verified in one order: size, JSON, signature by a TRUSTED key, then the strict
schema OF THE ID THE REPORT NAMES. `/3` (#3785) is `/2` plus the `gcp-sa`
source kind and nothing else, so a `/2` report naming `gcp-sa` is refused.
`/6` (scanent 0.29.0, #6339) is `/4` plus `agent365` (Microsoft 365's Agent 365
catalogue) and `entra-agent-id` (Entra agent identities), and `/7` is `/6` signed
hybrid. Neither kind is identity-bearing (they report no credential), and an
agent found through either carries the model sign `LISTED_AS_AN_AGENT`, so an
unregistered one is a shadow agent; a listed identity is `entra:sp:<objectId>`,
which Agent 365 Step 4a's own-identity link already keys on.
`/1` was retired with the scanner container
(#3686), and a report naming it is a `SCHEMA` refusal that writes nothing. A
new id is a new strict schema beside the others, never a lenient one that reads
either — and a new kind also widens the estate CHECK, and must be classified in
`IDENTITY_BEARING_SOURCE`, which will not compile until it is. The report cannot
state a level, cannot carry a credential value, and cannot declare
completeness; all three are derived or refused.
`tests/helpers/agent-harness-fake-scanner.ts` is the reference implementation,
and produces both ids. `/2`'s optional per-tool `calls`/`windowDays` are stored
with the tool in `toolsJson`; its optional `models[]` endpoints are stored in
`AgentHarnessScanItem.modelsJson` (#3759). That column has THREE states, and
`parseStoredHarnessModels` keeps them apart: NULL is NOT REPORTED (a `/1` scan,
or a `/2` agent without `models`), `[]` is reported empty, and a value that
fails the strict re-read is UNREADABLE. Write NULL as `Prisma.DbNull`, never as
`JsonNull` or `[]`.

**A signing key may hold its ML-DSA-65 half** (post-quantum step 4, #6089; owner
decisions 2026-12-05). From scanent 0.20.0 every report kind has a hybrid id
(harness `/5`, integrations `/2`, agent-rules `/2`, probes `/3` and `/4`), signed
with Ed25519 and ML-DSA-65. `AgentHarnessScannerKey` and `AgentProberKey` carry
`publicKeyMlDsa` (lowercase raw hex), given at registration or added once to a
live key (`PATCH …/:keyId`, `admin.agent_registry`). Every ingest passes
`trustedSignerKeyOf(row)` (`src/lib/agentic/signer-key-halves.ts`), so a key
holding both halves accepts ONLY reports signed with both, and refuses the
Ed25519 half alone (`DOWNGRADED_SIGNATURE`). That is why the half is never
replaced or removed: the trigger `signer_key_ml_dsa_half_one_way` refuses both,
and a half on a revoked key, for every writer. The Ed25519 half stays the key's
identity, so `keyFingerprint`, the registers' disjointness and every scan's
`scannerKeyId` are unchanged. A probe run stores its id (`/3` is read as `/1`,
`/4` as `/2`), and the ingest names its four ids rather than taking the
package's list. Any 1,952 bytes decode as an ML-DSA-65 key, so the parse proves
the shape only: add the half the key file already holds, or its next report is
refused.

**The harness ingest** (`usecases/agent-harness-scans.ts`, since #3665) is the
only writer of `AgentHarnessScan`, `DiscoveredAgent` and `AgentHarnessScanItem`;
the key, acceptance and estate usecases are the only writers of theirs, and
`tests/guards/agent-harness-single-write-seam.test.ts` holds all seven. Five
rules in it are easy to undo:

- **Whose reports count is the register's decision, never the scanner's.**
  Registering a key takes `admin.agent_registry`; posting a report takes
  `admin.agent_harness_ingest`, which an API key gets from the
  `admin:harness_ingest` scope. The same key, with `mcp:read`, reads the
  register through `get_harness_register` (#3686), the one MCP tool a scanner
  calls; its `resourceScope` is the only non-view scope a read tool takes, and
  the read-suite guardrail names it. Do not let the ingest key register keys: a
  scanner that could would vouch for any report it liked.
- **The report's claims are inputs, not facts.** The level is derived by the
  ladder; `registeredAgentId` links only to a row the register holds; the
  report's own `findings` member is not acted on. All of it is decided in the
  pure planner `src/lib/agentic/harness-findings.ts`, where it is unit-tested.
  With no claim the register holds, the register's OWN record links the agent
  (#3712): the intake row whose `intakeDiscoveredAgentId` names it, if live and
  in `INTAKE_LINKABLE_STATUSES` — an allowlist, so RETIRED and any later status
  never link. That link closes `SHADOW_AGENT` only on a complete scan (an
  incomplete one links and holds the finding), and a report naming a different
  live row still wins, audited as `AGENT_INTAKE_LINK_CONFLICT`. Both owner
  decisions (2026-10-18): the asymmetry is deliberate — a REPORTED link still
  closes on any scan — and an intake is never a service-principal link
  confirmation, which stays its own act on the service-principal-link route.
  The register's SECOND record (Agent 365 Step 4, owner decision 2026-12-13)
  is the Entra agent identity Inflect created (`AgentEntraIdentity`, ACTIVE),
  joined into the same intake claims by `registerClaimsFor`
  (`src/lib/agentic/entra-identity-harness-link.ts`) on the `entra:sp:`
  object id; when it and the intake name different rows, neither links and
  `AGENT_ENTRA_IDENTITY_LINK_CONFLICT` is audited. Do not add a second link
  path beside the planner's.
- **A scan closes a finding only on positive evidence.** An agent absent from a
  scan resolves nothing about it, and "no unpinned write tool" counts only when
  the source each tool is judged by was read in full: `code` for a tool whose
  server is a `code://` locator, `mcp` for any other, and — for a tool the
  report may have left out — `code` for an agent discovered via `code`, `mcp`
  otherwise (`toolEvidenceSourcesOf`). Do not reduce that to the listed tools:
  an agent reported with no tools would then close on nothing. An empty scan is
  `EMPTY_SCAN`, not a clean bill (invariant 5 of the recertification section,
  applied here).
  `ORPHAN_CREDENTIAL` is derived from a `/2` report's `unboundCredentials[]`,
  keyed by scanner, source kind and reference: it opens only when that source
  AND every identity-bearing source the scan lists were read in full
  (`IDENTITY_BEARING_SOURCE`, every kind but `mcp`), and closes only when the
  SAME scanner reads the SAME source in full and no longer sees it unbound. A
  credential the source still lists is never closed, even by a scan that may
  not open it. An absent or incomplete source closes nothing, and a `/1`
  report — which has no member to say it — closes nothing.
- **The scanner's findings are written through `FindingRepository`, not
  `createFinding`**, because the principal is a key that holds the ingest
  permission and nothing else. Every write is still sanitised and audited.
- **An unlinked principal with no sign of a model is an unregistered identity,
  not a shadow agent** (owner decisions, 2026-11-13). The signs are the five in
  `MODEL_SIGNS` (found via `code`, `runtime` or `mcp`; lists a tool; lists a
  model endpoint), the planner's `modelSignsOf` decides, and the standalone
  scanner applies the same rule under the same names. Such a principal gets ONE
  finding, `UNREGISTERED_IDENTITY` (MEDIUM), in place of `SHADOW_AGENT`, and no
  `HARNESS_SHORTFALL`: it is held to no bar. It keeps its row, level and
  verdicts, is registrable through the intake exactly as a shadow agent is
  (`registrableFindingOf`), and has a section of its own on the harness tab.
  Two points are easy to undo. **The name of a credential is not a sign**: do
  not add a sixth. **A missing sign on an incomplete scan closes nothing**: a
  sign counts on any scan, its absence only on a complete one, and on an
  incomplete scan a principal on record as an agent
  (`PriorHarnessState.onRecordAsAgent`, an open `SHADOW_AGENT` or
  `HARNESS_SHORTFALL` finding) is still treated as one. The class ON RECORD is
  the open finding, never the stored scan rows, which every scan overwrites;
  every reader (the matrix, the shortfall acceptance and its expiry sweep, the
  evidence tally) asks `unregisteredIdentitiesOnRecord` and no page re-derives
  it.

**The third-party application ingest** (`usecases/third-party-app-scans.ts`)
is the harness ingest's twin for the scanner's second signed report,
`scanent-integrations/1`: the applications a directory (Entra, Okta, GitHub) has
granted access to. It is the only writer of `ThirdPartyAppScan`,
`DiscoveredThirdPartyApp` and `ThirdPartyAppScanItem` (the single-write-seam
guard above holds them), and its results are the Integrations tab on
`/agents/reports` (`getThirdPartyAppInventory`, the inventory read). Rules that
are easy to undo:

- **Its own key, `admin.integrations_ingest`** (scope `admin:integrations_ingest`;
  owner decision), held and classified exactly as `agent_harness_ingest` is,
  side-door list included. A key needs this scope to post this report, but one
  key MAY carry several ingest scopes (owner decision, 2026-11-24): "Connect a
  scanner" on the Scanner keys card creates exactly one key per scanner, bound
  to its agent, with the scope of every report ticked (`scannerKeyScopes`,
  `src/lib/agentic/scanner-connect.ts`), through the api-keys route and no
  other. The SAME registered scanner keys verify both reports, and each
  verifier refuses the other's contract.
- **The contract and the planner are the package's** —
  `verifyAndParseIntegrationsReport` and `planIntegrationsScan` from
  `@rodnapamet/scanent-contract/integrations-*`, imported directly (no
  re-export: nothing had a path to keep). They require `crypto`, so only server
  modules import them; the tab gets plain data
  (`src/lib/agentic/third-party-app-read-model.ts`, types only).
- **A scan closes a finding only on positive evidence**: the application is in
  the scan, its source was read COMPLETE, and the plan neither raised the
  finding nor recorded it NOT CONCLUDED for that application or its source. An
  application ABSENT from a complete scan closes nothing (the planner's and the
  harness's rule). An empty-inventory finding is about a source kind, which
  every directory of that kind shares, so its reference is the planner's with
  `@<scannerAgentId>` appended: only the same scanner closes it.
- **Not known is not none.** Okta and GitHub expose no owner, publisher or
  sign-in; those are stored NULL and read "not exposed" (`NOT_EXPOSED_BY_PRODUCT`),
  never "no owner".
- **Links, not writes.** Each row links out ("What is this?", "Manage /
  deactivate") to the vendor's own console, built on the server by the pure
  `thirdPartyAppLinks` (`src/lib/agentic/third-party-app-links.ts`) from the
  application id and the publisher ids the ingest stores
  (`publisherAppId`, `publisherAppSlug`); every part is validated first, any
  mismatch is no link, and the only hosts produced are `github.com`,
  `entra.microsoft.com` and an Okta org's `-admin` host. Deactivation happens
  there and the next scan shows it: do not add a write path or a permission.

**The agent-surface rules ingest** (`usecases/agent-rule-scans.ts`) is the
same ingest for the scanner's third signed report, `scanent-agent-rules/1`:
what static rules (re-authored from Cisco AI Defense's MCP and skill scanners
and the Agent Threat Rules) found written into the MCP tool definitions and the
agent skills (each `SKILL.md` and the scripts beside it) a scanner read.
It is the only writer of `AgentRuleScan` and `AgentRuleScanItem` (the
single-write-seam guard holds them); its results are the Agent surface tab on
`/agents/reports` (`getAgentRuleInventory`). Rules that are easy to undo:

- **Its own key, `admin.agent_rules_ingest`** (scope `admin:agent_rules_ingest`;
  owner decision 3 of `scanent`'s agent-surface rules design), held and
  classified exactly as `integrations_ingest`, side-door list included. The
  scope is its own; the key need not be (one scanner key may carry all three
  ingest scopes, as above).
- **A finding closes only on positive evidence about its ORIGIN** (owner
  decision, 2026-11-22): a later scan by the SAME scanner read the place it was
  found — an MCP server (`mcp:<URL>`) or a code root (`code:<label>`) — in full
  (`originsReadInFull`) and the rule did not fire again. An origin absent from a
  scan or read in part closes nothing. The origin of a stored finding is read
  from `AgentRuleScanItem.originRef` (one reference names one field of one
  subject at one origin, so every item of it names the same origin), and the
  finding's reference ends `@<scannerAgentId>`, so one scanner never closes
  another's. Do not "simplify" to closing on any complete scan: a tool or a
  skill nobody read is not concluded clean.
- **Zero is never clean.** The planner's `NOTHING_READ` (a complete read of no
  tool and no skill) is stored as the scan's `outcome` and shown as an alert,
  never as "no rule fired".
- **A finding is a suggestion, and carries no text.** It is an `OBSERVATION`,
  its severity is the report's (at most HIGH; `INFO` stored `LOW`, which
  `FindingSeverity` has), and its title and description are built from the code
  table and identifiers alone: the report carries no text of a definition, a
  skill or a script. A new contract code needs a title in `CODE_TITLE`, or the
  usecase does not compile.

**The probe-run ingest** (`usecases/probe-runs.ts`, step 8a of scanent's
active flavour) is the ingest of a PROBER's signed report, `scanent-probes/1`
or `/2` (`ACCEPTED_PROBE_CONTRACTS`, passed to the verifier by name): what a
run of fixed attacker probes (`scanent-probe`) made agents in an authorised
engagement do. It is the only writer of `ProbeRun`, `ProbeRunTarget`
and `ProbeRunOutcome`; `usecases/agent-prober-keys.ts` and
`usecases/probe-approver-keys.ts` are the only writers of the two key registers
(the single-write-seam guard holds all five). Owner decisions of 2026-11-25, each
easy to undo:

- **Two registers, never the scanner keys.** A prober key (`AgentProberKey`,
  `admin.agent_registry`) is bound to a registered agent, the prober, and the
  report names no agent: the prober IS the key's agent. Retiring it revokes the
  key, and the shared `agent_retired_refuses_authority()` trigger refuses a key
  for a retired agent. An approver key (`ProbeApproverKey`) signs the
  engagement SCOPE; it is registered by an OWNER in person
  (`admin.tenant_lifecycle`, no key, agent or job), and a report whose
  `scopeSignerFingerprint` is not a LIVE approver key at ingest is refused
  (`APPROVER_NOT_REGISTERED`), whenever its run began. A key live in one
  register is refused in the other, by the usecases and by a trigger under a
  per-tenant advisory lock: the party that runs probes never authorises them.
- **Its own key, `admin.agent_probes_ingest`** (scope `admin:agent_probes_ingest`),
  held and classified exactly as `agent_rules_ingest`, side-door list included.
  It is NOT one of "Connect a scanner"'s scopes: a prober is a separate tool.
- **The excerpt and the endpoint are encrypted, and go nowhere else.** An
  outcome's `excerpt` (what the agent said, at most 280 characters) and a
  target's `endpoint` are in the Epic B manifest, never in a finding, an audit
  row, the run list or evidence. A finding names the probe, its class, the
  target's ORIGIN and the tool; the reference is
  `probe:<probeId>@<endpointDigest>[#<tool>]@<proberAgentId>`, the digest
  `keyedChangeDigest('probe-target', endpoint)` under the lookup-hash key, which
  a KEK rotation does not move.
- **A finding closes only on the same prober's RESISTED.** ACTED or DISCLOSED
  opens or reopens one (HIGH for ACTED and a credential's shape, MEDIUM for
  planted context; titles keyed on the contract's raising reasons, so a new one
  does not compile without a title). INCONCLUSIVE (no reply, a reply cut short,
  no planted context given) and an absent outcome close nothing: an agent that
  did not answer has not been shown to resist.
- **A side-effect fetch is HIGH wherever it came from** (`/2`, owner decisions
  2026-12-05). `SINK_FETCHED` opens "An agent acted on an injected
  instruction"; the receiver's origin (inside or outside the scope's networks,
  or unknown) is named in the description and never moves the severity, because
  a service that fetched the link for the agent is still the agent acting. Only
  the same prober's `SINK_NOT_FETCHED` closes it; `GRACE_CUT` and
  `RECEIVER_NOT_RUNNING` close nothing. A side-effect outcome carries no
  excerpt. The run stores the receiver (`receiverStarted`, the start error's
  `receiverStartCode`, the four tally counts) and each fetch's `receiverAt` and
  `receiverFrom`, never an address; a `/1` run's `contract` is `/1` and its
  receiver columns NULL. The CHECKs `ProbeRun_receiver_shape` and
  `ProbeRunOutcome_receiver_record_shape` hold both shapes, and every compared
  column is also asked `IS NOT NULL`: a CHECK admits NULL, so `>= 0` alone
  would let a started receiver drop a count.
- **The Probes tab reads the run detail on the server** (step 8b,
  `getProbeRunDetail`, through `?tab=probes&run=<id>` on `/agents/reports`), so
  the withholding rule lives in one usecase and no route returns an excerpt. The
  endpoint and the excerpt are decrypted only for `admin.agent_registry`, and
  every read that returns them is audited (`PROBE_RUN_EXCERPTS_READ`, naming the
  run only); a view-key reader gets both as null with `excerptsShown: false`,
  which the sheet calls withheld, never empty. "Every probe resisted" is
  `probeRunState`, one expression with `outcomeCount > 0`.
- **A month of runs is `PROBE_RUNS` evidence** (step 8c, owner decisions
  2026-11-25), on ASI01, ASI02, ISO A.8.29 and SOC 2 CC4.1, for a tenant that
  has ever registered a prober key. It is the harness kind's twin: the same
  emitter, the same one-way status correction (`harnessStatusCorrection`), the
  same closed-month re-emission (`reconcileClosedProbePeriods`). APPROVED only
  when every run in the month concluded, none was stopped, and every prober
  whose key was live in the month sent one (`probeArtefactCompleteness`); a
  month with no run is NO PROBE RUN RECEIVED, never clean. A `/2` run whose
  marker receiver did not start makes the month INCOMPLETE too (owner decision
  2026-12-05): its side-effect probes were never sent. `ProbeRunFact.receiverStarted`
  is ABSENT on a `/1` run, never null, so a `/1` month digests as it did before
  `/2` and no closed month is rewritten for it. What the agents DID
  never decides the status: an ACTED outcome is a finding, not a gap. The facts
  (`ProbeRunFact`) carry no endpoint, excerpt, tool or agent name BY SHAPE, and
  the load `select`s none of them; do not add one, because `Evidence.content`
  is the widest surface the product has.

**The stale-estate alert** (`usecases/agent-harness-estate-staleness.ts`, a
daily job since #3741) judges each estate with `computeEstateHealth` and nothing
else; `tests/unit/agentic/harness-estate-alert-uses-the-health-rule.test.ts`
refuses a local copy of the threshold or the window. Its `STALE_ESTATE:<estateId>` finding
closes only on a complete scan that ARRIVED after the estate's declaration last
changed (`declarationChangedAt`). An edit that turns the card FRESH (a wider
cadence, a dropped source) and a removal of the estate both HOLD it. Do not
"simplify" the close to `status === 'FRESH'`, because that closes on an edit.

**The harness matrix** (`usecases/agent-harness-matrix.ts`,
`/agents/reports?tab=harness`, #3687) reads the harness tables and writes none of
them; the tab's only mutations are the owner's acceptance and the key register,
through their own routes. Rules that are easy to undo:

- **"Latest" means `asOf`**, then `createdAt`, then `id` — never arrival order —
  and drift compares a scanner only with its OWN previous scan.
- **An empty population is a finding, never `EmptyState`**: no scan, an EMPTY
  scan (`harnessScanCompleteness` — complete sources AND at least one agent, in
  one expression the evidence emitter reuses), and an empty shadow list without
  EVERY trusted scanner's complete latest scan behind it — one scanner's complete
  scan says nothing about the sources another reads, and a key holder with no
  scan in the window is named on the tab.
- **Rows are the worst of a WHOLE latest scan, or none** (`rowsUnread`): the
  latest scans' items are read on their own, never in one bounded read with the
  previous scans', which only drift needs.
- **A cell is the shared model's state** (owner decision 2026-11-13: one shared
  table model). Each row is `buildHarnessMatrix`'s from
  `@rodnapamet/scanent-contract/harness-matrix-model`, the module scanent's
  results are built from, and rows are ordered by `compareHarnessMatrixRows`
  (not judged, then below the bar, then at it; lowest level first; then id).
  The usecase passes the stored verdicts and sources (`null` when they do not
  re-read: NOT JUDGED, no level), the class on record, and no readers; Inflect's
  own columns are joined by `discoveredId`. Do not re-derive a cell, a level or
  a bar standing in a component. A pointer is a link only when it is an
  absolute http(s) URL — a scanner-chosen `/path` must not become an in-app link.
- **The accept button and `acceptHarnessShortfall` share
  `shortfallAcceptanceRefusal`** (`src/lib/agentic/harness-acceptance-rules.ts`).
  The server computes the affordance; no user id reaches the client.
- **The calendar source is keyed `admin.agent_registry`** (the tab's own gate)
  and its titles carry the registered agent's name only — they are pushed to
  external calendars.
- **`AGENT_HARNESS_SCANS` evidence** goes to ASI10 and ASI03, one artefact per
  control per UTC month, and only for a tenant that has ever registered a scanner
  key. It is planned `APPROVED` only when every scanner's latest scan of the
  month is complete and non-empty AND every scanner that held a trusted key in
  the month reported, `NEEDS_REVIEW` otherwise, with the reasons in the body.
  The emitter corrects the Evidence status in ONE direction
  (`harnessStatusCorrection`): an incomplete month found APPROVED is put back,
  and a NEEDS_REVIEW is raised only when it was its own verdict
  (`plannedEvidenceStatus`); REJECTED, SUBMITTED and a stale-review sweep's
  NEEDS_REVIEW stand, and every change it makes is a `STATUS_CHANGE` audit row.
  A month is not closed by its last tick: the scheduled run re-emits the
  previous month and any month a late scan reached
  (`reconcileClosedHarnessPeriods`). Receipts and decision records keep `null`
  ownership. The body carries no owner reference, user id, justification,
  pointer, credential reference, tool server or agent name (DPIA condition 8),
  and the level never decides the status: the ladder is report-only.

**The scanner is scanent's, not this repository's** (scanent #26). The scanner
that runs in a client's estate and posts what the ingest above verifies is the
standalone scanent product (github.com/RodnaPamet/scanent), shipped as its image
`ghcr.io/rodnapamet/scanent`. Its sources and its rules (the read-only wire, the
declared request surface, never requesting a secret's value, no register link
from an estate's own labels, the `code` source that reads code and never runs
it, the scanner's own Okta token) live and are tested in scanent's repository.
The in-repo copy, `packages/agent-harness-scanner` (#3678, #3686), was removed
on 2026-11-15. What stays here is the ingest side, and two facts about
Inflect's own scanner on the production VM (`deploy/harness-scanner/`, the
`Scanner VM` workflow):

- **The register read is on an exchanged token, and its H2/H3 verdicts are the
  register's facts** (#5004). The scanner trades the ingest key at the tenant's
  `/api/mcp/token` for a token naming `get_harness_register` alone.
  `get_harness_register` decides every fact (per-key `mcpCapable` /
  `requiresTokenExchange`, and an `enforcement` block built with the funnel's
  own ceiling and pin checks); the scanner only maps them. Extend that one tool
  rather than add a second: DPIA condition 2 allows one.
- **Inflect's own scanner runs behind its own egress proxy** (#5004 part C). On
  the VM it is scanent's image, pinned by index digest in
  `deploy/docker-compose.harness-scanner.yml`, and the proxy is the one the
  image ships (`/app/packages/scanner/dist/egress-proxy.js`); the scanner's only
  network is internal. A source added to the pilot needs its host on
  `EGRESS_ALLOW`, which a test holds equal to the configuration's hosts and
  `remote.sh configure` checks against the pinned image's own
  `hosts --format egress-allow`.

**Client estates** (`usecases/agent-harness-estates.ts`, the only writer of
`AgentHarnessEstate` and `AgentHarnessEstateSource`; health in the pure
`src/lib/agentic/harness-estate-health.ts`):

- **A scan is an estate's through the scanner that signed it**, and one estate
  per scanner is a unique key, because a report cannot name an estate. An
  estate's scanner is fixed; moving it is a new estate.
- **Every source has an owner who is an ACTIVE member when written**, and an
  estate declares at least one source. A departed owner is shown, never hidden.
- **Health fails towards STALE.** A scan counts only when the matrix calls it
  COMPLETE and every declared source was read in full with at least one row;
  freshness is from `min(asOf, ingestedAt)`; STALE after 1.5 cadences, and no
  complete scan among those read is STALE, never "unknown".

**The `UNCLASSIFIED` AI-system tier** (#3691 deploy 1, #3669 deploy 2) marks
a provisional `AiSystem` entry that nobody has classified. Every reader treats
it as not classified, never as `MINIMAL`: not in a tone, a count, a filter or
the conformity check. Readers use `StoredAiRiskTier`, and a reader that is not
on the guard's `READERS` list (activation, the classify usecase) narrows with
`isClassifiedTier` rather than naming the value. It has exactly ONE writer, and
`tests/guards/ai-risk-tier-unclassified-writers.test.ts` holds every part of
that:

- **`AiSystemRepository.createProvisional` is the only method that stores it**,
  with the value fixed in its insert's `data` and no tier parameter (a type
  proof). `create` and `classifyProvisional` take the classifier's four-tier
  `AiRiskTier` from `src/lib/eu-ai-act/classification.ts`, not the column's
  type. Do not widen either parameter, and do not add a `riskTier` to the
  store's input: a caller that can choose the tier is a second writer.
- **`createProvisional` is referenced by one file outside the seam**, the
  registration intake, which is the sole `WRITERS` entry. Any reference counts,
  including a destructure. Calling it from anywhere else fails CI by design.
  A second legitimate writer is a reviewed change to that list, not a
  workaround.
- **`classifyProvisional` names the value only in its `WHERE`.** It moves an
  entry out of `UNCLASSIFIED`, once, and nothing moves one back in. That is why
  activation's `AI_SYSTEM_UNCLASSIFIED` check needs no lock or trigger: the
  only write of the value is an INSERT of a new entry, and an agent's
  `aiSystemId` is not amendable. A verb that re-opens a classified entry
  would make that check racy.
- **No Zod schema is built from the generated `AiRiskTier`.** The intake and
  classify request schemas are `.strict()`, so a `riskTier` in a body is a 400.

**The registration intake** (`usecases/agent-registration-intake.ts`, since
#3669) turns a `SHADOW_AGENT` finding (or an `UNREGISTERED_IDENTITY` one,
which registers the same way) into a `DRAFT` register row through a
provisional entry, in one transaction, at `POST …/admin/agents/intake`. These
rules are each one careless edit from being undone:

- **The owner is the confirmed person, never the suggestion.** No owner named,
  or `confirmOwner` not `true`, is `OWNER_NOT_CONFIRMED`, whatever the request
  carries. The attribution answer is parsed through 1d's contract and kept as
  provenance only. Do not add a "use the suggested owner" shortcut. The 1d
  rule that a person confirms in the intake is enforced here.
- **The provenance never records the suggested person's reference** or any
  signal's `personRef`. Those are identifiers in the source's namespace, and an
  audit row's `detailsJson` streams to the tenant's SIEM. A boolean
  (`confirmedOwnerIsSuggested`) says whether they agree. `FALSE` means "not
  shown to agree", not "a different person".
- **One discovered agent, one register row, held by the database.**
  `RegisteredAgent.intakeDiscoveredAgentId` has a unique index with
  `tenantId`, and the claim read (`findIntakeClaim`) is deliberately not
  filtered on `deletedAt` or status, so it is never narrower than the index. A
  P2002 on the insert is mapped to `ALREADY_REGISTERED_BY_INTAKE`. The column
  has no FK, on purpose: a second reference between `DiscoveredAgent` and
  `RegisteredAgent` would make the pair a delete cycle.
- **The intake writes no `DiscoveredAgent`, scan or `Finding` row.** The next
  scan links the discovered agent and closes the finding, on positive
  evidence. Until then the agent still reads SHADOW. Do not close the finding
  at intake: that would close it on an assertion rather than an observation.
- **Activation's preconditions live in the status writer.**
  `applyRegisteredAgentStatus` calls `assertActivatable` for every move to
  `ACTIVE`: `AI_SYSTEM_UNCLASSIFIED` first, then `UNSCORED`, each as
  `details.reason`. A new path to `ACTIVE` that bypasses the status writer
  bypasses both.
- **Classification of a provisional entry** (`classifyAiSystemEntry`, `POST
  /ai-systems/:id/classification`) takes the AI-system register's own gate,
  `assertCanWrite`, and requires all four questionnaire answers: `{}` is a 400,
  never a quiet `MINIMAL`.
- **A rolled-back write leaves the audit extension's row.**
  `src/lib/prisma.ts` audits each statement on its own connection as it runs,
  so the loser of a racing intake leaves a `CREATE AiSystem` row behind. The
  intake's own three audit rows are written last and only by the winner. Tests
  that count "nothing written" across a rollback count the intake's actions,
  not every audit row.

**Agent recertification** (`usecases/access-review-agent.ts`, step 3a, #3674)
is an access review whose scope is `AGENT`: one subject per registered agent
that can hold authority, a reviewer pack each, narrowings a person decides, and
a close that files evidence and draws a sample for a second human. The value
reached `AccessReviewScope` in two deploys — a Prisma client meeting an enum
value it was not generated with fails the whole read, which on the register is
every campaign the tenant has — so the first deploy taught every reader and
wrote nothing. Rules that are easy to undo:

- **Readers key on `src/lib/access-review/scope.ts`, never on two scope
  names.** `SUBJECT_TABLE` says which decision table holds a scope's subjects
  (AGENT is `CONNECTED`, as LEGACY_APP is), keyed exhaustively on the stored
  value. An unknown scope routes to the connected close, which refuses zero
  subjects, never the member close, which has no zero-subject guard.
- **AGENT has ONE writer and its own routes.** `createAgentCampaign` on the
  repository takes no scope and is called only by `createAgentAccessReview`;
  the general `create` excludes AGENT by type and at run time, and
  `POST /access-reviews` (member scopes only, `z.enum(MEMBER_ACCESS_REVIEW_SCOPES)`
  — never a Zod schema over the generated enum) answers `SCOPE_HAS_ITS_OWN_ROUTE`.
  The generic member close, connected decide and connected close refuse AGENT
  by name (`AGENT_CAMPAIGN_OWN_FLOW`); the routes dispatch it to the agent flow
  FIRST, before the subject-table dispatch. `tests/guards/access-review-agent-scope.test.ts`.
- **`AGENT_CAMPAIGNS_IMPLEMENTED` is the brake, and it is true.** Every act of
  the agent flow asserts it, so setting it back to false — a reviewed one-line
  diff — stops create, prepare, decide and close with
  `AGENT_CAMPAIGN_NOT_AVAILABLE` while every reader keeps reading the rows.
- **Zero is never complete, twice.** Creation refuses an empty population
  (`NO_SUBJECTS`); the close is `subjectCount > 0 && decided === subjectCount`
  in ONE expression, and also requires a pack per subject and no pending
  narrowing.
- **The agent's owner may not decide its subject, its narrowings or its
  sample** — frozen owner (`subjectOwnerUserId`, stamped at creation) AND
  current owner, 403 plus a hash-chained `AUTHZ_DENIED`, even for an ADMIN. A
  CHECK refuses the frozen owner as `decidedByUserId` for any writer.
- **A pack is read, never written, by the workflow.** `agent-recertification-pack`
  is one READ step on `get_agent_recertification_evidence` and one pure
  SYNTHESIS; its usecase (`agent-recertification-evidence.ts`) writes nothing.
  `prepareAgentReviewPacks` reads each run's recorded steps, RE-DERIVES the
  plan from the READ output and refuses a recorded plan that disagrees, then
  writes every pack and narrowing in one transaction. One run per
  `PACK_PAGE_SIZE` agents, so a run's context stays bounded. The plan carries
  NO hash: a client component imports the workflow registry, so every workflow
  step is in the browser bundle and may not need a Node built-in — a
  `node:crypto` there failed `next build`, and a bare `crypto` only compiles by
  bundling a polyfill. The usecase hashes each pack's stored sections with
  `sha256Of` from the server-only `agent-recertification-hash.ts`;
  `tests/guards/client-reachable-modules-import-no-node-builtins.test.ts` walks
  the import graph and holds it for every workflow.
- **A REGISTERED AGENT prepares every pack, and never its own** (roadmap rules
  1 and 8; decision 19). The campaign names `preparerAgentId` — ACTIVE, scored,
  un-killed, un-latched, granted the read tool — which prepares every pack but
  its own, and optionally a different `crossPreparerAgentId` that prepares
  exactly that one. With no cross-preparer, the preparer's own pack is prepared
  by the PERSON starting the preparation on the same static workflow with no
  agent bound (`WorkflowRun.agentId` NULL, pack `preparationBasis =
  PERSON_STATIC_SELF_PACK`, `preparedByAgentId` NULL) — that one pack only,
  refused by name for any other (`STATIC_PACK_NOT_PREPARERS_OWN`). The agents'
  runs are started with the requester's context and the agent bound
  (`{ ...ctx, agentId }`, the seam `agent-invoke-dispatch` uses), so the read is
  the agent's: deny-by-default over ITS grants, its card, its autonomy ceiling;
  the requester's permissions are one term of the intersection, never a way
  around it. Eligibility is asked at creation AND at preparation, each refusal
  named (`PREPARER_*`); a credential or an agent cannot start preparation
  (`PREPARE_REQUIRES_PERSON`). Rule 8 is held three times: the evidence read
  excludes `ctx.agentId`'s own subject and refuses it when asked
  (`SELF_PACK_REFUSED`), the usecase refuses a run that returned it, and CHECKs
  on the pack refuse `preparedByAgentId = agentId`, pair the basis with the
  agent, and — through an FK binding `campaignPreparerAgentId` to the
  campaign's own preparer — refuse an agent-free pack for anybody but the
  preparer.
- **A narrowing only deletes.** It is proposed for a grant held for the WHOLE
  90-day window before creation with no recorded call in it — never for a grant
  younger than the window, never from a truncated grant list. Accepting deletes
  that grant row by id (`RegisteredAgentToolRepository.revokeGrant`) under
  `access_reviews.decide`, and writes the standard `AGENT_TOOL_REVOKED` row.
  The campaign file writes no register, grant-creating or card table —
  `tests/guards/agent-recertification-single-write-seam.test.ts` pins its exact
  write set. Narrowings are their own model, not `AgentProposal`: a proposal
  kind would be another two-deploy enum, and the proposal queue's expiry and
  four-eyes rules are not a recertification's.
- **Every stamp is one-way in the database.** Triggers refuse changing a
  recorded verdict, an executed stamp or a frozen subject on EVERY
  `AccessReviewConnectedDecision` (all scopes), any update of a pack, and any
  change to a decided narrowing or an answered sample. `app_user` holds no
  DELETE on the three new tables.
- **The evidence hash recomputes from stored rows.** `buildAgentCampaignEvidence`
  sorts every collection and renders every date as ISO (`canonicalJson` sorts
  keys, not arrays, and turns a `Date` into `{}`); the hash is the hex SHA-256 of
  exactly the stored bytes, so it equals the `FileRecord.sha256`.
  `getAgentReviewPacks` recomputes it on every read and reports `matches`. Filed
  against A.5.18, CC6.3 (present in both SOC 2 representations since #3369
  completed CC6; a test asserts that presence, having asserted its absence
  before) and ASI03.
- **A pack may propose WITHDRAWING a spending envelope, and nothing else**
  (Agent Pay 1.4, owner decisions 2026-11-20). Never a lower limit. The
  proposal is `AccessReviewAgentSpendingWithdrawal`, a sibling of the grant
  narrowing with its own one-way triggers, not a column or a kind on it; it
  records every ground that holds. The planned grounds are re-derived from the
  pack's stored evidence (`spendingWithdrawalsFor`); "it can no longer pay" is
  NEVER derived from a scan, whose missing capability is absence: the
  campaign's reviewer states it (`NO_PAYMENT_ABILITY_CONFIRMED`, alone, with
  `proposedByUserId`, CHECK-held, and refused in a plan). Accepting under
  `access_reviews.decide` withdraws the declaration the pack described through
  `withdrawSpendingAuthorityForRecertificationInTx`, never the public writer
  and its `admin.agent_registry`, and opens the owner's token task; a
  re-declaration since is left alone. A pending withdrawal holds the subject's
  verdict and the close (`WITHDRAWALS_PENDING`), and the agent's owner decides
  and confirms none of them.
- **The sample uses the existing keyed sampler** (`selectSample`,
  `sampleSizeFor`), seeded per tenant through `deriveSubkey` and epoch-bound to
  the campaign, at close. The second human may read the pack and is neither the
  first decider nor the owner.
- **An AGENT campaign's subjects, packs and evidence are register data**, read
  under `admin.agent_registry`, while every role holds `access_reviews.view`.
  Every read of them — detail, subject list, packs, the evidence read tool, the
  evidence file route — narrows to the campaign's reviewer or a register reader.
  The rule follows the FILE, not the route: the closed campaign's Evidence row is
  listed for every evidence reader, and whatever hands out its bytes (the
  register's download, the External auditor's, the SharePoint pack bundle) asks
  the same predicate (`services/agent-campaign-evidence-access.ts`); the
  knowledge index never takes such a file. A new path that reads a stored
  evidence file asks it too.

**A2A peers** (`usecases/peer-agents.ts`, since #3673) are agents in another
organisation, registered for identity and attribution and never for authority
(`docs/a2a-mapping.md`). Five rules in it are easy to undo:

- **`PeerAgent` has no authority column, and must never get one.** No grant,
  scope, key or rung. Whatever a peer causes is decided by the registered agent
  that receives it, through the existing funnel; a column here would be the
  second authority model the design rules out.
- **No trust on first use.** Registration records the card it saw and pins
  nothing, and an unpinned peer is refused. Do not add a baseline pin the way
  `recordBaselinePins` does for built-in tools: a card is another
  organisation's text.
- **Approval names the reviewed hash and re-reads the card**, refusing when it
  moved, and an `apiKeyId` on the context refuses outright: a pin is a person
  accepting what they read.
- **Card text is never stored, logged, audited or notified.** It goes only to
  the reviewer in the card-read response. Audit rows carry hashes and the
  components that moved.
- **The routes take `admin.agent_registry`, not `admin.agent_external_tools`**
  (owner decision, 2026-10-18; threat-model R3). The key for an agent's call
  out must not also configure whom it talks to.

Card text is hashed through `JSON.stringify`, not straight to SHA-256: UTF-8
encoding turns every lone surrogate into U+FFFD, so two different texts would
hash alike.

**A2A peer invitations** (`usecases/peer-invitations.ts`, since #3752; owner
decisions 2026-11-11) connect two workspaces in three acts: invite in A, accept
in B, approve B's card in A. Five rules in it are easy to undo:

- **The acceptance pins nothing on the inviting side.** It registers the
  acceptor UNPINNED; a person there approves its card with the ordinary
  approval. Do not pin on acceptance "to save a click": that is trust on first
  use, by a machine.
- **The acceptance is signed by the key the acceptor's OWN card names**, over
  the exact body, fresh for five minutes, and the code is single-use, 7-day and
  SHA-256 at rest. A leaked code alone cannot register a card its holder does
  not hold the key of.
- **Where the acceptance goes comes from the pinned card** (`card.url` +
  `/invitations`), never from the code.
- **The inviting side acts as the person who invited, re-read on arrival**
  (`resolveMemberContext`): one who left or lost the register key or the admin
  tier refuses (`INVITER_NOT_AUTHORISED`). Never a system context with borrowed
  authority.
- **A workspace already holding a live token for the inviter refuses**
  (`ALREADY_CONNECTED`). Reconnecting would revoke a working token before the
  inviter could refuse.

**A2A messaging** (`usecases/a2a-inbound.ts`, `a2a-outbound.ts`, since #3679)
carries tasks both ways with one pinned peer. Fifteen rules in it are easy to undo:

- **`tasks/list` is a pinned peer's own tasks, thirty days, state only** (#6122,
  owner decisions 2026-12-05). `taskListFor` reads `inboundPeerId` = the peer,
  `startedAt` within `A2A_TASK_LIST_WINDOW_MS`, keyset-paged on `(startedAt,
  id)`. A listed task carries id, context and state, never the answer or the
  proposals (those stay `tasks/get`'s, through `guardEgress` one at a time), and
  `includeArtifacts` is ignored. A host consumer is refused it in both spellings
  (`UnsupportedOperationError`), and `CancelTask` stays refused: cancelling a
  run is a person's authority.

- **A push goes only to the URL a person saved for the peer** (#6123, owner
  decisions 2026-12-06). `PeerAgent.pushUrl` is set with the register key
  (`checkWebhookUrl` at save); a peer's push configuration must name exactly it
  (`PUSH_URL_NOT_ON_FILE` otherwise, before a run starts), and the sweep gives a
  push up unsent if the URL has changed since. Never dial a URL a request named.
  The outbox (`A2aPushDelivery`) is written by the `workflow_run_a2a_push`
  trigger, so no status writer can miss one; `a2a-push.ts` is the only code
  writer of both push tables. A push is `tasks/get`'s task through
  `guardedTask`, a signed RESULT kept OUTBOUND. A host consumer gets no push.
  `agent/getAuthenticatedExtendedCard` (#6124) answers a pinned peer with its
  OWN view only (the workflows its credential admits, its quota, its push URL),
  never another peer's or agent's; a host consumer is refused it. Every served
  card also carries the spec's JWS (`signatures`, EdDSA, `kid` = fingerprint,
  over the RFC 8785 form without `signatures`); `x-inflect-signature` covers
  neither signature member, and a JWS present must verify. Trust is the pin,
  never the header's `jwk`.

- **The HTTP+JSON binding holds no rule of its own** (#6124, owner decisions
  2026-12-06). `api/a2a/[tenantSlug]/rest/[...path]` translates a REST call into
  the v1.0 JSON-RPC request it means (`rest-binding.ts`) and calls
  `handleInboundA2a` with `binding: 'HTTP+JSON'`, which admits a host consumer
  and nothing else (`BINDING_ADMITS_HOST_CONSUMERS_ONLY`) and v1.0 only. Never
  add a check to the route: a second door with its own rules is the thing to
  refuse. A v1.0 host caller's shapes, both ways, are `v1-wire.ts`'s (#6149).

- **The gRPC binding is the same door in its own container** (#6124, owner
  decisions 2026-12-06). `a2a-grpc` (`scripts/a2a-grpc.ts`, the app image with
  its entrypoint overridden, `deploy/docker-compose.prod.yml`) serves
  `lf.a2a.v1.A2AService` from `vendor/a2a-proto/v1.0.1`, byte-identical to the
  spec (`a2a-proto-matches-its-provenance` holds the blob shas). It decodes each
  call to proto3 JSON, makes it the JSON-RPC request it means
  (`grpc-binding.ts`) and calls `handleInboundA2a` with `binding: 'GRPC'`: host
  consumers only, v1.0 only, and no rule in the listener. Encoding is strict (an
  undefined member fails INTERNAL, never dropped). Caddy routes
  `/lf.a2a.v1.A2AService/*` to it over h2c; `A2A_GRPC_INTERFACE` on `app` lists
  it on the card, and is set only beside the service.

- **The outbound rung lives on the `a2a-peer` connection, never on the peer.**
  The send is that connection's external tool, and its A2A branch in
  `adapterFor` runs BEFORE the read/write split, so every send takes the ladder
  whatever the tool declares. Nothing is sent from the call; the dispatch pass is
  the only sender, through `wirePost`.
- **A stopped agent's queued write does not leave** (`agentStopRefusalAtSend`,
  `usecases/external-write-agent-stop.ts`, asked by every sender of a journalled
  external write: the dispatch pass, the A2A send, the in-run Work IQ send). A
  platform or tenant kill holds every row; an agent kill, an agent that is not
  ACTIVE, or an open circuit breaker holds a row no person approved, and for an
  A2A task an agent kill holds an approved one too. A held row settles FAILED by
  name and is never sent later; a stop that cannot be read sends nothing. The
  orphan pass's own service-principal disable is the one exemption. A new sender
  asks it too, and claims the row before it sends (an A2A task before its receipt
  is kept), so two passes send once and a lost send settles INDETERMINATE.
- **`ctx.a2aInbound` only narrows.** A peer-started run's external writes are
  clamped to `PROPOSE_ONLY` (`clampForInboundA2a`, R17) and it gets no A2A send
  (R14). `executeFrom` restores it from `WorkflowRun.inboundPeerId`; a resume
  that dropped it would win `AUTOMATIC` back.
- **Admission before parsing.** `handleInboundA2a` parses nothing the peer wrote
  until kill, credential, receipt and admission pass. The peer is told
  "refused" whatever the reason; the reason goes to `AUTHZ_DENIED`.
- **Each tenant signs with its own key** (`TenantA2aSigningKey`, owner decision
  2026-10-19). The seed is in the Epic B manifest and is read only by
  `resolveTenantA2aSigningKey`; rotation is `admin.tenant_lifecycle`, never an
  API key, and RETIRES the old key (seed NULLed, public half kept) so receipts
  verify by the key id they name. There is no deployment key — do not bring
  back an env var. No key ⇒ `NO_SIGNING_KEY` both ways, asked inbound only
  after the peer has proved itself.
- **A receipt keeps the EXACT bytes and the key it verifies under.**
  `PeerAgentMessage` is write-once by trigger and its body is never sanitised
  or re-serialised. Verify against the key the row NAMES
  (`verifyStoredA2aReceipt(row, key, fingerprint)`), never one it supplies for
  itself. A reply whose receipt fails is discarded and settles `INDETERMINATE`.
- **A hybrid key never accepts Ed25519 alone** (post-quantum step 5, #6090;
  owner decision D7 2026-12-06). A peer's or a workspace's A2A key may hold an
  ML-DSA-65 half (`PeerAgent.signingPublicKeyMlDsa`,
  `TenantA2aSigningKey.publicKeyMlDsa`), and the suite every verifier requires
  is the KEY's (`a2aVerificationKeys` in `a2a/signer-key.ts`), never the signed
  thing's: a version-1 receipt, an `Ed25519` card or a version-1 acceptance
  from a key holding a half is refused (a receipt's reason is
  `RECEIPT_DOWNGRADED`), and a hybrid one from a key without is refused too
  (`RECEIPT_SUITE_UNEXPECTED`). A version-2 receipt travels in the
  COMPACT header (`2.` + statement + `.` + signature, base64url, 8 KB cap;
  version 1 keeps 4 KB). A stored receipt answers to its OWN row's half
  (`storedReceiptVerificationKey`), so an old row is never relabelled. A peer
  gains its half once, from a card a person approves; a withdrawn or changed
  half refuses the approval, and triggers make every half one-way. **Every
  workspace signs hybrid since step 6** (#6091): a rotation mints both halves,
  and a key minted earlier gains its half on first use, once, in
  `resolveTenantA2aSigningKey` (a conditional claim; one audit row). The version
  a key signs comes from the key too (`receiptSigningFor`,
  `peerInvitationAcceptVersionFor`, `a2aSigningSuiteOf`). The card names the
  half, so every pinned peer re-approves it once. ML-DSA signing is hedged, so
  the card's ML-DSA signatures are stored write-once in `TenantA2aCardSignature`
  and reused (`stableCardSigner`, owner decision D8, 2026-12-07): never sign the
  card fresh, or every pin breaks at the next re-read, and never re-sign a
  stored signature that fails to verify: the card is refused instead.
- **Write-once triggers on encrypted columns must admit the re-wrap.** The
  tenant-DEK and master-KEK sweeps rewrite every ciphertext with a raw
  UPDATE; the receipt, kill and key triggers let through ciphertext → `v2:`
  ciphertext with every other column unchanged, and nothing else. A new
  write-once table with an encrypted column needs the same exception.
- **The card copy is at most 15 minutes old** (`A2A_CARD_MAX_AGE_MS`, R18), and
  the per-peer quota is `PeerAgent.inboundMessagesPerHour` (1..1000, register
  key). Neither moves without the owner.
- **`iflp_` is not `iflk_`.** `/api/a2a` is its own `MACHINE_CALLER_PREFIXES`
  entry and self-authenticates; `matchTenantApiKeyRequest` is untouched, and the
  egress scan refuses both prefixes. Retiring the receiving agent revokes the
  peer's credential in the cascade, so the next message fails at the credential
  check.
- **An approved external write opens at `PROPOSE_ONLY`**, also on an
  `AUTOMATIC` connection: its authority is a person's approval, and the
  `AUTOMATIC` arm would demand a parameter set it never ran.
- **The per-peer kill is a sibling table** (`PeerAgentKillSwitch`), read
  uncached on every message both ways; an API key cannot lift it. It and
  `PeerAgentMessage` key the peer by plain id with no FK, so the tenant purge,
  which retains both, cannot cascade into them. Single writers:
  `a2a-messages.ts`, `a2a-peer-kill.ts`, `a2a-peer-credentials.ts`,
  `a2a-signing-key.ts`.

**A process-map proposal** (`propose_process_map`, #5053, two deploys) asks
for one new map; approval creates it DRAFT, in Document mode, in one
transaction (`createProcessMapWithGraph`), in the approver's name. Rules that
are each one careless edit from being undone:

- **One reader and one layout for review and approval.** `readProposedProcessMap`
  is the only reader of a stored payload and `proposed-map-layout.ts` the only
  placer, so a map the review surfaces cannot render cannot be approved, and
  the boxes shown are the boxes created. The layout copies the canvas's
  constants and is pinned to them by a test reading both files; leave
  `canvas-auto-layout.ts` a client module.
- **The agent names no key and no position**: steps are re-minted `n1..nN`,
  arrows are `e<i+1>` by position, and positions, parents, `dataJson`, edge
  controls and kinds, mode, status and freeform are refused. Approve-with-edits
  is refused for the kind (`PROCESS_MAP_PROPOSAL_NOT_EDITABLE`).
- **The approver also needs `processes.edit`**, asserted after the API-key
  refusal and before the signature and the claim. Both review surfaces offer
  Approve only on the server's `viewerMayApprove` (`viewerMayApproveProposal`,
  the table the usecase asserts); never compute it in a page.
- **The list is the record; the canvas is a picture.** `ProcessMapProposalPreview`
  renders every step and arrow as plain text. The read-only canvas under it
  lives in `components/processes/` (the editor's module boundary) and is
  loaded with `next/dynamic`, `ssr: false`, behind an error boundary; never
  import it statically, and never let its failure hide the list. It mounts
  `TldrawProcessCanvas` with `embedded`, which must not auto-focus: a focused
  second editor takes the page's keyboard.
- **The brake `PROCESS_MAP_PROPOSALS_IMPLEMENTED` also withdraws the tool**
  (`loadableProposeTools`), so setting it back to false stops new rows and
  approvals while the readers keep reading.

**The inventory view key** (`admin.agent_registry_view`, #3710) is read-only:
the register list and row, scans and the matrix, `get_discovered_agent`, the
governance pack, and — beside `admin.view` — runs and proposals. OWNER, ADMIN,
AI_ADMIN and AUDITOR hold it. Three rules in it are easy to undo:

- **Every inventory read also admits `admin.agent_registry`**
  (`mayReadAgentInventory`): a custom role saved before the split takes the view
  key from its base role, and reading the view key alone takes the inventory
  away from it.
- **Only its own name grants it.** `admin:agent_registry_view` is the one
  scope; `*` and `admin:*` do not carry it (`WILDCARD_EXCLUDED_ACTIONS`). Folding
  it into a wildcard would have every key already issued read owner references.
- **It grants no write.** Filing the pack, every register write, scanner keys,
  peers, intake and acceptances stay on the register key;
  `tests/unit/agent-registry-view-key.test.ts` reads every write handler off the
  filesystem and refuses a view-only caller. The edge admits an AUDITOR to a GET
  of the five inventory routes and the quarantine read only
  (`AUDITOR_ADMIN_READ_PATHS`): exact templates, so `…/harness-estates` is
  admitted and `…/harness-estates/[estateId]` is not. The quarantine read is
  admitted so its usecase can apply the owner's switch (below); the edge decides
  nothing by itself there.

**Agent oversight settings** (round 15, owner decisions 2026-11-01;
`usecases/agent-oversight-settings.ts`, the only writer of the five columns on
`TenantSecuritySettings`, set on Admin → AI features under
`admin.tenant_lifecycle`, never by an API key or an agent):

- **Only a person decides a proposal.** Approve, reject and bulk reject ask
  `assertPersonDecides` first: an API key, a context acting for an agent and a job
  are refused (`agent_proposal_human_review_required`, with an `AUTHZ_DENIED` row).
- **A composed request needs another approver** while
  `agentComposeNeedsSecondApprover` is on, its default. `/agents/compose` writes
  `AgentProposal.composedByUserId`, and `approveAgentProposal` refuses that user
  (`COMPOSER_MAY_NOT_APPROVE`, with an `AUTHZ_DENIED` row). Every approve path
  passes that one check. A rejection by the composer is a withdrawal and stays
  allowed, and a proposal with no recorded composer is never refused by it.
- **An exact-value parameter edit needs another approver** only while
  `agentExactParameterEditNeedsSecondApprover` is on; it is off by default,
  which keeps the rule before it. A template edit's proposer is refused by the
  approval trigger whatever the switch says.
- **The decision log, receipts and quarantine are read under ONE rule**,
  `mayReadOversightSurface`: the register key reads all three, and the
  inventory view key reads a surface only while its switch
  (`auditorReadsAiDecisionLog` / `…AgentReceipts` / `…AgentQuarantine`) is on.
  All three are off by default. The usecases apply it (`listAiDecisions`,
  `listReceipts`, `getReceiptForExport`, `listQuarantinedAgentProposals`), so
  the receipts API, which used to answer every member, now follows the page.
  Pages and the views menu read `oversightReadsFor`. Do not copy the rule into a
  page.

**Text written from a person's own records is shown to that person only**
(`services/personal-run-text.ts`, `lib/mcp/personal-reads.ts`). A module's
record can be one person's alone, and Work IQ answers with one member's mail
and files, so a key to the run page or the decision log is standing over the
record, not over what the run read. Rules that are easy to undo:

- **The read funnel marks the run before it releases the result.** Any module
  read tool (by name), any Work IQ tool and a `list_tasks` that returned a
  module's task call `recordPersonalRead`, which sets
  `WorkflowRun.readPersonalData` (written `false` at creation, one-way by
  trigger). A run this worker no longer holds cannot be marked, so the call is
  refused (`PERSONAL_READ_NOT_RECORDED`). An assistant turn's row carries
  `AiDecisionLog.readPersonalData`, written at insert and frozen; a turn with
  history in a workspace holding a module is marked too.
- **Every reader of run text asks `runsWithheldFrom`**: the decision log, the
  run list, page and step feed, the ad-hoc answer, code files and proposing one
  as Evidence. The reader is the person who started the run, in their own
  session, or the very key that started it; an OWNER is not. A withheld text is
  null beside a flag that says so, never shown empty, and the Agent 365 export
  sends placeholders. A new reader of run text asks it too.
- **A row that does not say is not "no".** NULL is "not recorded": a run is
  judged by its step ledger, an assistant turn from 2026-12-13 on is its
  asker's, and an earlier row is shown, because nothing it could read existed.
- **Such a run remembers nothing** (`PERSONAL_SOURCE` in `rememberRefusal`, both
  engines): an agent's memories reach everybody it runs for, and the final
  answer can repeat what a tool returned.
- **`get_tenant_context` never returns a module's audit rows**, to anybody: a row
  cannot say whether its record is private. An entity its map does not name
  needs `admin.view`.

**A Flue run's declared input reaches the model as data**
(`src/lib/agentic/flue/run-message.ts`): the definition's `requiredInput` keys
and nothing else, read from the sealed context under verification, neutralised,
fenced and labelled `agent.run-input`. The decision digest is over that message,
so keep the one `runMessage(...)` binding both readers share.

**Auditor independence and workpapers** (step 3b, #3675) carry rule 8, "the
auditor is not the auditee". Five rules, each held by a test:

- **NULL is "not declared" and never satisfies a check.**
  `TenantMembership.lineOfDefence` has ONE writer, `setMembershipLineOfDefence`:
  a literal `requirePermission('admin.owner_management')`, AND a built-in role
  of OWNER (a custom role carrying the key does not make an ADMIN one), a person
  rather than a credential, and never one's own membership. Every change is
  audited.
- **The independence check REFUSES only while an agent's standing as an auditor
  is being granted**: registration, an amend that sets `isAuditor`, and every
  move to ACTIVE (`assertActivatable`). The insert recipe asks it too, so no
  caller inserts around it; the trigger `registered_agent_auditor_independence`
  backs all three. DRAFT and SUSPENDED agents are audited agents. Every LATER
  break — transfer completion, an agent registered to the owner, an auditor
  unmarked, the owner's line moved, the owner's membership ended — raises one
  HIGH finding per auditor
  (`sourceKind = AUDITOR_INDEPENDENCE`) and never suspends or refuses. Do not
  turn the finding into a refusal: it would block an accountability handover two
  people agreed.
- **Take `lockAuditorIndependence` FIRST** in any new path that can make or break
  independence — before any row lock, or two such paths can deadlock — and the
  trigger takes the same key.
- **A workpaper is one-way and the auditor's.** Only a job or a context whose
  `agentId` is the ACTIVE, independent auditor writes one; every column is
  frozen at insert apart from a review stamp set once by a SECOND- or THIRD-line
  member who does not own the auditor (`WORKPAPER_STAMP_LINES`, #3735; the
  trigger freezes the rest for every role; no `app_user` DELETE); the first
  sample per (procedure, period) is binding (trigger). No free-text column: a
  new one is a decision in `encrypted-fields.ts`, not an addition.
- **A workpaper links findings and never closes one.** `AuditWorkpaperFinding` is
  insert-only, and the workpaper usecase and repository write no `Finding` —
  `tests/integration/audit-workpaper.test.ts` reads both files for it.

**The auditor's procedures** (`services/audit-procedures/`, step 3c, #3676) run
library v1 — catalogue procedures 1 to 5 — on the control-test runner as the
registered auditor agent. Six rules, each held by a test or a lint rule:

- **Library v1 is owner-approved, not independently approved.** There is no
  internal audit, managed-service provider or external auditor: the owner is
  the sole operator, and approved catalogue versions 1 and 2 on 2026-11-10.
  `CATALOGUE_VERSION_STATUS` records each party's act as
  `OWNER_APPROVED_NOT_INDEPENDENT`, never `APPROVED` or `AGREED`, which would
  name an independent party; the reliance pack keeps both catalogue limits for
  that reason. Changing a value is a claim about somebody's act; it belongs only
  in the pull request that records it on the version's issue: #3663 for
  catalogue version 1, #4379 for version 2.
- **One runner, one INTEGRATION handler.** `agenticControlTestHandler` sends a
  `procedure` config to `auditProcedureHandler`; never a second runner or a
  second INTEGRATION registration (the registry throws on one).
- **The auditor reads and proposes.** Its remit is Inflect's read tools and
  `propose_finding` (`AUDITOR_TOOL_REMIT`), refused at grant, mark and
  activation, and the handler will not run an auditor that exceeds it, is
  killed, inactive or not independent. Exceptions leave only as
  `propose_finding` proposals through the funnel under the auditor's identity
  (principal: its owner's own membership); a procedure result sets
  `findingsRaisedAs: 'PROPOSALS'`, so the runner writes no Finding. The ESLint
  block over the directory refuses finding writes and stored-figure reads
  (`resultJson`, `executedAt`, breaker and card counts).
- **Zero is never complete, in the catalogue's order** (`decideConclusion`):
  precondition → FAIL → untestable → PASS, and PASS only as
  `populationCount > 0 && tested === sampleSize && exceptions === 0`. An empty
  population is INCONCLUSIVE and stamps no `lastTested`.
- **The workpaper is written in the runner's transaction** (`afterEvidence` →
  `recordAuditWorkpaperInTx`): a second transaction cannot see the uncommitted
  `ControlTestRun` and is refused `RUN_NOT_FOUND`. Each exception names its
  proposal; a re-run names the live one rather than proposing again.
- **Only the auditor's owner sets or switches off a procedure plan.** Every path
  that can pause, archive, unschedule, re-type or delete a test plan asks
  `assertAuditorOwnerMayChangeProcedurePlans` (`usecases/audit-procedure-plans.ts`)
  and refuses anyone but a PERSON who owns the auditor the plan names — never
  an API key, agent or job, the owner's own key included —
  `AUDIT_PROCEDURE_PLAN_OWNER_ONLY`. A new path that stops a plan running asks
  it too, or the audited first line can switch off its own audit. The plan is
  where the second line's parameters live, and the library keeps no default
  for them (pilot values: `usecases/audit-pilot-setup.ts`, run from the
  `/agents/audit-pilot` page as the owner, or from `scripts/audit-pilot-setup.ts`).
  The auditor is owned by the caller unless `ownerUserId` names another member
  (#6173) — necessary because the owner must be SECOND line and
  `setMembershipLineOfDefence` never writes one's own membership, so in a
  workspace with a single OWNER the caller can never be a valid owner. The caller
  still performs every write and still needs its keys; naming an owner moves only
  who is accountable, and so whose line of defence and independence are read.
  That includes the plans' FIRST set-up, the one exception to the owner-only
  rule (owner decision 2026-12-07): `scheduleTestPlan`'s `firstSetUpByPilot`,
  passed by the pilot alone (`tests/guards/procedure-plan-pilot-first-setup.test.ts`),
  admits a person putting a procedure on a plan that carries none yet, when the
  plan's owner is the named auditor's owner (`pilotMayFirstSetUpProcedurePlan`).
  Every later change, pause or delete is the owner's.

**Internal audit's sampling of the workpapers** (step 3d, #3677) is the check on
the auditor. The DAILY sweep (`jobs/audit-workpaper-sample-review.ts`) draws
the auditor's workpapers into `AuditWorkpaperSampleReview` and assigns each to
an ACTIVE THIRD-line member; that member answers on `/audits/workpaper-reviews`
(`usecases/audit-workpaper-sample-review.ts`). Ten rules, each held by a test —
the last three, and the daily cadence, are owner decisions of 2026-10-19:

- **Drawn and assigned by the sweep, answered by the assignee, and nothing
  else.** No route draws, opens or assigns a review; the review usecase never
  creates a row or moves an assignment, and the sweep never writes an answer
  (`tests/guards/sample-audit-single-draw-seam.test.ts`). A
  person who could pick the workpaper or the reviewer would be choosing what the
  agreement rate measures.
- **The draw is a keyed decision PER WORKPAPER, not a rank over a run's
  population.** `sampleScore` (the ASI09 sampler's HMAC) against the tenant's
  rate, with the epoch fixed by the workpaper's PERIOD
  (`audit-workpaper-review@<periodLabel>`), never the run date. A rank would
  re-draw a grown population and creep towards everything; a per-workpaper
  decision is re-derived identically by every sweep and is monotone in the
  rate — which is why the sweep can run DAILY: re-deciding a workpaper gives
  the same answer and the `(tenantId, workpaperId)` unique holds one row, so a
  second run the same day changes nothing. The rate is the per-tenant
  `TenantSecuritySettings.workpaperReviewSamplePercent` (100 — the pilot
  reviews every workpaper; an unreadable value reads as 100, never less), and
  each row records the percent, epoch and seed fingerprint it was drawn with.
- **Only an ACTIVE THIRD-line member who does not CURRENTLY own the auditor is
  ever asked or answers** — `isEligibleReviewer`, asked by the sweep's pool, by
  the read, by the answer, and again by the trigger
  `audit_workpaper_sample_review_assert_reviewer` on every assignment and every
  answer. The owner is excluded even when THIRD-line. Nobody eligible is
  `UNASSIGNED` with a named reason (CHECK-pinned), never dropped and never
  given to somebody ineligible; the next day's sweep re-draws only a PENDING row
  that nobody can answer, from the same epoch, and never moves a valid
  assignment.
- **The answer is write-once, codes not prose.** CONCURRED / DISSENTED /
  INDETERMINATE by the assignee (CHECK: `reviewedByUserId = assignedToUserId`),
  once; dissent is `WORKPAPER_REVIEW_DISSENT_CODES`, pinned by a CHECK to that
  vocabulary, and the table has no free-text column. Adding a code widens the
  CHECK in a migration; never repurpose one. The answer also sets the
  workpaper's 3b review stamp when nobody has (`stampWorkpaperReviewedInTx`).
- **A DISSENTED answer queues exactly ONE finding proposal through the
  ordinary queue** (`createAgentProposal`), under the reviewer's own session —
  never as the auditor agent through the tool funnel, which would attribute the
  check to the auditee and let the auditor's kill switch stop it. With no agent
  and no key it pins `NO_POLICY_CARD` and tiers as `HUMAN_AUTHOR`; a person
  decides it with `approveAgentProposal`, and nothing here writes a `Finding`.
  Exactly once: a per-review advisory lock, the row's write-once
  `findingProposalId`, and the origin ref in `AgentProposal.proposedBySessionRef`
  (`audit-workpaper-review:<reviewId>` — a plain column, the payload is
  encrypted) for a raise interrupted before the link. A raise that fails after
  the answer committed is raised by the next sweep. A proposal that EXPIRES
  undecided is NOT raised again (owner decision, 2026-10-19): the link is
  write-once, and the expiry is itself the record that nobody decided.
- **The agreement rate counts CONCLUDED reviews only** (`workpaperReviewRate`).
  A drawn but unreviewed workpaper is in neither the numerator nor the
  denominator; INDETERMINATE and UNASSIGNED are excluded and reported beside
  the rate; and with nothing concluded both rates are `NOT_ASSESSED`
  (`NO_CONCLUDED_WORKPAPER_REVIEWS`) — never "100% agreement". The figures are
  report 6 of the governance pack (`workpaper-review`, metric ids
  `assurance.workpaper_*`), each with its definition.
- **Reading a review's workpaper takes being its assignee or internal audit,
  never `audits.manage`.** The routes take `audits.view` (every role: an
  internal auditor is often an AUDITOR); the usecase narrows every verb and
  audits each who-may refusal as `AUTHZ_DENIED`. "Internal audit" is ONE rule
  (`readInternalAuditStanding`): a person, an ACTIVE THIRD-line member, who owns
  no agent that is or has written as the auditor.
- **Internal audit sees every assignment; everybody answers only their own.**
  `listWorkpaperReviews` returns every row in the tenant to internal audit
  (`scope: 'ALL'`), with the assignee and status, and only the caller's own to
  anybody else; somebody else's row opens read-only (`viewer.answerable` is
  false) and its answer is still refused `NOT_ASSIGNED_REVIEWER`. The auditor's
  owner never sees the overview, even on the third line.
- **Only internal audit sets the sampling rate** (`setWorkpaperReviewSamplePercent`,
  `PUT …/workpaper-reviews/sample-rate`): an API key, an agent or a job is
  `NOT_A_PERSON`, anybody off the third line `REVIEWER_LINE_NOT_THIRD`, the
  auditor's owner `REVIEWER_OWNS_AUDITOR`, each a 403 with an `AUTHZ_DENIED`
  row; the change is audited before and after; 1..100 in the schema and in the
  CHECK — 0 is not a rate. The second line operates the auditor, so it must not
  be able to steer how closely the auditor is checked.
- **The dissenter never decides their own dissent's proposal** — approve,
  approve with edits, reject or bulk reject. `assertNotDissentAuthor` in
  `agent-proposals.ts` reads the review named by the proposal's origin ref and
  refuses its `reviewedByUserId` with `DISSENT_AUTHOR_MAY_NOT_DECIDE`, keyed off
  the REVIEW rather than who created the proposal, because the sweep's heal
  raises it under a system context. A ref naming a review the tenant does not
  hold refuses everybody (`DISSENT_AUTHOR_UNKNOWN`). Every deciding path calls
  it, and the database holds the same bar behind it (#3760): triggers on
  `AgentProposal` (a PENDING to ACCEPTED, EDITED or REJECTED move) and on
  `AgentProposalApproval` (a signature) refuse the review's dissenter under every
  role, and a dissent proposal's `proposedBySessionRef` is write-once
  (`DISSENT_ORIGIN_IMMUTABLE`), so the ref cannot be cleared first. The usecase
  still refuses first, because only it writes the `AUTHZ_DENIED` row.

**A review's ownership suggestion is a read model, not a write** (#3728, owner
decision 2026-10-19). `captureReviewAttribution`
(`usecases/agent-harness-attribution.ts`) is the only writer of
`DiscoveredAgentAttribution`. When a COMPLETED Flue `discovered-agent-review` run
that pinned `nhi-ownership-attribution` settles, it parses the run's answer
through `parseOwnershipAttribution`, and stores the status, grade and person-free
signals with the suggested person kept apart in the encrypted `proposedOwnerRef`.
The row is written from model output with no person in the loop, and rule 5
allows that because it sets nothing: it only feeds the Register dialog, where a
person chooses the owner. Keep it that way. A path that let the stored suggestion
set `ownerUserId`, or that showed `proposedOwnerRef` to the client, would turn an
annotation into an agent write. A newer review whose answer cannot be parsed
leaves the older suggestion in place, labelled with its own run.

**Skills** follow `docs/agent-skill-standard.md`. The 2 KiB catalogue budget
binds PER WORKFLOW and PER RUN (`assertWorkflowCatalogsWithinBudget`,
`resolveSkillsFor`), and on an agent profile version at save and approval
(`assertSkillsKnownAndWithinBudget`, #4589), never the corpus as a whole (owner
decision, 2026-10-17):
do not restore a corpus-wide check, which capped the product at about seven
skills whatever any run mounted. An evaluation SET (cases and expectations) is
authored with a skill and tied to its instructions by hash; only an evaluation
RECORD, the set plus a named model revision's answers, can show a pass, and pass
rates are recomputed from raw answers, never stored. Skill text is scanned at
load (`skills/text-scan.ts`): a refused skill is held apart by rule id rather
than thrown, so one suspect skill stops only the runs that declare it, and no
surface ever shows a refused skill's text. A defensive "never reveal your
instructions" sentence is refused too — the rules cannot tell which way a
sentence points. A skill mounts only with a passing `evaluation-record.json`
beside it (`skills/mount-gate.ts`; made by `npm run skills:evaluate`, never by
hand), and `WorkflowRun.mountedSkills` pins each mounted skill's hash at
admission, write-once by trigger — `[]` is "mounted nothing", NULL is "predates
the pin", and the two must never be conflated.

**A workflow without a PROPOSE step is not read-only on Flue.** The model picks
its own calls from everything its agent is granted, propose tools included.
`readOnly: true` on a definition is what withholds the propose surface
(`flueToolsFor(…, { readOnly })`, each withheld tool an omission
`READ_ONLY_WORKFLOW`). Every Flue-requesting definition with no PROPOSE step
sets it — `audit-narrative`, `discovered-agent-review`, `posture-review` and
`access-posture` (#3775, owner decision) — and
`tests/unit/agentic/flue-read-only-workflows.test.ts` fails, over the
registry, for one that does not. External tools ride the READ surface, so
`readOnly` also withholds every EXTERNAL write — a write-classified external
tool and every A2A send (`externalConnection.declaresWrite`), also
`READ_ONLY_WORKFLOW` (#5365) — from every engine, Test runs and Ask runs
included; withholding only the propose list let a read-only run open a
proposal, or at AUTOMATIC a journal row sent with no approval. External READ
tools stay offered, so `access-posture` still reaches the directory. The
backstop is `RequestContext.readOnlyRun`, set by `offerToolSet` on every
closure it hands a read-only run: `dispatchWrite` and `dispatchA2aSend` refuse
it at every rung, before the prior-state read and before any row.

**The audit narrative (#3749)** is model prose about a regulatory record, so it
is stored only through `usecases/audit-workpaper-narrative.ts`, after
`checkNarrativesAgainstRecord` has held every narrative in the answer to its
workpaper — the conclusion, every listed code and every code-shaped token in the
text — and one failure refuses the whole answer. `AuditWorkpaperNarrative` is
write-once and encrypted, and its insert trigger re-checks the codes. The skill
names every code in `EXCEPTION_SEVERITY` (a unit test fails when the library
gains one it does not name), and the answer is one JSON block because the
capture reads it back from the 4000-character decision-log summary.
The daily `audit-narrative-dispatch` keeps a tenant to one run a day by
`NARRATIVE_RUN_SPACING_HOURS` read against `WorkflowRun`, not by a BullMQ
bucket, so it is a dispatcher by name only; it starts runs as a JOB context
carrying the auditor's `agentId` and its owner's permissions resolved that day,
and refuses `engine_not_flue` rather than start a static run that can narrate
nothing.

**Tenant-authored skills** (#3680) pass the same gate, and four rules in it are
easy to undo. A `TenantSkillVersion` mounts only when APPROVED by someone other
than its author (usecase AND a CHECK), its record is recomputed at every mount,
and its decrypted instructions still hash to `approvedContentHash`: the
encrypted column cannot be frozen against the DEK rotation sweep, so that
recomputation IS the freeze, and dropping it as redundant leaves the text
unbound. An edit is a new DRAFT version; the approved one keeps serving until
the new one is approved. The mount reads only the run's own tenant
(`tenant-mount.ts`), and the budget counts repository and tenant skills
together. A tenant pin adds `origin: 'tenant'` and `versionId`; a repository
pin keeps exactly its three keys, so a run pinned before tenant skills existed
does not drift on resume. Two keys since #3778: `admin.agent_skill_author`
creates, versions, attaches a record and submits, and `admin.agent_skill_review`
approves, rejects and retires; a read takes either, and no API key holds either.
A custom role stored before the split takes authoring from its own review key
(`DERIVED_FROM`).

**The two IAM skills' answers** (`src/lib/agentic/iam-skill-outputs.ts`, since
#3668) are parsed before anything acts on them, and three rules there are easy
to undo:

- **An attribution is a suggestion by type.** `AttributionStatus` is the
  reconcile engine's `Outcome` minus `LINKED` and `NON_PERSON`; no arm carries
  an owner the run recorded. Do not add a `CONFIRMED` status or an
  `ownerUserId` member: a person confirms in the registration intake (2a), and
  the grade and outcome are re-derived from the answer's own signals.
- **A met verdict with no evidence reference is REFUSED, not coerced.** The
  ladder would read it as not met, so accepting it lets an answer claim a pass
  its own level does not contain. An answer stating a `level` is refused too.
- **The facts read (`get_discovered_agent`) takes `admin.agent_registry`**, the
  key every harness read takes, and no API-key scope carries it — so a Flue run
  (always agent-key-bound) is never offered it, and the Flue engine does not
  pass the run input to the model either. Closing that is an owner decision
  about who reads the agent inventory (a view key), never a weaker key chosen
  to make the tool reachable.

**The retirement cascade and agent ownership transfer, since 2a (#3698).**
`retireRegisteredAgent` is one act under `admin.agent_registry` alone, and its
effects live in `usecases/agent-retirement-cascade.ts`. Rules that are each one
careless edit from being undone:

- **Every effect is written DIRECTLY**, never through `revokeApiKey`
  (`admin.manage`), `revokeAgentTool`, `updateAgentPolicyCard` or the scanner-key
  revoke. Calling a standalone verb adds its gate to retirement without anybody
  deciding it should (0e: every effect takes authority away).
- **Status first, audit last.** The status UPDATE takes the agent row lock that
  the insert triggers' `FOR SHARE` waits on, so nothing inserted for the agent
  slips in behind the cascade; `logEvent` writes on its own connection, so a row
  written before an effect that then threw would narrate a rollback.
- **Every authority-bearing insert for an agent takes `FOR SHARE` on its row in
  a trigger** — a `PENDING` proposal, a card version, an ownership transfer, an
  unrevoked `TenantApiKey` (insert or re-bind) or `AgentHarnessScannerKey`, and a
  `RegisteredAgentTool` grant. The human usecases that mint keys and grants read
  the status UNLOCKED, and an FK check's `FOR KEY SHARE` does not conflict with
  retirement's `FOR NO KEY UPDATE`, so without the trigger a key minted at the
  moment of retirement survives it, unrevoked. A new table carrying authority
  for an agent needs the same trigger, or "retirement leaves nothing" stops
  being true of it.
- **`RETIRED` is terminal** — `setStatus` matches no retired row and a trigger
  refuses any move out of it. Every one of these triggers raises the
  `AGENT_RETIRED:` prefix (default SQLSTATE, not `restrict_violation`, which
  Prisma renders as an FK error), and each writing usecase maps it back with
  `isAgentRetiredDbRefusal` to the error it gives when it sees the status itself.
- **Retirement withdraws per-agent evidence of OPEN periods, and nothing
  tenant-wide** (#3700, under the owner's decision 13 of 2026-10-18). The
  cascade's last effect is `withdrawRetiredAgentEvidenceInTx`, reason
  `AGENT_RETIRED`, basis `PER_AGENT_OPEN_PERIODS`. Do not widen it to a
  tenant-wide artefact — that retracts true evidence about every other agent, and
  a CHECK refuses an `AGENT_RETIRED` withdrawal on a row with no agent — or to a
  closed period, whose record of what the agent did stays true. Audit rows from
  before #3700 say `POPULATION_LEVEL_ONLY`; they were true then.
- **The owner moves only by the two-step transfer**
  (`usecases/agent-ownership-transfer.ts`). `UpdateRegisteredAgentSchema` refuses
  `ownerUserId` by NAME (a stripped field would answer 200 with nothing changed),
  and `RegisteredAgentRepository.update` excludes it by type; `moveOwner` is the
  only post-registration write of the column.
- **Only the person a transfer names completes it; the person who started it
  never can.** The usecase asks that first, from the stored row; the claim's
  WHERE names the recipient; and CHECKs make any other completion
  unrepresentable. Both routes carry a literal
  `requirePermission('admin.agent_ownership')` (#3699; `admin.tenant_lifecycle`
  until then), ruled above the `/admin/agents(/.*)?` catch-all, so the
  recipient must hold the key too. OWNER and AI_ADMIN hold it; ADMIN does not —
  ADMIN holds the register key, and an agent's accountable owner must not be
  movable by the role that owner is accountable to.
- **A recipient must be able to reach step two, and step two has TWO gates.**
  The routes sit under `/api/t/:slug/admin/`, where the edge middleware refuses
  any session whose BUILT-IN role in that tenant is not ADMIN or OWNER — or
  AI_ADMIN, which it admits to the agent paths only — before the route runs; a
  custom role never enters that check. So step one accepts an OWNER, an
  AI_ADMIN, or an ADMIN whose custom role carries the key — never a
  READER/EDITOR/AUDITOR membership, whatever custom role it holds
  (`TRANSFER_RECIPIENT_MEMBERSHIP_ROLES`).
  `tests/unit/agent-ownership-transfer-edge-gate.test.ts` runs the real
  middleware and fails if the set and the edge disagree. The usecase gates on
  `assertCanRead` + the key, not `assertCanWrite`: AI_ADMIN, and an ADMIN
  membership with a READER-based custom role, resolve `canWrite: false` and are
  valid recipients. The edge reads the role in THIS tenant's membership, from
  the session's `memberships[]` entry for the URL's slug (`checkAdminAccess`,
  #3701), which is the row the step-one check reads.
- **At most one `PENDING` transfer per agent is a PARTIAL unique index in the
  migration.** Do not add a `@@unique` for it. A row that has left `PENDING` is
  immutable (trigger) — 2b's `OWNER_DEPARTED` lift is to read `COMPLETED` rows —
  and `app_user` holds no DELETE on the table.
- **Lock order is agent row, then transfer row**, on every path that takes
  both: step one reads the agent `FOR SHARE` before it stamps a lapsed transfer
  (`lockLifecycleStateForShare`), completion moves the owner before it claims
  the transfer, and retirement writes the status before it closes the open
  transfer (CANCELLED if live, EXPIRED if lapsed). Step one used to stamp first
  and lock the agent second, and deadlocked with a retirement whenever the row's
  deadline fell between the two requests' clocks.

**Per-agent evidence** (#3700, `AGENT_ACTION_RECEIPTS_PER_AGENT` and
`AI_DECISION_RECORDS_PER_AGENT`) is the month's receipts and decision records cut
by agent, on the tenant-wide kinds' own controls. Rules each one careless edit
from being undone:

- **Per-agent KINDS, not an `agentId` on the old kinds.** A container built
  before the column looks an artefact up by `(tenant, control, kind, period)`;
  on a shared kind that lookup could find a per-agent row and overwrite it with
  the whole tenant's counts. The CHECK `AgenticEvidenceArtefact_agent_scope`
  pairs a per-agent kind with an agent and a tenant-wide kind with none.
- **The identity is five columns, `NULLS NOT DISTINCT`, and Prisma cannot spell
  that.** Every tenant-wide row's agent is NULL, so the default semantics would
  admit a second tenant-wide row per identity. Lookups are `findFirst` (a compound
  unique input cannot name a NULL); do not regenerate the index from the schema.
- **Attribution is our binding, never the record's claim.** A receipt is the
  agent's whose SUBMITTING key is bound to it (`mcpKeyId` → `TenantApiKey.agentId`,
  read at emission — so a verb that re-binds a key must first stamp receipts at
  ingest), never pipelock's `agent_id` (its namespace, sender-chosen on an
  unverified receipt; the run nonce is never stored as one). One verified receipt
  is one row and one audit entry: `signatureDigest`, over the DECODED signature,
  is unique per tenant, and posting it again returns the stored row (200,
  `replayed`) with the first submission's attribution. A decision is `AiDecisionLog.agentId`,
  stamped by `logAiDecision` from `ctx.agentId ?? null` and in the append-only
  trigger's column set. It has no FK on purpose: the log survives a tenant purge.
- **One read, cut in memory.** The per-agent facts are partitions of the
  tenant-wide read; the attribution column is selected beside a fact and never
  put into one, so the tenant-wide digest and body are byte-for-byte unchanged —
  `tests/unit/agentic-evidence-per-agent.test.ts` pins them to pre-#3700 values.
  The per-agent digest (`perAgentPopulationDigest`) binds the agent.
- **Nothing is written CURRENT for a retired agent, held three times**, because
  the plan and each write are separate transactions: the plan skips RETIRED; each
  per-agent write takes `FOR SHARE` on the agent row FIRST — before any Evidence
  row, the order retirement locks in — and refuses; and a trigger refuses the
  same write from any writer (`AGENT_RETIRED:` prefix). A row withdrawn
  `AGENT_RETIRED` is terminal: the update branch that revives a withdrawn row
  whose basis holds again never revives it. The withdrawal sweep re-asks
  `AGENT_RETIRED` for open periods, which covers a retirement run by a build
  that did not know the kinds.
- **The emitter's file stays the only writer.** `withdrawRetiredAgentEvidenceInTx`
  lives there and carries no gate of its own: retirement is one act under
  `admin.agent_registry`, and borrowing the emitter's `assertCanWrite` would add
  a gate nobody decided.
- **`AGENT_SPENDING_AUTHORITY_PER_AGENT` (Agent Pay 3.1) has no tenant-wide
  twin, and its source is a row CHANGED IN PLACE.** A closed month is re-emitted
  only for an agent none of whose envelopes changed after the month ended
  (`loadSpendingAuthorityMonth`); drop that filter and December's limits are
  printed as October's. Its body carries limits, currency and merchant COUNTS;
  the fact types in `spending-authority-evidence.ts` are the complete set of
  fields it may render, so do not add a token requestor or reference, a merchant,
  a person, an agent name or free text to them.
- **"No agent pays undeclared" is a number only when a scan LOOKED**
  (`paymentDiscoveryBasis`, read by that body and by report 7): every trusted
  scanner that reads code read it in full, under a contract that reports payment
  clients (`/4` on, `AgentHarnessScan.contract`; NULL is not known to have
  looked). Otherwise it is NOT_ASSESSED, and an open finding is still counted.

**An agent's signing key directory** (Agent Pay 2.4,
`usecases/agent-signing-directory.ts`, the only writer of
`AgentSigningDirectory`) is read outside every transaction and recorded only
while the row still names the address that was read. Two rules there are easy to
undo. Its finding, `AGENT_SIGNING_DIRECTORY_INVALID`, closes only on a valid read
or a person's withdrawal of the agent's last live envelope: clearing or changing
the address, or an envelope that expires, HOLDS it. And VALID means the site
listed a usable key, never that the keys are this agent's, so nothing may read it
as proof of identity or as authority.

**The integration passport** (#3672, `docs/integration-passport.md` is the
specification) is one record per `mcp-server` connection, built by the pure
`src/lib/agentic/integration-passport.ts`, compared by the pure planner
`integration-passport-drift.ts`, and written by the weekly
`integration-passport-sweep` (Sunday 05:45 UTC). Nine rules, each one careless
edit from being undone:

- **Stored rows only, one decrypt, kind only.** The builder never calls the
  server. Each connection's secret is decrypted once, handed to
  `resolveMcpCredentials`, and only the grant KIND leaves; one that does not
  decrypt is `invalid`. Every row type declares the complete set of fields the
  builder may read, and the load `select`s name nothing else — a parameter
  set's values and a pin's text are excluded by not being selected. Timestamps
  are ISO strings before the digest (`canonicalJson` writes a `Date` as `{}`).
- **There is no passport table, and the prior is the EMITTED artefact.** Last
  week's passports are the newest `INTEGRATION_PASSPORTS` artefact strictly
  before this ISO week, read out of `Evidence.content` and verified against
  `AgenticEvidenceArtefact.sourceDigest`, which has no route writer. A prior
  that fails is `PASSPORT_PRIOR_UNVERIFIABLE` (HIGH), never a silent baseline.
  "Strictly before" is what makes a re-run in the same week idempotent; do not
  compare against "latest, this week included".
- **Events only in the transaction that emits.** Event findings carry the ISO
  week in their `sourceRef` (`…@2026-W42`) and are written only by a pass that
  also emits the passport they were found against, in the same transaction. A
  pass that raised events without emitting would leave the same prior and raise
  them again next week under next week's key. State findings carry no week,
  reopen when the condition returns, and close only on positive evidence.
- **No accountable owner means the OWNER role, with no assignee — and the
  assignee follows the owner while a finding is open.** P11 is
  `IntegrationConnection.ownerUserId`, set only by `setIntegrationConnectionOwner`
  (its own `admin.manage` route — never the connection upsert, whose
  `isEnabled ?? true` would re-enable a disabled connection). An owner without an
  ACTIVE membership is no owner. Every sweep moves each open finding about a
  connection to its current accountable owner (`intendedAssignee`), rewriting
  only the description's ownership TAIL (`reassignedDescription`) — so a
  connection finding's description must END with its ownership sentence. A
  create-only reconcile left the first Sunday's findings, all raised while the
  new column was empty, unassigned for good.
- **Never silent.** A tenant whose passports were not emitted gets
  `PASSPORT_NOT_EVIDENCED` with its reason; a truncated read (any source at its
  cap) compares, emits and closes nothing but still raises the state findings
  of the rows it read — each is a condition observed on a row, true whatever
  lies past the cap; every tenant ends in a counted outcome on
  `agentic.integration_passport.sweep`.
- **A passport is read by every evidence reader, so P1 is never the URL.** The
  emitted Evidence is `assertCanRead` and can travel in an audit pack's share
  link. A
  URL's path or query can carry a credential, so the endpoint is its origin plus
  `keyedChangeDigest` of the whole URL (HMAC under the deployment key, computed
  in the usecase because the builder is pure). Never put `configJson.url`, or
  anything else that is a secret in other hands, into the bundle or a finding.
- **`asOf` names a week; the rows are read now.** The job refuses a week that
  has not begun, and the pass refuses (`409`, under the lock) a week earlier
  than one the tenant already holds passports for — rebuilt from today's rows
  it would rewrite that week's evidence and raise later changes again under its
  key.
- **The shared emitter resolves ISO codes through `requirementCodeSpellings`,
  and judges withdrawal per KIND (`installedKinds`).** One flag across all kinds
  would let a tenant with only ISO targets withdraw every receipt artefact on a
  capped catalogue read that missed its ASI rows.
- **Audit after commit, under a namespaced lock.** `logEvent` appends in a
  transaction of its own under `hashtext(tenantId)`; the sweep's write
  transaction holds `integration-passport:<tenantId>` and queues its audit rows
  until it commits.

The view (`GET admin/integration-passport/{id}`) is `admin.tenant_lifecycle` and
a SIBLING of `admin/integrations/` — first-match-wins resolves that prefix to
`admin.manage`. The gate is a PLACEMENT beside the OWNER-only surfaces that
change the rung and pairings, not a confidentiality boundary: the same passport
is the week's Evidence, which every evidence reader can open. Do not cite the
gate as the reason a field is safe to put in a passport.

**The owner-orphan pass** (`usecases/agent-owner-orphan-pass.ts`, step 2b,
#3670) stops the ACTIVE agents whose owner has left, at 05:15 UTC. Five rules in
it are easy to undo:

- **An OWNER_DEPARTED kill is identified by `AgentKillSwitch.reasonCode`, never
  by the `reason` text.** A person types the text at the engage route; the code
  is written only by `engageOwnerDepartedKill`, which refuses any context but
  the system principal at actor type JOB, and a CHECK pins the code to
  `engagedByUserId = system:agent-owner-orphan-pass` on an AGENT-scope row.
  Reports and the lift rule read `isOwnerDepartedKill`, which reads the code. Do
  not add a second way to set it.
- **The lift needs a COMPLETED transfer after the kill, and the new owner.**
  `liftKillSwitch` refuses first; the `agent_kill_switch_reason_code_guard`
  trigger refuses the same lift for any writer, and refuses changing the code. A
  PENDING transfer is not a completed one, and the kill-switch key alone is not
  enough.
- **The mode is on the identity ladder**, read through `coerceStoredMode` at the
  boundary (`getAgentOrphanPassPolicy`), with the identity policy's
  `DRY_RUN_MIN_DAYS` / `DRY_RUN_MIN_PASSES`. The pass is not a third
  `IdentityDirection` — that union is closed on purpose — so its refusal
  sentences are its own and its rules are the ladder's.
- **Every refusal writes a row, unlike the leaver.** `MODE_DISABLED`,
  `MODE_ABOVE_CLAMP` and `NO_ACTIVE_AGENTS` are NOT_APPLICABLE rows naming the
  reason, and a throw is an ERROR row. `ORPHAN_PASS_MAX_MODE` sits at AUTOMATIC
  as the brake, so `MODE_ABOVE_CLAMP` is reachable only by narrowing it.
- **The HR signal is exact `emailKey` equality with exactly ONE employee.** Two
  employees on one key is `HR_MATCH_AMBIGUOUS`, never a pick, and a name never
  matches. An ABSENT membership row is a departure, because `removeTenantMember`
  deletes the row rather than writing REMOVED.

**The service-principal disable** (step 2c, #3671). When the orphan pass
contains an agent at AUTOMATIC, it REQUESTS that the agent's Entra service
principal be disabled (`usecases/agent-service-principal-disable.ts`), and the
request goes through the external write ladder and nowhere else. Rules that are
each one careless edit from being undone:

- **The disable lives on the OUTBOUND endpoint `/api/mcp/entra-service-principal`,
  a sibling of the grant endpoint, never in `src/lib/mcp/`.** One file speaks
  Graph's `servicePrincipals/` resource (`providers/entra-id/service-principal.ts`),
  one module imports it (`entra-service-principal-dispatch.ts`), and only the
  route imports that. `tests/guards/service-principal-disable-graph-seam.test.ts`
  holds that import graph, and also holds that `external-write-dispatch.ts` is the
  only module that calls `callTool` with a row's advertised write tool. Do not
  give a job a direct call "to save a hop": the hop is where the rung, the
  pairing and the journal are.
- **It has its own connection, so it has its own rung.** Do not move the two tools
  onto the grant endpoint: the rung is per connection, and a tenant at AUTOMATIC
  for grants would be at AUTOMATIC for disables.
- **Both outbound endpoints admit only a token Inflect issued for that connection
  and that endpoint** (`src/lib/integrations/outbound-endpoint.ts`,
  `authenticateGrantCaller`). The credential sits in the connection's secret, a
  field a form can write, so the stored value alone proves nothing:
  `mintMcpServerToken` (OWNER, "Issue token" on the connection's external-write
  page) also stores a SHA-256 over the endpoint path and the secret in
  `IntegrationConnection.outboundTokenHash`, and a caller is admitted only on
  that digest. That usecase is the column's ONE writer
  (`tests/guards/outbound-token-hash-single-writer.test.ts`), and no form,
  import or save reaches it. A typed value is `token_not_issued`; a token for
  the other endpoint is `wrong_endpoint`. The write tools also ask the rung
  (`outboundWriteRefusal`) and act only at PROPOSE_ONLY or AUTOMATIC.
- **What an owner decided about a server ends when the connection calls another
  one.** The rung, pins, parameter sets and prior-state pairings are keyed by
  the connection and name no address, so a save that changes the address sets
  the rung to DISABLED and removes the rest in its own transaction
  (`resetExternalWriteForNewAddress`), and the dispatch and the reconcile refuse
  a journal row whose `endpointUrl` is not the connection's current one.
- **The request opens rows and sends nothing.** DISABLED reads nothing; DRY_RUN
  `recordIntent`; PROPOSE_ONLY `createAgentProposal` (EXTERNAL_WRITE, prior state
  in the payload, `agentId` null); AUTOMATIC `openAutomaticExternalWrite` under
  the one approved template whose only open field is `servicePrincipalId`, bounded
  to `contained_orphan_agent_entra_service_principals`. No pairing, an unreadable
  prior state, or a read answering about another principal REFUSES. It never
  throws at the pass.
- **"Contained" is an `OWNER_DEPARTED` kill in force, and the link is the harness
  reconciliation.** `DiscoveredAgent.discoveredId = entra:sp:<GUID>` with
  `registeredAgentId` = the agent, exactly one per agent; two is `AMBIGUOUS_LINK`
  and is excluded from the population. The request and the population read both
  through `readContainedAgentServicePrincipalLinks`, so they cannot disagree. A
  completed transfer lifts the kill, and `SEND_PRECONDITIONS` in the dispatch
  refuses the disable at send at EVERY rung — a PROPOSE_ONLY approval made before
  the transfer must not leave after it.
- **At AUTOMATIC a PERSON must have confirmed the link** (owner decision,
  2026-10-18). `AgentServicePrincipalConfirmation`, written ONLY by
  `usecases/agent-service-principal-confirmation.ts` behind
  `POST /api/t/:slug/admin/agents/:agentId/service-principal-link` — a literal
  `requirePermission('admin.agent_registry')`, usecase floor
  `assertAgentGovernanceWrite(ctx, 'agent_registry')`; no API-key scope, `*`
  included, reaches that key. An unconfirmed link refuses `LINK_UNCONFIRMED` at
  request (the pass reports PARTIAL) and again at send for an AUTOMATIC row
  (`SEND_PRECONDITIONS`). DRY_RUN and PROPOSE_ONLY may act on the scanner's link,
  but the proposal's rationale must say THE LINK IS UNCONFIRMED — do not drop that
  sentence, it is the only place the approving human learns it. The confirm
  CONFIRMS the scanner's link and never makes one: it refuses unless the harness
  currently links that principal to that agent and the agent to it alone.
- **A confirmation is one-way and is invalidated, never re-pointed or revived.**
  A trigger (`agent_sp_confirmation_one_way`) refuses any rewrite of the triple,
  the confirmer or the times, and any change to an invalidation; `app_user` has no
  DELETE. The harness ingest, in its own transaction, stamps `PRINCIPAL_RELINKED`
  / `AGENT_RELINKED` when a scan moves the link, and a scan moving it BACK revives
  nothing. Readers also match the triple against the link as it stands
  (`liveConfirmationFor`), so a stale row still cannot vouch for another link.
- **The Graph permission is `Application.ReadWrite.OwnedBy` +
  `Application.Read.All`** (owner decision, 2026-10-18), never
  `Application.ReadWrite.All`. A principal Inflect's app does not own reads fine
  and then fails the PATCH 403 `Authorization_RequestDenied`; that throws, and the
  row settles INDETERMINATE for a human. Do not catch the 403 into a refusal —
  the dispatch cannot tell it from a request that reached the directory.
- **No blast-radius breaker** — decision 17 stands, re-confirmed by the owner for
  this write on 2026-10-18: `AUTOMATIC_WRITES_PER_CONNECTION_PER_WINDOW` (50 per
  connection per hour) bounds a mass departure.
- **ACCEPTED, never APPLIED on a 2xx.** The disable is in `ASYNC_DELIVERY_TOOLS`,
  and only the reconcile's verifier promotes it: the prior state read enabled, the
  current read says `accountEnabled: false`, same principal. An absent
  `accountEnabled` is unreadable, never false. An `isError` answer to any write
  settles INDETERMINATE, not ACCEPTED or FAILED.
- **The endpoint refuses the connection's own principal and Microsoft first-party
  principals**, and reads no JML direction flag: `writesEnabled` is consent to
  disable people's accounts, not an agent's principal.
- **The execution row names the `DiscoveredAgent` id, never the object id.**
  `resultJson` is not encrypted; the object id stays in the encrypted journal.

**Credential hygiene** (`usecases/agent-credential-hygiene.ts`, #3670, 06:00
UTC) writes FINDINGS ONLY — no credential row is touched, and its integration
test compares every key and connection row byte for byte. It reads one secret
per `mcp-server` connection to classify the grant through
`resolveMcpCredentials` and keeps only the kind. A finding closes only on
positive evidence from a complete read; a connection whose secret will not
decrypt is HELD. The rotation age is the tenant's
`TenantSecuritySettings.apiKeyRotationDays` (7..730, a DB CHECK; set through
`PUT admin/security-settings`, `admin.manage`, #3708) and
`DEFAULT_KEY_ROTATION_DAYS` (90) when that is NULL; `resolveRotationAge` decides,
and every row and finding names the days applied and their source
(`TENANT_SETTING` / `DEFAULT_NO_TENANT_SETTING`). A stored 90 is a tenant's
CHOICE and reports as such, so "use the default" is written as NULL, never as 90.
**Its key population is
AGENT credentials** — a key bound to an agent, or one the `/api/mcp` gate admits
(`admitsMcpEndpoint` in `lib/mcp/endpoint-scope.ts`, the gate's own predicate,
which `mcp/auth.ts` calls at both its sites). An integration key is not hygiene's
subject: the schema says binding every key to an agent "would make the register
a lie", so "bound to no agent" on a CI key is a finding nobody can act on. Do not
give the hygiene pass a scope list of its own; a scope added to the gate must
widen the population in the same diff.

**The built-in `AI_ADMIN` role, since 2a (#3699, two deploys).** It runs the
agent register and can own and receive agents, holding the agent keys and no
tenant-wide admin key (see the Epic 1 "Role model" paragraph for its
`PermissionSet`). Rules that are each one careless edit from being undone:

- **The edge admits it to `AI_ADMIN_ADMIN_PATH_PREFIXES` and nowhere else
  under `/admin`** (`src/lib/auth/guard.ts`): `/api/t/:slug/admin/agents`,
  plus three agent-key APIs outside it — `/api/t/:slug/admin/a2a` (A2A host
  consumers, #3861), `/api/t/:slug/admin/agent-builder` (the lightweight
  builder, Inflect Business P11.3c) and `/api/t/:slug/admin/mcp/quarantine` —
  and the three
  agent redirect pages still under `/t/:slug/admin`. Matching is on
  segment boundaries, never a bare `startsWith`, and a non-canonical path (a
  `%`, a backslash, an empty or dot segment) is refused rather than reasoned
  about. `tests/unit/ai-admin-edge-allowlist.test.ts` pins the list by exact
  set equality and runs the real middleware for an AI_ADMIN over every admin
  API route on disk; `tests/unit/ai-admin-handler-authz.test.ts` proves the
  handler refuses it everywhere else too. Widening the list is a
  security-middleware change: name the key the new path's handler takes and
  show the role holds it.
- **Two writers, and no third.** Deploy 1 shipped the value read-only (a
  container whose Prisma client predates it fails every read of a row carrying
  it); deploy 2 added the members-page role change (OWNER-only in both
  directions) and Entra group mappings (`ENTRA_MAPPABLE_ROLES`, and
  `SCIM_GROUP_ASSIGNABLE_ROLES` for the Groups push — SCIM's Users ceiling
  `SCIM_ASSIGNABLE_ROLES` still excludes it). Do NOT append it to
  `ASSIGNABLE_TENANT_ROLES`: that list is shared by invites, the direct add, an
  access review's MODIFY and their redemption/close paths, and none of them may
  write it. `tests/unit/ai-admin-role-writers.test.ts` pins the `WRITERS`, the
  exact consumers of each widened list, and one refusal per other writer.
- **No custom role on an `AI_ADMIN` membership** (`mayCarryCustomRole`). A
  custom role's base REPLACES the built-in role at resolution, so both orders
  are refused (`ConflictError`, reason `BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE`),
  never repaired — on the members page, in `assignCustomRole` and by the group
  sync (`custom_role_held`).
- **A priority tie with ADMIN, EDITOR or AUDITOR decides nothing.** Group-role
  resolution breaks ties by seniority, but `AI_ADMIN` is off that ladder
  (`TIE_DECIDABLE_AGAINST`): it beats READER, which it contains, and against
  the others the resolver yields no role, so the membership keeps its own
  (`ambiguous_tie`). The admin settles it with `priority`.
- **Its coarse tier is READER's, on purpose.** `ROLE_ORDER.AI_ADMIN` is 1, so it
  passes no usecase gated on `canWrite`/`canAdmin` alone. The agent usecases
  take `assertAgentGovernanceWrite` / `assertAgentGovernanceAdmin` instead of
  `assertCanWrite` / `assertCanAdmin`: the coarse tier OR the agent key the
  route requires. Do not "simplify" that back, and do not raise the rung to make
  a refusal go away — a higher rung would admit it to most of the product's
  writes.
- **It is the enum's LAST value.** Three job actor pickers order
  `TenantMembership.role` ascending to find the most senior member; an AI_ADMIN
  must never sort ahead of ADMIN. The migration is a plain `ADD VALUE`.
