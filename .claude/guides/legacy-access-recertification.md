<!-- Moved out of CLAUDE.md on 2027-01-01 so that the file every session loads
stays small. Read this guide before working in the area it covers; CLAUDE.md
keeps a short summary and a pointer here. -->

# Legacy access recertification

Reading legacy applications' access tables through operator-hosted MCP servers and
reconciling them against HR. Design and plan:
`docs/legacy-access-recertification-design.md` and
`docs/legacy-access-recertification-phases.md` — **those two documents are the source
of truth for intent.** If the code contradicts a fact in them, the code wins and the
pull request says so; if a step would have to deviate from the design, stop and ask.

Five invariants bind everything in this subsystem. Later steps extend this section;
none of these move. The first four were seated by Step 0a; the fifth was earned by
Step 5a, which found the same defect four times in one flow.

1. **Legacy code never writes a directory table.** `IdentityAccountLink` and
   `ConnectedIdentityAccount` are read-only to it.
   `tests/guards/directory-identity-tables-single-write-seam.test.ts` enforces it
   across three paths — a delegate call on any client, the same call on a transaction
   client, and raw SQL — with the seams listed in that file and nowhere else. A row
   written by a matcher that guessed would not look wrong; it would look like a sync
   had found it.
2. **Only a strong deterministic signal produces `LINKED`.** A confirmed alias, a real
   employee number, an exact email, or the directory bridge. Similarity, a naming
   convention, a model verdict and a bulk action may reach `SUGGESTED` and no further:
   a person confirms every link.
3. **Legacy data is untrusted input.** Size-bounded, schema-validated, rendered only as
   text, never logged row by row, and it reaches a model only through the AI Guard.
4. **Fail closed, and never silently.** A truncated, torn, drifted, partial or
   unauthenticated read is recorded with a named reason and never reported as complete.
   A row that cannot be keyed fails the pull rather than being dropped — an account
   missing from a snapshot is an account nobody reviews.

5. **Zero is never complete.** A review over no subjects evidences nothing, and every
   natural way to write the completeness check says the opposite. `pending.length === 0`
   and `decided === total` are both TRUE of the empty set, so a campaign with no
   subjects closes instantly, reports success, and produces an artefact attesting that
   every account in scope was reviewed — vacuously true of its rows and false of the
   directory, which is the only reading an auditor cares about. Step 5a found this
   four times over in one flow: the close usecase, the Close button's `disabled`,
   a `subjectRef` collision that silently dropped a subject through
   `skipDuplicates`, and a `take: N` that cannot tell "N accounts" from "the first N
   of more". So: refuse an empty population at CREATION, refuse it again at
   COMPLETION, and read one past any cap so truncation is a fact you hold rather than
   one you cannot observe. Any count that gates a claim about a population must assert
   the population is non-empty in the same expression — `subjectCount > 0 && decided
   === subjectCount`, never `decided === subjectCount`.

**How invariant 2 is enforced, since Step 3b** (`src/lib/identity/reconcile/engine.ts`).
Strength is not a number and not a claim a signal makes about itself. `SIGNAL_STRENGTH`
is a frozen table keyed on a closed union, so a kind added without a classification is a
compile error rather than an `undefined` that `=== 'STRONG'` quietly reports as false.
There are exactly four strong kinds — `CONFIRMED_ALIAS`, `EMPLOYEE_NUMBER`,
`EMAIL_EXACT`, `DIRECTORY_BRIDGE` — and `LINKED` requires one of them held by exactly
one candidate, unvetoed.

**The Step 4a extension point cannot break it, by type.** `CandidateScorer` returns
`SupportingSignal`, whose `kind` is narrowed to the non-strong union. Naming conventions
and similarity therefore cannot produce a `LINKED` however they score — not by
convention, by `tsc`. Do not widen that return type to `Signal`; the exhaustive test
over all 127 non-empty subsets of the supporting kinds (at score 10,000 each) is what
proves the property, and it is only meaningful while the type prevents the strong case.

Three further rules the engine holds that are easy to undo:

- **`EMAIL_EXACT` is `emailKey` byte-equality, never a folded domain.** `+tag` removal
  and domain equivalence are a SUPPORTING signal one layer above the key. `emailKey` is
  what the JML chain joins on, so a link made on a folded address is a link the leaver
  cannot act on — the design document's `da-01` case exists to say so.
- **An employee number is derived from a login only when the login is all digits.**
  `normaliseEmployeeNumber` accepts up to eight leading letters, so `kpatel3` yields
  `3` — a name with a counter posing as the strongest signal in the system.
- **A roster carrying one id twice with different fields is REFUSED**
  (`DuplicateRosterIdError`), not resolved by arrival order. `RosterEmployee.id` is a
  primary key; a roster that contradicts itself about one person gives no reason to
  trust what it says about the others. An exactly-repeated row is tolerated — the check
  is about contradiction, not duplication.

**The decision-model path, since Step 6b** (`src/app-layer/ai/identity-match/`). Four
invariants, each enforced by a test rather than by convention:

- **`TYPESAFE_SUBPROCESSOR_ACTIVE` is `false`, and flipping it is a sub-processor
  activation.** Not a configuration change, not an environment variable — a reviewed
  diff, after the notice window in `docs/sub-processor-change-policy.md` closes. While
  it is false, `getDecisionProvider` returns the local provider instead of a Jev one for
  every mode, so a tenant setting `legacyMatchAiMode = EXTERNAL` achieves nothing. Do
  not "simplify" that branch away on the grounds that the mode check already covers it:
  the mode is tenant-settable and this is not.
- **The Jev host is a code constant.** `JEV_ENDPOINT` is a plain literal — no template,
  no `env.`, no `process.env`, asserted by reading the line. A configurable host is an
  SSRF for whoever can write that column, and it would make the sub-processor register
  describe a destination the code no longer uses. `LAYA_BASE_URL` was deployment
  configuration for the same reason, and no tenant-writable column reached it — the
  variable and the provider that read it were deleted on 2026-10-14 when the owner
  retired the Laya estate, so `buildLocalProvider` now returns the refusing stub and
  `legacyMatchAiMode = LOCAL_ONLY` is refused at the settings boundary. The rule is kept
  because it governs whatever local endpoint comes next: a tenant must never be able to
  name the host a model runs on.
- **Residency is structural.** The factory RETURNS before constructing anything
  external; it does not construct-then-skip. A constructed-but-unused external provider
  is one refactor away from a called one, and the refactor looks like tidying.
  `tests/guards/ai-residency-enforcement.test.ts` reads the source for the ordering AND
  pins the constructor set, so a fourth provider fails CI until somebody classifies it.
- **A revision with no evaluation record produces no verdicts.** Records live in
  `src/app-layer/ai/identity-match/evaluations/` and the directory is empty today. The
  gate recomputes every derived figure from the record's own raw answers — a stored
  precision figure is never trusted — and scores a model that is unsure about everything
  as 0, not 1.

Two shapes in that module that are easy to get wrong a second time:

- **`z.partialRecord`, never `z.record`, for a probability map keyed on the option
  enum.** `z.record` with an enum key is EXHAUSTIVE in Zod 4, so it demands a
  probability for all six options and rejects every valid two-candidate response.
- **The transport's deadline is the CALLER's.** Adjudication runs inline over every
  residue account, so a retry that honours `Retry-After` in isolation hands a third
  party control of the pass's schedule. A back-off that does not fit the remaining
  budget means no retry at all, and a timeout is never retried.
**The MCP client, since Step 1b** (`src/lib/mcp/client/`). Pure transport — no Prisma,
no tenant — and four rules that are each one careless edit from being undone:

- **There is exactly ONE `complete: true` in the module.** Every other path returns
  through a single `catch` that sets `complete: false` and reduces the typed error to a
  `reason`. The failure mode this guards is not an exception; it is a fault reporting
  completeness anyway, and the way it arrives is a new early return that forgets the
  flag. If you add one, it goes through the same place.
- **`safeFetch` is called in an EXPLICIT branch**, not resolved into
  `ctx.fetchImpl ?? safeFetch`. The alias form made `safeFetch(` vanish from the file, so
  `tests/guards/ssrf-egress-coverage.test.ts`'s "this sink calls safeFetch" check had
  nothing to match and was passing on the import alone. The branch also shows that
  exactly one path reaches the network unprotected, and that it is the test seam.
- **`fetchImpl` is a TEST SEAM.** No file under `src/` may pass one — a structural rule
  in `tests/unit/legacy-mcp-client.test.ts` fails if one does, and fails if the client
  directory calls `fetch` or `resilientFetch` directly. A production caller supplying one
  would route around the SSRF defence in a diff that looks like dependency injection.
- **Oversharing is STRIPPED and REPORTED here, never refused here.** An unrequested
  column is removed at the socket — so nothing downstream can store, render or log
  what it never receives — and its NAME goes into `PullResult.overshared`. Whether
  it is fatal is the CALLER's decision, because fatality depends on the
  never-request denylist, which is product policy this module does not know:
  `usecases/legacy-access-pull.ts` refuses with `OVERSHARED_DENIED_COLUMN` when a
  stripped column is denylisted and flags the connection otherwise. Do not
  "restore" the unconditional refusal this replaced (#3319): its argument was right
  — silently dropping a column hides the server owner's bug from the only person
  who can fix it — but its scope was wrong, and it meant a customer whose server
  ignores `?fields=` had their recertification stopped rather than flagged. The
  names are reported on failure paths too, because a denylisted column having
  crossed the wire is a fact about what left their network, not a claim about the
  table.
- **Bodies are read through a byte-capped stream that ABORTS at the cap.** Never
  `res.json()` or `res.text()` then a length check: both have already allocated the whole
  body by the time you could measure it, which makes the cap a report rather than a
  defence. `Content-Length` is a free early refusal, not the check — it is a claim by the
  party being defended against, and absent on a chunked response.

Two smaller ones worth not rediscovering: a `notifications/*` response legitimately
carries no content-type (a bodiless 202), so the `application/json` requirement applies
only where a body is read — but SSE is refused even there, because the contract forbids
the transport. And the client parses each advertised page URI and REBUILDS it with its
own projection rather than requesting it verbatim: a server-supplied URI is a
server-supplied request target.

**Conventions and similarity, since Step 4a** (`reconcile/conventions.ts`,
`similarity.ts`, `scorers.ts`). These are the fuzzy signals, and the rules that make
them safe to have:

- **A convention is DECLARED by a human, never inferred from the data.**
  `proposeConventions` measures how much of a snapshot each template explains and
  returns a list with no "best"; `adoptUsernameConvention` is what adopts one, and
  it is `assertCanAdmin`, versioned and audited. Fitting a template to the snapshot
  it will then match is circular, and the population being fitted contains the
  leavers this product exists to find — a learned template explains away the
  anomalies.
- **A collision is an EQUAL SCORE, not a tie-break.** `jsmith` generated for both
  John and Jane Smith emits the same signal at the same score to each, and the
  engine's existing tie rule yields `AMBIGUOUS`. Do not "improve" this by having
  the scorer prefer the earlier hire or the lower id: that is the scorer inventing a
  rule the convention does not contain, and it reaches a reviewer as confidence.
- **A name that cannot be split generates NOTHING.** `fullName` splits only at
  exactly two tokens — a mononym and a three-part name both generate no candidate.
  Guessing turns "Maria del Carmen Garcia" into `mdel`.
- **`CandidateBlocker` may only ADD candidates**, and every id it returns is counted
  in `metrics.comparisons` so the stated budget still binds. A blocker that removed
  candidates could make a STRONG signal unreachable because an extension did not
  recognise an account; a blocker that scanned the roster would undo the blocking
  index from outside it.

Two numbers in there are pinned and should not be casually moved: the Jaro-Winkler
implementation is in-house so the published reference values (`MARTHA`/`MARHTA`
0.961, `DWAYNE`/`DUANE` 0.84, `DIXON`/`DICKSONX` 0.813) can be asserted, and
`SCORER_WEIGHTS.SIMILARITY_FLOOR` decides what a human is asked to look at — a
mutation found it untested, so it now has its own assertions.

**The `legacy-mcp` provider, since Step 1c.** Two rules, and the second is the one
that nearly went wrong:

- **`publicOrigin` is the rule kind for a host we cannot enumerate.** Not
  `vendorOrigin` (no allowlist can name a customer's own host) and not
  `internalOrigin` (that settles only the scheme, which is right for an `ldaps:`
  bind inside a customer network and wrong for dialling out to whatever was typed).
  It requires https and runs `checkWebhookUrl` at save time; `safeFetch`
  re-resolves at use time, which is the half that closes DNS rebinding.
- **Any new origin rule kind MUST go in `ORIGIN_KINDS`.** That `Set` is the whole
  population of `originFieldsFor`, which is the whole population of
  `redirectsStoredCredential`. A host-bearing field outside it can be repointed at
  an attacker's host while keeping the stored credential. A field that names WHOSE
  account at the vendor's one host the credential is presented to is an origin
  too: `vendorSubdomain`, or `vendorTenant` for an id in the request path. `originFieldsFor` used to
  filter on two kinds spelled out inline beneath a docstring promising a third
  would be covered automatically — it would not have been, and adding
  `publicOrigin` is what proved it.

Also: **a green Test button on this provider does not mean the pages are
readable.** `probeManifest` handshakes and reads the manifest and stops, so it
cannot see the torn-snapshot failure, which only appears while paging. And
`validateConnection` must never call `markAuthFailure` — that flag is read by the
freshness surface and the leaver pass, so a half-typed token in the Test box would
otherwise be recorded as the integration being down.

**Snapshots and the fail-closed pull, since Step 2a** (`src/lib/legacy-access/`,
`usecases/legacy-access-pull.ts`). Seven refusals, and the shape of each is the
lesson: a pull that cannot vouch for its population says so rather than
degrading.

- **The payload hash is ordered by `accountKey` ITSELF, not by the serialised
  line.** Sorting the lines gives the same answer today — `accountKey` happens to
  sort first among the canonical field names — but that is an accident of the
  alphabet, and a future field named before it would silently re-order the whole
  population and change every hash. `tests/.../legacy-access-canonical` holds the
  reasoning.
- **`UNKNOWN` is treated as ABSENCE in the contradiction check, not as a value.**
  Two rows disagreeing `ACTIVE` vs `UNKNOWN` are not contradictory — one of them
  simply did not answer. Comparing it as a value broke every legitimate
  long-layout table, and the test that caught it was the step's own.
- **A denylisted column is refused; an unrequested one is STRIPPED and
  REPORTED.** The transport cannot know which columns are fatal, because fatality
  is product policy; the caller decides. See invariant 3 and `OVERSHARED_DENIED_COLUMN`.
- **A value-set is exposed only when it cannot identify anybody.** `mayExposeValueSet`
  needs a low distinct count, a minimum row count, a repetition floor AND zero
  e-mail share — four terms, because any three of them admit a column of 12
  unique names.
- **`COMPLETE` is about our read, never the application's population** (#3325).
  That is `LegacyAccessSnapshot.populationCoverage`, `UNKNOWN` by the column's
  SCHEMA default, and the pull does not name it (owner decision, 2026-10-09): a
  default claiming a whole population with every caller overriding it is one new
  transport away from a silent false claim. Only a transport that observed the
  whole table itself may write `VERIFIED`, and none does. A campaign freezes it
  into each subject's provenance; the campaign page and the evidence say
  "coverage unverified" through `frozenCampaignCoverage`
  (`lib/legacy-access/coverage.ts`). It is a label, not a gate — refusing
  `UNKNOWN` refuses every legacy campaign — and it never folds into `status`.

**Resolutions and the crosswalk, since Step 3c** (`usecases/legacy-reconcile.ts`).
A run's verdicts are immutable: a second run ADDS rows keyed on
`(executionId, accountKey)` rather than overwriting, so "why was this suggested
in March?" stays answerable.

- **Three gates, each refusing with a named reason**: the snapshot must be
  COMPLETE, the HRIS roster must be FRESH, and the directory bridge is checked
  per link rather than per run. A stale roster mass-produces false orphans and
  false leavers, which is worse than refusing.
- **A refusal records `PARTIAL`, never `ERROR`.** `ERROR` means the run broke;
  `PARTIAL` means it declined. Conflating them makes a deliberate refusal look
  like an outage on the integrations page.
- **The freshness constant is imported from `identity-write-target.ts`**, not from
  the leaver pass — importing the pass would drag the writer factory and both
  provider writers into this module's graph, and for THIS module that is the
  wrong direction even with no call site (invariant 1).

**The review queue and alias revalidation, since Step 4b** (`usecases/legacy-reviewer-actions.ts`,
`reconcile/alias-revalidation.ts`). A `LegacyIdentityAlias` is the only thing
that can make an account `LINKED` alone, because it records a decision a person
made.

- **A DEPARTURE NEVER SUSPENDS AN ALIAS.** Four triggers do — recreation, an
  account postdating employment end, a re-key, a vanished HR record — and leaving
  is not one of them. With the alias the account is reported as a leaver with live
  access; without it, it is an `UNMATCHED` row indistinguishable from an
  unclassified service account, so suspending would delete the one fact that made
  it urgent. `makeRekeyLookup` is exported from the engine so "re-keyed" has ONE
  definition; two would eventually disagree in the direction that grants access.
- **Revalidate, suspend, then resolve against the SURVIVORS.** Resolving against
  what was read and suspending afterwards records `CONFIRMED_ALIAS` on the very
  run that stopped trusting the alias.
- **A decided account leaves the queue, and the queue reads ALIASES to know
  that.** Three of the six reviewer actions produce no evidence the engine can
  use, so they resolve `UNMATCHED` for ever; a queue built from resolutions alone
  asks the reviewer the same question every cycle. A SUSPENDED alias does not
  suppress — that is the revalidation pass's own output — and an expired
  `EXTERNAL` returns LABELLED, because it did not become doubtful, it became old.
- **`confirm` is OWNER+ADMIN, and the usecase reads the GRANULAR key.** For a
  built-in role that equals `canAdmin`; for a CUSTOM role granting confirm over a
  READER base it does not, and a coarse check would refuse what `requirePermission`
  allowed.
- **Bulk is bounded by `SCORER_WEIGHTS.CONVENTION`** — the largest score any
  single supporting signal can contribute — so a row qualifies only when its
  leader is ahead by more than one whole signal, and re-weighting the scorers
  re-tunes the bound instead of leaving a constant that stops meaning anything.

**Recertification campaigns, since Step 5b** (`usecases/access-review-legacy.ts`,
`lib/legacy-access/findings.ts`). `LEGACY_APP` reuses
`AccessReviewConnectedDecision` with `subjectRef` as `connectionId:accountKey`
and `connectedAccountId` NULL — a third decision model would mean a third
implementation of reminders, closing and the evidence PDF.

- **FINDINGS ARE A SET, NOT A LABEL.** This is how invariant 5's sibling rule —
  "no other state ever suppresses a leaver with live access" — is actually held.
  A single label means something has to win, and the day a privileged dormant
  leaver arrives two of those three do.
- **Dormancy speaks only where the POPULATION reports last-login; privilege does
  the opposite.** An application that carries no `lastLoginAt` would otherwise
  mark every row dormant, and a finding on every row is a finding on none. But
  privilege is a positive claim about an entitlement, so absence is NOT evidence
  for it — a critical badge on every row of a snapshot that cannot answer is
  worse than silence.
- **A mover is measured against the last CLOSED campaign only**, and no prior
  record is a first sighting rather than a move. A value absent on either side is
  a change to the MAPPING, not to a person.
- **The subjects are FROZEN at create**, and the test proves it by pulling again
  and asserting the stored decision is byte-identical.
- **The evidence carries its provenance** — payload hash, mapping version,
  resolution method — read off the frozen subjects rather than re-queried, because
  re-reading at close reintroduces the drift the freeze removed. The hash lets an
  auditor re-derive from the stored rows through `verifySnapshotPayloadHash`.
- **SOC 2 suggests the brief's own `CC6.2` and `CC6.3`**, since #3369 completed
  CC6 to CC6.1-CC6.8. It suggested `CC6.1` as a substitute while the catalogue
  carried one sub-code per criterion and neither of the brief's codes existed;
  the test that asserted that ABSENCE is what forced the revisit, and now
  asserts presence. Six of the eight sub-codes were re-attributions of controls
  already written under `CC6.1`. See `legacy-evidence-controls.ts`.
- **A remediation task for a legacy campaign says to act IN THE APPLICATION**, and
  says we never write to it. The connected wording — "in the identity provider" —
  would invite somebody to wait for an automation that cannot exist.
