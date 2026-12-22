inflect · ai architecture · mastercard agent pay · roadmap v1 · 2026-10-30

# Mastercard Agent Pay — spending authority as a governed agent privilege, Layer 1

> **Status: living design** — the integration roadmap for Mastercard Agent Pay,
> Mastercard's framework for AI agents that pay. It is an **addition to the v6
> target**, requested by the owner on 2026-10-30: the blueprint names no such
> box. The **Current state** section is true today (main 3.340.0,
> `c08922f3c`). The **Roadmap** section is the plan. This is a child of
> [`docs/ai-architecture-roadmap.md`](../ai-architecture-roadmap.md): read that
> first for the target map, the global rules **G1–G13**, and the sequencing.
> It extends the agentic IAM subsystem, so every phase also obeys the rules in
> [`docs/agentic-iam-roadmap.md`](../agentic-iam-roadmap.md). If the code
> contradicts a fact here, the code wins and the pull request that finds it
> corrects this document.

## Where it sits in the master roadmap

| | |
| --- | --- |
| Layer · box | 1 — Security, guards & alignment · an added box, "Mastercard Agent Pay" (spending authority as a governed privilege) |
| Wave | 2 for Phases 0–1 (data only, no Mastercard call); 3 for Phases 2–3; 4 for Phase 4, conditional on API access |
| Depends on | nothing for Phases 0–1; Phase 2's key-directory check reuses [`web-bot-auth.md`](./web-bot-auth.md) Phase 3's verifier; Phase 4 needs Mastercard API access, which is gated |
| Unblocks | a register that knows which agents can spend money; recertification and kill switch that reach spending authority; evidence for agent payments against the library's controls |
| Owner decisions | **D-L1-8** (Inflect never holds a payment credential and its own agents never pay), **D-L1-9** (spending authority is a declared, reviewed privilege on the register), **D-L1-10** (reading and suspending at Mastercard only through a customer-owned connection on the external write ladder, once access exists) — all three **decided 2026-11-11** by the owner and carried in the master roadmap's decision table, which is where the owner's act is recorded ([decision note](../implementation-notes/2026-11-11-agent-pay-decisions.md)) |
| Complete at | Phase 3. Phase 4 follows when Mastercard grants API access; it is not Layer 5 and completeness does not wait for it |

## At a glance

Purple hexagon: the Phase 0 decision. Blue: a phase not yet on `main`; it turns green (`done`) in the pull request that meets its "done when". Purple box: a condition outside the code. Dashed: another roadmap this one waits on. Pink: the evaluation record.

```mermaid
flowchart LR
  P0{{"Phase 0 · access and the PCI line<br/>D-L1-8, D-L1-9, D-L1-10<br/>no card data, ever<br/>what Mastercard opens"}}:::gate
  P1["Phase 1 · on the register<br/>declared spending authority<br/>four-eyes widening<br/>kill and recert reach it"]:::done
  P2["Phase 2 · discover<br/>payment-capable code<br/>KYA key directory checked"]:::done
  P3["Phase 3 · evidence<br/>per-agent artefacts<br/>governance pack report"]:::done
  ACC["Mastercard API access<br/>gated; AP4M is a pilot"]:::gate
  P4["Phase 4 · read and suspend<br/>customer-owned connection<br/>external write ladder"]:::todo
  WB["web-bot-auth P3<br/>verifier pieces"]:::ext
  REC["Scanner fixtures<br/>payment-capable code"]:::eval
  P0 --> P1 --> P2 --> P3
  P1 --> P4
  ACC --> P4
  WB -.->|reused by| P2
  REC -.->|gates| P2

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef todo fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
  classDef ext fill:#ffffff,stroke:#64748b,color:#334155,stroke-dasharray:3 3
  classDef eval fill:#fce7f3,stroke:#be185d,color:#831843
  classDef declined fill:#f3f4f6,stroke:#6b7280,color:#374151,stroke-dasharray:4 3
```

## Current state (true today)

### Agent Pay, as read on 2026-10-30

Read from public sources through search. Most of what is public about the
APIs comes from secondary explainers, not from Mastercard's developer
documentation, so **Phase 0.1 confirms every API fact before any is built
on**.

- **What it is.** Mastercard's framework, launched in April 2025, for AI agents
  that pay on a cardholder's behalf. An agent must be **registered and
  verified** before it may transact ("Know Your Agent"). It then pays with an
  **Agentic Token**: a network token from Mastercard's tokenization service,
  bound to one agent, one consent policy and a merchant scope. The
  cardholder sets the limits within which the agent may pay.
- **Agent identity at the merchant is Web Bot Auth.** The Agent Pay
  Acceptance Framework (announced with Cloudflare in October 2025) has the
  agent sign its merchant traffic under HTTP Message Signatures, and the
  merchant checks it against the registered key. A secondary source reports
  that Mastercard's tag differs from the IETF draft's `web-bot-auth`; Phase
  0.1 confirms it. American Express and Visa (Trusted Agent Protocol) build
  on the same layer.
- **Consumer intent.** Mastercard's "Verifiable Intent" is a signed record of
  what the person authorised: an amount range, the allowed merchants, a total
  budget. A single secondary source reports it was contributed to a FIDO
  Alliance working group in April 2026, alongside Google's AP2.
- **Access is gated.** Issuers and agent platforms work through Mastercard
  Developers; merchants usually inherit acceptance from their acquirer. No
  self-serve Agent Pay API was found.
- **Agent Pay for Machines (AP4M).** Early access opened on 2026-10-20: buyer-
  and seller-side APIs, a toolkit and a sandbox, built on the x402 payment
  protocol. Mastercard describes it as a pilot, not commercially available,
  with sign-up for the pilot.
- **The Mastercard Developers Agent Toolkit** (an MCP server, npm
  `@mastercard/developers-agent-toolkit` 0.1.6) serves Mastercard's
  documentation to coding agents. It does not make payments and is not an
  Agent Pay integration.

### What Inflect has today

- **No payment concept for agents.** "Spend" in `src/lib/agentic/` means the
  product's own model spend (`monthly-budget-policy.ts`) and action budgets
  on the policy card (`AgentPolicyCardVersion.maxActionsPerRun` / `PerDay`).
  Nothing records that an agent can move money.
- **The agentic IAM subsystem has every surface this needs**, and none of them
  knows about payment:
  - the register (`RegisteredAgent`, owner, status, activation preconditions
    in `assertActivatable`);
  - the harness scanner and ingest (`inflect-agent-harness/3`; the `code`
    source recognises only LangChain, LangGraph and the Claude Agent SDK, by
    `FRAMEWORK_MARKERS`);
  - agent recertification (`AccessReviewScope.AGENT`, packs, narrowings);
  - the kill switch (platform, tenant and agent scopes) and the owner-orphan
    pass;
  - per-agent evidence (`AGENT_ACTION_RECEIPTS_PER_AGENT` and its sibling);
  - the external write ladder on integration connections
    (`IntegrationConnection.externalWriteMode`, DISABLED → DRY_RUN →
    PROPOSE_ONLY → AUTOMATIC), whose worked example is the Entra
    service-principal disable on its own endpoint.
- **No integration provider for Mastercard** in
  `src/app-layer/integrations/providers/`.
- **The product's own agents cannot pay.** No funnel tool initiates a
  payment, the Tool Runner's client sends Messages calls only, and Inflect
  bills its own customers through Stripe.
- **No PCI DSS framework in the library** (`src/data/libraries/`). The nearest
  frameworks are `owasp-agentic-top10`, `eu-ai-act`, `dora`, `soc2` and
  `aiuc-1`.
- **No card data anywhere**: Inflect is outside PCI DSS cardholder-data scope
  today, and D-L1-8 keeps it there. Since Phase 0.2 the line is a refusal in
  code: `looksLikeSecret` (`src/lib/agentic/harness-contract-rules.ts`) treats a
  card number (13–19 digits, first digit 2–6, contiguous or in printed card
  groups, passing Luhn) as secret-shaped, so the harness contract and the
  ingest's walk (`firstSecretShapedMember`) refuse a report carrying one.
  `firstSecretShapedPath` is the same walk over any value, numbers included,
  for Phase 1's writer.

## Fit, and what is deliberately not adopted

Agent Pay offers three roles. Inflect takes one.

**Adopted: the governor of agents that pay.** Inflect's tenants will run
agents that hold Agentic Tokens or AP4M budgets. Spending authority is the
most consequential privilege an agent can hold, and the register is where a
privilege belongs. So Inflect makes it:
- *declared*, on the register, as an envelope: rail, per-transaction limit,
  period budget, merchant scope, expiry, the person who consented, and the
  agent platform that holds the token;
- *discovered* when the register does not know it, from code the harness
  already reads;
- *reviewed*, with four eyes on any widening, in every agent
  recertification;
- *stopped* by the kill switch and the owner-orphan pass, first as a task
  for a person, later through Mastercard itself;
- *evidenced*, per agent per month, against controls the library holds.

**Not adopted: payer.** Inflect's own agents never hold spending authority
(D-L1-8). Paying would make Inflect a registered agent operator under Know
Your Agent, put payment credentials in its custody, and give a model a way to
move a customer's money through the product. If a feature ever needs Inflect
to buy something, it is a separate decision with its own roadmap.

**Not adopted: merchant.** Inflect bills through Stripe, and no customer has
asked to let agents buy subscriptions. Accepting agent payments would be a
change to billing, not to governance.

**The PCI line (D-L1-8).** Inflect never stores, processes or transmits a
PAN, an Agentic Token value, a wallet key or a payment credential of any
kind. It records references (the token requestor's own token reference, the
agent platform's name) and the envelope. That keeps Inflect outside PCI DSS
cardholder-data scope, which is worth more than any feature here. The
harness contract refuses a credential-shaped value
(`firstSecretShapedMember`), and since Phase 0 a card number (a 13–19 digit
run that passes the Luhn check) is one; Phase 1's register writer refuses
through the same walk.

**Not adopted, with the reason.**

- *A payment tool in the funnel.* The funnel decides what the product's
  agents may do. Adding a pay verb there would be the payer role by another
  name.
- *Mirroring the cardholder's consent into Inflect as authority.* Inflect
  records the envelope as a declaration to review, not as a grant it
  enforces at payment time. Mastercard and the issuer enforce the token's
  limits; Inflect's job is to know them, check them and stop them.
- *The Developers Agent Toolkit.* It serves documentation to coding agents.
  It is a contributor's tool, not a product integration.
- *A PCI DSS library framework, by default.* The PCI SSC publishes the
  standard under its own licence; adding it is a content and licensing
  decision (Phase 0.4), not a by-product of this roadmap.

## Roadmap (future direction)

### Phase 0 — Access, scope and the PCI line

**Sub-phases.**
- [ ] 0.1 Confirm what Mastercard actually offers a governance tool, from its
      own documentation and a conversation with Mastercard Developers: the
      Agent Pay APIs open to an agent platform (token status, consent
      policy, suspension), whether a third party acting for the token
      requestor can be authorised, the AP4M early-access terms, the
      authentication scheme, and the Web Bot Auth tag and directory location
      Agent Pay uses. Record each answer, and each "not available", in the
      implementation note. *Partly answered 2026-11-11*
      ([note](../implementation-notes/2026-11-11-agent-pay-decisions.md)):
      read through search excerpts of the named Mastercard Developers pages,
      because the hosts were not reachable from the session. Found: an Agent
      Pay product whose APIs are the agent platform's (Cards API enrollment,
      Authentication API, Verifiable Intent Registration), OAuth 1.0a with
      production access granted by Mastercard, AP4M in pilot with private
      terms. Not found: a token-status read, a consent-policy read, a
      suspension an outside party may call, third-party authorisation, the
      confirmed Web Bot Auth tag values and the key directory location. Open
      until the pages are read directly and the questions are put to
      Mastercard.
- [x] 0.2 D-L1-8 initialled: no payment credential in Inflect's custody, no
      payment initiated by its agents. Add the card-number shape (13–19
      digits passing Luhn) to `firstSecretShapedMember` and to every writer
      Phase 1 adds, with a test per writer. *The code half is done
      2026-11-11 for the harness contract; each Phase 1 writer refuses
      through `firstSecretShapedPath` and carries its own test. The decision
      is recorded in the master, whose D-L1-8 row reads "**decided
      2026-11-11** (owner): adopt". Ticked 2026-11-15 (#5358).*
- [x] 0.3 D-L1-9 initialled, with the envelope's fields: rail (`AGENT_PAY_TOKEN`,
      `AP4M`, `OTHER`), per-transaction limit and currency, period budget and
      period, merchant scope (domains, merchant category codes), expiry, the
      consenting person (a member of the tenant), the token requestor (agent
      platform) and its token reference. No field may carry a credential.
      *Recorded in the master, with these fields; its D-L1-9 row reads
      "**decided 2026-11-11** (owner): adopt". Ticked 2026-11-15 (#5358).*
- [x] 0.4 Framework mapping: which requirements in the existing library the
      Phase 3 evidence is filed against (candidates: OWASP agentic ASI03 and
      ASI02, EU AI Act Article 14, SOC 2 CC6, DORA, AIUC-1), and whether a
      PCI DSS library is wanted at all (default: no). *Recorded 2026-11-11:
      `ASI03`, `ASI02`, `Art.14`, `CC6.1`–`CC6.3`, `DORA.Art.9`, AIUC-1
      `B006`; no PCI DSS library.*
- [x] 0.5 D-L1-10 initialled, with the trigger for Phase 4:
      written API access for at least one tenant's token requestor, plus a
      sandbox. *Recorded in the master, with this trigger; its D-L1-10 row
      reads "**decided 2026-11-11** (owner): adopt; Phases 1-3 need no
      access". Ticked 2026-11-15 (#5358).*

**Prompt.**
```text
Context (main 3.340.0): the agentic IAM subsystem has a register (RegisteredAgent,
assertActivatable), a harness scanner (inflect-agent-harness/3; the code source knows
LangChain, LangGraph and the Claude Agent SDK by FRAMEWORK_MARKERS), agent
recertification, a kill switch, per-agent evidence and an external write ladder on
IntegrationConnection.externalWriteMode. Nothing records that an agent can pay. No
card data exists anywhere in the product. The library has no PCI DSS framework.
Mastercard Agent Pay gives registered agents Agentic Tokens (network tokens bound to an
agent, a consent policy and a merchant scope); API access is gated; Agent Pay for
Machines (x402) has been in pilot since 2026-10-20.

Task: Phase 0 of docs/ai-architecture/mastercard-agent-pay.md. (1) Write
docs/implementation-notes/2026-MM-DD-agent-pay-decisions.md recording what
Mastercard's own documentation says is available to a governance tool (token status,
consent policy, suspension, third-party authorisation, AP4M terms, authentication,
the Web Bot Auth tag and directory), each answer sourced, each gap stated. (2) Record
D-L1-8/9/10 as initialled and the envelope's field list. (3) Extend
firstSecretShapedMember with a card-number shape (13-19 digits passing Luhn), with
tests that a harness report carrying one is refused and that ordinary numeric fields
(limits, MCCs, budgets) are not. (4) Record the framework mapping for Phase 3.

Constraints: no Mastercard API is called; no payment credential is requested, stored
or logged; the product's own agents get no payment capability.

Done when: the note answers 0.1 from primary sources and the card-number refusal is
tested.
```

**Hardening.** D-L1-8 (the PCI line is held by a refusal in code, not by a
sentence), G10 (the decisions live in a dated note), G2 (the note decides
whether any later Mastercard call makes Mastercard a sub-processor or is the
customer's own connection, the way directory integrations are).

### Phase 1 — Spending authority on the register

**Sub-phases.**
- [x] 1.1 `AgentSpendingAuthority`, tenant-scoped with RLS and a two-tenant
      test (G7): one row per agent per rail, the envelope from 0.3, `status`
      (`DECLARED`, `REVIEWED`, `SUSPENDED_REQUESTED`, `WITHDRAWN`), and who
      declared and who reviewed it. One writer usecase,
      `usecases/agent-spending-authority.ts`, under `admin.agent_registry`,
      held by a single-write-seam guard.
- [x] 1.2 Four eyes: declaring an envelope or widening any field of it needs a
      second person to review it, never the declarer and never the agent's
      owner (the profile-approval and recertification precedents). A CHECK
      backs the usecase. Narrowing needs one person.
- [x] 1.3 Activation: `assertActivatable` refuses `SPENDING_AUTHORITY_UNREVIEWED`
      for an agent with an envelope nobody has reviewed: DECLARED, or
      SUSPENDED_REQUESTED by a kill before any review. A later widening on an
      ACTIVE agent raises a HIGH finding rather than suspending it (the
      auditor-independence precedent: a later break is a finding, not a
      refusal); a review or a withdrawal closes it.
- [x] 1.4 Recertification: an AGENT campaign's pack gains a spending-authority
      section, and a narrowing may propose reducing or withdrawing the
      envelope. Accepting it writes the declaration and opens a task for the
      owner to apply the change at the token requestor, because Inflect
      cannot apply it until Phase 4. *The pack section is built 2026-11-20
      (#5333), and so is the withdrawal, on every ground the owner decided
      that day (below). It proposes withdrawing, never a lower limit, and the
      fourth ground is a reviewer's confirmation rather than a scan.*
- [x] 1.5 Kill switch and owner-orphan pass: engaging an AGENT-scope kill, or
      containing an orphaned agent, on an agent with spending authority
      moves the row to `SUSPENDED_REQUESTED` and opens a task naming the
      token requestor and the token reference. Lifting the kill does not
      reverse it; a person does.
- [x] 1.6 Retention classification in `docs/data-retention.md` (the ratchet
      requires it) and an inventory row in the governance pack. *Both built;
      the inventory row 2026-11-20 (#5333).*

**Where Phase 1 stands (2026-11-20).** Every sub-phase is built. 1.1, 1.2, 1.3, 1.5 and 1.6:
`AgentSpendingAuthority` (migration `20261112090100_agent_spending_authority`),
its one writer `src/app-layer/usecases/agent-spending-authority.ts` and the pure
comparison in `src/lib/agentic/spending-authority.ts`
(`docs/implementation-notes/2026-11-11-agent-spending-authority.md`). Since
2026-11-20 (#5333) the writer has its routes, under `admin.agent_registry`
(`/api/t/:slug/admin/agents/:agentId/spending-authority`, `…/:rail` and
`…/:rail/review`), and the agent's register page has a **Spending authority**
card on its overview, which offers each act only where the writer would take it
(`getAgentSpendingAuthorityState`). The governance pack's agent inventory
reports each agent's rails and review standing, with two counts. An AGENT
campaign's reviewer pack carries a spending-authority section, in the hashed
sections, so the campaign's evidence covers it (3.3).

The half of 1.4 that changes an envelope from a campaign is built too
(2026-11-20, #5333), on the owner's decisions of that day
(`docs/implementation-notes/2026-11-20-agent-pay-envelope-withdrawal.md`). A pack
proposes WITHDRAWING an envelope, never reducing a limit, and records each
ground that holds: it had lapsed by the end of the campaign's window
(`EXPIRED_BY_WINDOW_END`), it is still SUSPENDED_REQUESTED after a kill
(`SUSPENDED_AFTER_KILL`), no second person ever reviewed the declaration on
the row (`NEVER_REVIEWED`), or it lapses after the window but before the
campaign's due date (`EXPIRES_DURING_CAMPAIGN`). The fourth ground the owner
named, that the agent can no longer pay, is never derived from a scan: the
campaign's reviewer confirms it on a rail, which opens a proposal with the
ground `NO_PAYMENT_ABILITY_CONFIRMED` and their name, decided like the others. The proposal is a row of
`AccessReviewAgentSpendingWithdrawal` (migration
`20261120120000_access_review_agent_spending_withdrawal`), a sibling of the
grant narrowing with the same one-way triggers. Accepting it under
`access_reviews.decide` withdraws the declaration the pack described through
the envelope writer's one internal path
(`withdrawSpendingAuthorityForRecertificationInTx`; the public writer keeps
`admin.agent_registry`) and opens a task for the agent's owner to revoke the
token at its requestor. A pending withdrawal holds the subject's verdict and
the close; the agent's owner may not decide one.

A reviewer reduces an envelope, rather than withdrawing it, on the register
page: a pack never proposes a lower limit.

**Prompt.**
```text
Context (main 3.340.0 + Phase 0): D-L1-8/9 and the envelope fields are recorded; the
register's activation preconditions live in assertActivatable; agent recertification
packs and narrowings live in usecases/access-review-agent.ts; the kill switch and
owner-orphan pass engage AGENT-scope kills; single-write-seam guards hold each table's
writer; every tenant table needs RLS and a two-tenant test.

Task: Phase 1. (1) AgentSpendingAuthority in prisma/schema/agentic.prisma with RLS,
tenantId-leading indexes and a two-tenant behavioural test. (2)
usecases/agent-spending-authority.ts, the only writer, under admin.agent_registry:
declare, widen, narrow, review, withdraw; widening and declaring need a reviewer who is
neither the declarer nor the agent's owner (usecase + CHECK); every value passes the
card-number refusal. (3) assertActivatable refuses SPENDING_AUTHORITY_UNREVIEWED; a
widening on an ACTIVE agent raises a HIGH finding. (4) Recertification pack section and
a narrowing that proposes a reduction and opens a task. (5) An AGENT-scope kill or an
orphan containment sets SUSPENDED_REQUESTED and opens a task naming the token requestor.
(6) docs/data-retention.md row; single-write-seam guard entry.

Constraints: no Mastercard call; no credential field; the envelope is a declaration to
review, never a grant Inflect enforces at payment time.

Done when: an agent with an unreviewed envelope cannot be activated, and killing it
opens the suspension task, both proved by tests.
```

**Hardening.** G7 (RLS and the two-tenant test), G10 (single writer guarded;
four eyes held twice), D-L1-8 (card-number refusal on every writer), the
agentic IAM rule that a later break is a finding.

### Phase 2 — Discover payment capability the register does not know

**Sub-phases.**
- [x] 2.1 The `code` source recognises Agent Pay and x402 client libraries,
      by package names confirmed in 0.1, added to `FRAMEWORK_MARKERS`. The
      fact is "this agent's code can initiate a payment", NOT MET only, as
      the Agent SDK mapping is: code shows a capability and never that a
      control works. An unresolved import is `UNPARSEABLE`, never dropped.
      *Built 2026-11-12 for x402's payer clients* (`x402-fetch`,
      `x402-axios`, `@x402/fetch`, `@x402/axios`, PyPI `x402`; confirmed from
      the registries, since 0.1 confirmed no Mastercard package), in
      `packages/agent-harness-scanner/src/sources/code/payment.ts` (removed
      by scanent #26; the reader is scanent's since). Deviation,
      stated: the libraries are NOT in `FRAMEWORK_MARKERS`, because the
      capability is attributed to an agent the same file defines, which
      already carries a framework marker; a payment helper in another file is
      a stated limit, not "no capability". An entry point used as a value
      (an alias, an argument, an object's value, a literal `getattr` or
      subscript) is a capability; a dynamic import in an agent file, a bare
      `import_module` and a computed `getattr` on a payment module are
      `UNPARSEABLE`. Agent Pay tokens wait for a confirmed package.
- [x] 2.2 A new fact needs a new contract id: `inflect-agent-harness/4` is
      `/3` plus the payment-capability fact and nothing else, a strict schema
      beside the others, produced by the reference scanner and the fake
      scanner. *Built 2026-11-12: the optional per-agent
      `paymentCapabilities[]` (protocol, library, `code://` locator), three
      states as `models[]` has; the scanner speaks `/4` (0.13.0).*
- [x] 2.3 The pure planner raises `SPENDING_AGENT_UNDECLARED` when a scan
      links a payment-capable agent to a register row with no envelope, and
      closes it only on positive evidence: an envelope reviewed. *Built
      2026-11-12; an envelope awaiting review holds the finding.* Deviation,
      stated: the design also let a complete `code` read that no longer shows
      the capability close it. Review found the reader reports `[]` where it
      cannot see (a helper module, a value it cannot resolve), so that close
      was on absence, not evidence, and it is not built. A person who removed
      the client closes the finding; a later scan reopens it only if it sees
      the client again. A narrowing, for the owner to confirm.
- [x] 2.4 Know Your Agent cross-check: the register records the agent's Web
      Bot Auth key directory URL; Inflect fetches and validates it with
      [`web-bot-auth.md`](./web-bot-auth.md) Phase 3's verifier pieces
      (`safeFetch`, cached, capped) and records whether it is valid and which
      key ids it holds. An invalid or unreachable directory on an agent with
      spending authority is a finding, `AGENT_SIGNING_DIRECTORY_INVALID`.
      *Built 2026-12-22: one record per agent (`AgentSigningDirectory`), set,
      checked and cleared by a register manager on the agent's Spending
      authority card, read when it is recorded, on request, and every day at
      06:19 UTC. VALID means the site answered at the standard path with the
      directory media type, inside the reader's limits, and listed at least
      one usable Ed25519 key. It does not mean that the directory's own
      response signature was checked, that the keys are this agent's, or that
      the agent signs with them. A definitive failure opens the finding at
      once; no answer, a 5xx or a "try again" answer, only after two failed
      daily checks. It closes on a later valid read, or when a person withdraws the agent's last live
      envelope; clearing or changing the address, or an envelope that expires,
      holds it. A spending agent with no directory recorded raises nothing and
      reads "not recorded". Deviation, stated: each check reads the directory
      afresh (once per address in a daily run) rather than through the
      reader's cache, because a cached answer is not a check.*
- [x] 2.5 Fixtures: synthetic repositories that pay through each recognised
      library, one that imports and never calls, and one that hides the
      import behind a variable. Their expected facts are an evaluation
      record (G11). *Built 2026-11-12:
      `tests/fixtures/agent-pay-scanner/payment-capability-record.json`,
      fifteen cases, read by
      `tests/unit/agent-harness-scanner/payment-capability-code-source.test.ts`;
      both were removed with the in-repo scanner by scanent #26, which carries
      the reader.*

**Where Phase 2 stands (2026-12-22).** All of it is built: 2.1, 2.2, 2.3 and
2.5 on 2026-11-12, and 2.4 on 2026-12-22, once Web Bot Auth Phase 3's directory
reader existed. `/4` widens what the ingest
accepts, so the scanner DPIA carries an amendment for it, which the owner
signed on 2026-11-12; the scanner ships `/4` once that pull request merges.
Phase 3 did not wait for 2.4: 3.3 was built on 2026-11-20 with the pack section
of 1.4, and 3.1 and 3.2 on 2026-12-21, so with 2.4 Phases 1 to 3 are built and
this framework is complete by the master roadmap's definition (Phase 3). Two
things stay open outside it: 0.1's questions to Mastercard, and Phase 4, which
waits for Mastercard's API access. The
monthly evidence of 3.1 and the governance pack's report 7 do not carry the
directory's state. See
`docs/implementation-notes/2026-11-12-agent-pay-discover.md`,
`docs/implementation-notes/2026-12-21-agent-spending-authority-evidence.md` and
`docs/implementation-notes/2026-12-22-agent-signing-directory.md`.

**Prompt.**
```text
Context (main 3.340.0 + Phase 1): AgentSpendingAuthority exists; the reference scanner's
code source parses statically (sources/code/), recognises frameworks by FRAMEWORK_MARKERS
and reports NOT-MET-only facts; the ingest verifies a report against the strict schema of
the id it names; harness findings are planned in src/lib/agentic/harness-findings.ts;
web-bot-auth Phase 3 provides verify.ts and a cached safeFetch directory reader.

Task: Phase 2. (1) Add the Agent Pay and x402 client packages named in the Phase 0
note to FRAMEWORK_MARKERS; report a payment-capability fact, NOT MET only, UNPARSEABLE
when unresolved. (2) inflect-agent-harness/4 = /3 + that fact, a new strict schema;
the reference and fake scanners produce it. (3) Planner: SPENDING_AGENT_UNDECLARED opens
on a linked agent with the capability and no envelope; closes only on a reviewed
envelope or a complete code read without the capability. (4) Register field for the
agent's key directory URL; validation through web-bot-auth's verifier pieces;
AGENT_SIGNING_DIRECTORY_INVALID finding. (5) Synthetic fixtures and an evaluation
record of the expected facts.

Constraints: the scanner never runs scanned code; a report naming /4 must not be read
by the /3 schema; the directory URL is fetched through safeFetch only, with the cache.

Done when: the fixtures' record passes and a payment-capable agent with no envelope
raises the finding end to end.
```

**Hardening.** The harness contract rules (a new fact is a new strict id;
code counts only against an agent; closes on positive evidence only), G6
(the directory URL is tenant-entered), G11 (the fixtures are a record).

### Phase 3 — Evidence and the governance pack

**Sub-phases.**
- [x] 3.1 A per-agent evidence kind, `AGENT_SPENDING_AUTHORITY_PER_AGENT`,
      one artefact per agent per month on the controls 0.4 chose: the
      envelope as declared, its reviews, findings and kill events. It
      follows the per-agent evidence rules (#3700): a per-agent kind, not an
      agent column on a tenant-wide kind; nothing written CURRENT for a
      retired agent. *Built 2026-12-21, for each agent that held an envelope
      at some moment of the month, on OWASP ASI03 and ASI02, EU AI Act
      Article 14, SOC 2 CC6.1, CC6.2 and CC6.3, DORA Article 9 and AIUC-1
      B006. The month is `APPROVED` only when a second person has reviewed
      every envelope in force and any search of agent code for undeclared
      payment the workspace set up covered it in full; `NEEDS_REVIEW`
      otherwise, with the reasons in the body, and corrected in one direction
      as a harness month is. A finding, a kill or the size of a limit never
      decides it. The body carries the limits and the currency, merchants as
      counts, and no token requestor or reference, person, agent name or free
      text.* An envelope is one row changed in place, so a month that ended is
      written again only for an agent none of whose envelopes changed since;
      the others keep what the month's last daily pass wrote.
- [x] 3.2 The governance pack gains a report: agents with spending authority,
      by rail, with each envelope's last review and any open finding.
      "None" is reported as a count of zero with its basis, never as a clean
      bill when the scan behind it was incomplete. *Built 2026-12-21 as report
      7 (`spending-authority`), on `/agents/reports` and in the filed
      document. The register's counts stand beside what they rest on, and "no
      agent can pay without a reviewed limit" is a number only when every
      trusted scanner that reads agent code read it in full in the window
      under a contract that looks for payment clients (`/4` on);
      `NOT_ASSESSED` otherwise, with the basis saying whether nobody looked or
      a scan fell short. An open finding is counted whatever the scan's
      state. A scan now keeps the contract it was sent under
      (`AgentHarnessScan.contract`); one stored before that is not known to
      have looked, so the figure reads `NOT_ASSESSED` until the next scan.*
- [x] 3.3 The recertification evidence hash covers the spending-authority
      section, so an auditor can recompute it from stored rows. *Built
      2026-11-20 (#5333): the section is in the pack's `sectionsJson`, whose
      `contentHash` the campaign's closing evidence carries.*

**Hardening.** The per-agent evidence rules, zero is never complete
(invariant 5 of the recertification section), G11.

### Phase 4 — Read and suspend through Mastercard (conditional)

Starts only when 0.5's trigger is met. Until then, Phases 1–3 deliver the
whole governance value with a person applying changes at the token
requestor.

**Sub-phases.**
- [ ] 4.1 Provider `mastercard-agent-pay`: a customer-owned integration
      connection holding the token requestor's API credentials, encrypted
      under the tenant's DEK (Epic B), never logged. The API hosts are code
      constants (sandbox and production), never tenant-writable (G6).
- [ ] 4.2 Read first: token status and consent policy for each declared
      envelope's token reference. `SPENDING_ENVELOPE_DRIFT` opens when the
      observed envelope is wider than the declared one, and closes only on a
      complete read that agrees.
- [ ] 4.3 Suspend through the external write ladder, on its own connection
      and endpoint (the Entra service-principal disable is the pattern):
      DISABLED reads nothing; DRY_RUN records intent; PROPOSE_ONLY opens a
      proposal a person approves; AUTOMATIC suspends on an AGENT-scope kill
      or an orphan containment. A 2xx is `ACCEPTED`, never `APPLIED`, until
      a read confirms the token is suspended.
- [ ] 4.4 The suspension is not reversed by lifting the kill; resuming a
      token is a person's act at the token requestor, as re-enabling a
      disabled account is in the JML subsystem.

**Hardening.** G2 (the connection's classification from 0.1), G6, G9 (two
keys: the deployment's provider switch and the connection's rung), the
external write ladder's rules (its own rung, accepted-not-applied,
`INDETERMINATE` on an ambiguous answer), D-L1-8 (the connection holds API
credentials, never payment credentials).

## Evals for this framework

| What | How | Record |
| --- | --- | --- |
| The PCI line | card-number shapes refused by the harness contract and every writer; ordinary numbers accepted | CI |
| Register rules | four eyes on widening; activation refusal; kill opens the suspension task; two-tenant isolation | CI |
| Discovery | synthetic repositories per recognised library, including the evasions | scanner fixture record (G11), gates Phase 2 |
| Key directory | valid, invalid and unreachable directories through the web-bot-auth directory reader, and what each does to the finding | CI |
| Mastercard contract | sandbox contract tests for read and suspend, recorded per API version | Phase 4 record |

## Updating the master

Flip the row on the master [Status board](../ai-architecture-roadmap.md#status-board)
per phase; D-L1-8, D-L1-9 and D-L1-10 in the decision table. When Phase 1
lands, the master's Layer 1 current-state paragraph says the register records
spending authority; when Phase 4 lands, the Agent Pay node in **The target,
with status** turns green.

## Sources read

Read on 2026-10-30 through search, pending Phase 0.1's reading of
Mastercard's own documentation:

- [Mastercard Agent Pay](https://www.mastercard.com/us/en/business/artificial-intelligence/mastercard-agent-pay.html)
  and [the agentic token framework](https://www.mastercard.com/us/en/news-and-trends/stories/2025/agentic-commerce-framework.html)
- [Mastercard Developers: agentic commerce guide, Level 1](https://developer.mastercard.com/merchant-cloud/documentation/tutorials-and-guides/agentic-commerce-guide/21/)
- [Mastercard: Agent Pay for Machines in action](https://www.mastercard.com/global/en/news-and-trends/press/2026/october/Mastercard-Agent-Pay-for-Machines-in-action.html)
- [Cloudflare blog: securing agentic commerce with Visa and Mastercard](https://blog.cloudflare.com/secure-agentic-commerce/)
- [Mastercard Developers Agent Toolkit](https://developer.mastercard.com/platform/documentation/agent-toolkit/)

Read on 2026-11-11 for Phase 0.1, through search excerpts of the Mastercard
Developers pages (the hosts were not reachable from the session); each page and
what it was taken to say is listed in the
[Phase 0 note](../implementation-notes/2026-11-11-agent-pay-decisions.md).
