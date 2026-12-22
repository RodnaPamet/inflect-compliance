# A2A mapping onto the authority funnel

> **Status: living design** — the peer register and card pinning ship with step
> 2e (#3673), and carrying tasks in both directions with step 4b (#3679), built
> against an in-process fake peer. See "Current state (true today)" for what
> exists and "Roadmap (future direction)" for what is still open.

How an A2A (Agent2Agent) task travels through Inflect without a second
authority model. The threats, boundaries and controls for every hop are in
[`docs/a2a-threat-model.md`](a2a-threat-model.md); this document is the
mapping it calls for, and states the rules 4b built to.

## The rule: A2A adds no second authority model

A peer is a registered principal for **identity and attribution, never for
authority**. Nothing about A2A grants a tool, a permission key, an API scope or
an autonomy rung, to a peer or to anything a peer causes. Every A2A task maps
onto a path that already exists and is decided where that path is decided
today:

| Direction | Becomes | Decided by |
| --- | --- | --- |
| Inbound task (a peer asks Inflect) | a run input for ONE registered Inflect agent, guarded and labelled third-party | the receiving agent's chain: credential → registration gate → `resolveAgentAuthority` → `authorizeToolCall` on every call → a proposal a person approves for every write to Inflect's data |
| Outbound task (an Inflect agent asks a peer) | an external tool call | the agent's grant, the pin a person accepted, the connection's rung on the external write ladder, the approved parameter set, the prior-state read and the journal |

The peer's own record holds admission facts only: who it is, who answers for
it, its supplier and risk tier, the key its messages must be signed with, the
card a person accepted, and whether it is active (`PeerAgent` in
`prisma/schema/agentic.prisma`). It has no authority column, and adding one
would be the second authority model this document exists to rule out.

## Current state (true today)

- **The peer register.** `PeerAgent`, one row per peer per tenant, under
  row-level security with `FORCE`, a tenant-leading index, and no `DELETE` for
  `app_user`: a peer is RETIRED (one-way, held by a trigger), never deleted.
  The only writer is `src/app-layer/usecases/peer-agents.ts`.
- **The routes.** `/api/t/:slug/admin/agents/peers` (list, register),
  `…/peers/:peerId` (read; change name, owner, tier or status),
  `…/peers/:peerId/card` (read the live card for review) and
  `…/peers/:peerId/card/approve`. Each carries a literal
  `requirePermission('admin.agent_registry')`. **That key is the owner's
  decision (2026-10-18) on the threat model's residual R3**: registering and
  pinning are configuration, which sits with the register;
  `admin.agent_external_tools` stays the key for an agent's call leaving the
  tenant, so the authority that acts never configures whom it talks to.
- **Card pinning, with no trust on first use.** Registration reads the card and
  records what it saw (`observedCardHash`); it pins nothing. A person reads the
  live card through the review route, which returns the card itself, and
  approves the hash they reviewed. The approval reads the card again and is
  refused (409) when it no longer matches. The pin carries the approver, the
  time, a revision and the hash it replaced, and the approval is audited with
  hashes and never with card text.
- **The hash** (`src/lib/agentic/peer-agent-card.ts`) is version-prefixed
  (`a2a-agent-card/v1`) and covers the whole card as served. Three component
  hashes say what moved: the text a model reads (the card's name and
  description; each skill's name, description and examples, hashed as exact
  code units), the endpoint and its authentication, and everything else.
- **Admission.** `evaluatePeerAdmission` is deny by default. A peer is admitted
  only when it is ACTIVE, its owner is an ACTIVE member, its tier is scored, it
  has a pin, its live card could be read, and that card matches the pin.
  `checkPeerAdmission` in the usecase reads the live card and applies it;
  `admitPeerMessage` applies the same rule before every message in both
  directions, against a copy of the card at most 15 minutes old
  (`src/lib/agentic/a2a/card-cache.ts`, owner decision R18).
- **The card fetch** (`src/lib/agentic/peer-agent-card-fetch.ts`) is https
  only, goes through `safeFetch`, is bounded by a deadline and a 64 KiB cap that
  aborts the transfer, and is a registered sink in
  `tests/guards/ssrf-egress-coverage.test.ts`. A failed read names a reason and
  carries no body.
- **The signal.** `agentic.peer_card.check` counts every card read by outcome;
  `CHANGED` is the one to alert on.

### Inflect's own card, and what Inflect is called

Each tenant publishes one agent card, `GET /api/a2a/:tenantSlug/agent-card.json`
(#3742, `src/lib/agentic/a2a/own-card.ts`), and **the card's URL is the tenant's
A2A identity**: the sender of every receipt it signs and the recipient every
peer must address, the same for every peer, built on `APP_URL` and never on a
request. Inflect names a peer by its card URL, so naming itself the same way is
what lets one Inflect tenant pin another (owner decision 2026-10-20).

- **What it names.** The per-tenant endpoint, the identity, the receipt format,
  the public key in force and, for seven days after a rotation, the previous
  one with the time it stops being named. No agent list, no tool or workflow
  name, no tenant name.
- **Signed** by the key in force, over a domain-separated canonical form, and
  deterministic, so a peer's pin holds until a key changes. A changed card is
  something the PEER re-approves (pinning rule 6 of the threat model).
- **Public by necessity**, rate-limited by IP, and one 404 for every reason
  there is no card: an unknown tenant, no signing key, no `https` `APP_URL`.
- **No public origin, no A2A.** Without an `https` `APP_URL` there is no
  identity, so every message in either direction refuses `NO_PUBLIC_ORIGIN`
  and the send tool is not offered.

### Two kinds of inbound principal

Almost everything below describes a **peer**: another agent with its own card,
its own Ed25519 key and a mutual pin. A second kind now exists.

A **host consumer** is a host that calls Inflect as a *client* — SAP Joule is
the first (#3861, ADR 0003). It publishes no card to pin, holds no signing key,
and authenticates with an OAuth2 client-credentials bearer instead of a signed
receipt. It is a separate principal with its own model, its own token endpoint
and its own evidence table, and **nothing about a peer is waived to accommodate
it**: a host-consumer token is recognised before the peer path and never falls
through to it, so no peer check can be reached by a host-consumer credential.

Three differences are worth holding in mind while reading the rest, because the
sections below are written about peers:

| | peer | host consumer |
| --- | --- | --- |
| authenticates with | an `iflp_` credential **and** a per-message receipt (Ed25519, or Ed25519 + ML-DSA-65 when the peer's key holds a half, #6090) | a 15-minute signed JWT from the token endpoint |
| identity established by | a person reading and pinning its live card | a person creating the consumer and issuing its credentials |
| evidence kept | `PeerAgentMessage` — the signed statement, signature and body, re-verifiable from the row alone | `HostConsumerMessage` — the exact body, client id and token `jti` |

**The third row is not a like-for-like swap and the threat model says so (R25).**
A receipt proves authorship by a key its holder cannot repudiate; the evidence
row proves what arrived and under which token. Non-repudiation is weaker on this
path, nothing restores it, and it was admitted by owner decision on that
understanding rather than by an argument that the two are equivalent.

What does carry across unchanged, because it was never keyed on which principal
called: the `PROPOSE_ONLY` clamp on external writes (R17), the refusal of any
outbound A2A send from a run an inbound request started (R14), the `workflowKeys`
allowlist (R6), a kill switch read uncached (R11) and an hourly quota (R13).
Both principals are bound to exactly one receiving registered agent.

Both gates must be on for a host consumer to be admitted at all: the deployment
flag `A2A_HOST_CONSUMERS` and the per-tenant `a2aHostConsumersEnabled`, both
default off. The tenant's is the decision that carries the weaker guarantee, so
a deployment-wide flag alone does not make it.

**A host consumer that negotiates v1.0 speaks v1.0's shapes both ways** (#6149).
`A2A-Version: 1.0` selects v1.0's method names, and since #6149 also its
protobuf-JSON shapes (`src/lib/agentic/a2a/v1-wire.ts`). A request's message
may use roles `ROLE_USER` / `ROLE_AGENT` and parts `{ text }` / `{ data }`
(`{ url }` and `{ raw }` are files, refused by name), and its configuration
`returnImmediately`. A `tenant` parameter must name this workspace. A message
still in the v0.3 shape is read as before. Answers leave in v1.0's shapes, after
the egress guard: `GetTask` a `Task` with no `kind`, `SendMessage` the oneof
`{ task }`, and each streamed event the oneof `StreamResponse`. A v0.3 caller,
and every pinned peer, is unchanged: a peer's answers are signed over their
exact bytes.

**The HTTP+JSON binding is a translation, for host consumers only** (#6124,
owner decisions of 2026-12-06). The v1.0 card lists a second interface,
`<origin>/api/a2a/:tenantSlug/rest`, with v1.0's REST paths (`POST
/message:send`, `GET /tasks/{id}`, `POST /tasks/{id}:subscribe`, … and the
proto's `/{tenant}/…` forms). The route
(`src/app/api/a2a/[tenantSlug]/rest/[...path]/route.ts`) turns each request
into the v1.0 JSON-RPC request it means (`rest-binding.ts`), calls
`handleInboundA2a` with `binding: 'HTTP+JSON'`, and turns the answer back: a
result alone, SSE events carrying the result alone, and refusals as
`google.rpc.Status` with the spec's `ErrorInfo` where the refusal is one of the
spec's errors. It decides nothing itself. The core admits a host consumer
there and refuses every other credential before the peer path reads anything
(`BINDING_ADMITS_HOST_CONSUMERS_ONLY`, with an `AUTHZ_DENIED` row): a peer's
receipt covers a JSON-RPC body, and a REST read has none. It speaks v1.0 only,
reading an absent `A2A-Version` as 1.0. A POST body is placed into the
request as received, after it parses as one JSON value, so the stored
evidence holds the caller's bytes; a send under a fixed id keeps the
same-body replay refusal, while each read takes a fresh id so polling is not a
replay.

**The gRPC binding is the same translation, in its own container, for host
consumers only** (#6124, owner decisions of 2026-12-06). The `a2a-grpc` service
(`scripts/a2a-grpc.ts`, the app image with its entrypoint overridden) serves
`lf.a2a.v1.A2AService` from the normative proto, vendored byte for byte at
`vendor/a2a-proto/v1.0.1` with its provenance. Caddy terminates TLS at the
public origin and routes `/lf.a2a.v1.A2AService/*` to it over h2c, so the card
names the interface at that origin (`protocolBinding: 'GRPC'`, listed only
while `A2A_GRPC_INTERFACE` is on, which the canonical Compose file sets beside
the service). Each call is decoded into canonical proto3 JSON, which is v1.0's
JSON, made the JSON-RPC request it means (`grpc-binding.ts`: the RPC name is
the method, the message is `params`, its `tenant` names the workspace), and
handed to `handleInboundA2a` with `binding: 'GRPC'`; the core refuses every
credential but a host consumer's, as it does for REST. Answers are encoded
strictly: a member the proto does not define fails the call INTERNAL rather
than being dropped. A refusal is a gRPC status (§5.4) with a
`google.rpc.Status` in `grpc-status-details-bin`, whose `ErrorInfo` names the
`a2a-protocol.org` domain for the spec's own errors only. Server streams
(`SendStreamingMessage`, `SubscribeToTask`) carry one `StreamResponse` per
event. The listener's healthcheck is one real call, `GetTask` with no tenant,
which it refuses before the core is asked.

### Inbound: a task becomes a run input

There are two ways in, and one admission. `POST /api/a2a/:tenantSlug` is the
endpoint the card names: it finds the peer from the SHA-256 of its bearer,
through a unique index on the credential hash. `POST /api/a2a/:tenantSlug/peers/:peerId`
names the peer in the path, and stays for peers already given it. Both cap the
body at 64 KiB and call `handleInboundA2a`
(`src/app-layer/usecases/a2a-inbound.ts`), which holds the endpoint's whole
authorization because no session stands behind the caller.

1. **Admission before parsing.** Nothing the peer wrote is parsed until the
   peer is identified, its kill is read, its `iflp_` bearer matches the live
   per-peer credential in constant time, its receipt verifies against its
   registered key over the exact body, and it is admitted against the 15-minute
   card copy, and the tenant must hold a signing key of its own. Then the
   peer's own quota (`PeerAgent.inboundMessagesPerHour`, default 60, set with
   the register key and held to 1..1000), the replay check (the
   message is recorded, and a message id seen before is refused), and the
   tenant's two run caps, which must both be set. A refusal tells the peer
   "refused" and nothing else; the reason goes to an `AUTHZ_DENIED` audit row
   and the `agentic.a2a.message` metric.
2. **One receiving agent.** The credential (`PeerAgentInboundCredential`) binds
   the peer to exactly one registered agent and to an allowlist of workflow
   keys, as `TenantApiKey.agentId` binds a key. The run's principal is the
   peer's accountable owner, resolved as a member at the moment of the message.
   The allowlist lives on the credential and not on `PeerAgent`, so the peer
   record keeps no column that decides what runs. Retiring the receiving agent
   revokes the credential in the retirement cascade, so the next message fails
   at the credential check.
3. **Guarded, labelled input.** The task text enters the run input only inside
   an envelope labelled `THIRD_PARTY_INGESTED` (source `a2a.peer-task` in
   `src/lib/agentic/content-provenance.ts`), and `startWorkflowRun` scans the
   whole input with `assertNoReviewRequired` before the run row exists: a flag
   or a block refuses, with no run.
4. **Writes stay where they are.** The run is the receiving agent's, through
   `authorizeToolCall` on every step with the agent's own allowlist, so a peer
   reaches no tool the agent was not granted. A write to Inflect's data is a
   proposal a person approves. A write to another system follows its
   connection's rung, clamped to `PROPOSE_ONLY` (`clampForInboundA2a`, owner
   decision R17). A peer-started run is offered no A2A send (R14). The run
   records `inboundPeerId` and `inboundMessageId`, written once, and the
   context that marks it peer-started is restored on resume.
5. **The answer.** The task's state and the run's proposals by status, after
   `guardEgress`; a pending proposal is reported as pending, never as done.
   `tasks/get` reaches only a run this peer started.
6. **The list.** `tasks/list` (#6122, owner decisions of 2026-12-05) returns
   the tasks this peer started in the last thirty days, newest first, paged
   by an opaque token, and filterable by state (either spelling) and context.
   Each task names its id, context and state only: no answer and no
   proposals, which stay `tasks/get`'s, one task at a time. It is a pinned
   peer's alone; a host consumer's `tasks/list` or `ListTasks` is refused
   `UnsupportedOperationError`. `CancelTask` stays refused: cancelling a run is
   a person's authority. A not-found task is the generic refusal, whose code
   `-32001` is the specification's `TaskNotFoundError`.
7. **The stream.** `message/stream` and `tasks/resubscribe` (#6123, owner
   decisions of 2026-12-06; v1.0 `SendStreamingMessage` and `SubscribeToTask`
   for a host consumer) are `message/send` and `tasks/get` answered as
   `text/event-stream` (`src/lib/agentic/a2a/stream.ts`). A stream reports
   only what `tasks/get` would: the run's status is read every two seconds,
   and each time it moves one event carries the task as `tasks/get` answers
   it, after `guardEgress`. A run that ends sends its final state and closes
   the stream; a stream closes after ten minutes in any case, and on shutdown,
   and the caller resubscribes. A pinned peer's every event carries its own
   RESULT receipt over that event's exact bytes in the SSE `id:` field, kept as
   an OUTBOUND `PeerAgentMessage` like every answer; a host consumer's events
   carry none. Each principal may hold two open streams per process, and the
   slot is reserved before a run starts, so `STREAM_LIMIT` (429) starts
   nothing. The caller is re-admitted before every event (a peer's kill and
   credential; a host consumer's whole admission but the hourly quota), and a
   refusal ends the stream with nothing more sent. The peer card and the
   host-consumer cards declare streaming.
8. **Push notifications.** A pinned peer may ask to be told when its task
   moves (#6123, owner decisions of 2026-12-06): `tasks/pushNotificationConfig/set`,
   `get`, `list` and `delete` on a task it started, or a
   `pushNotificationConfig` on `message/send` and `message/stream`. A push goes
   only to the ONE URL saved for the peer (`PeerAgent.pushUrl`, set on the
   peer's page by someone holding the register key, https only, checked by
   `checkWebhookUrl` when saved): a configuration naming any other URL is
   refused `PUSH_URL_NOT_ON_FILE` before a run starts, so a peer never chooses
   where Inflect dials. A configuration asking Inflect to authenticate to the
   receiver is refused. The peer's optional `token` is kept encrypted
   (`A2aPushSubscription.notificationToken`) and echoed in `X-A2A-Notification-Token`; an
   answer never repeats it. A trigger on `WorkflowRun` writes an
   `A2aPushDelivery` row each time a subscribed run's status changes, and
   setting a subscription queues one for the status the run is in, so a run
   that already ended still reports how. The every-minute `a2a-push-delivery`
   job sends each as the task `tasks/get` would answer at that status, after
   `guardEgress`, through `wirePost` (`safeFetch`, the secret scan), signed by
   the workspace's key: a RESULT receipt over the exact bytes, answering the
   task that set the subscription, in `x-inflect-a2a-receipt`, and kept as an
   OUTBOUND `PeerAgentMessage`. Before each send the peer is checked again: its
   push URL unchanged, not killed, still admitted. Three attempts (a minute,
   then five minutes apart), then the push is given up; `tasks/get` still
   answers. The peer card declares `pushNotifications: true`. A host consumer
   gets no push: its push methods answer `PushNotificationNotSupportedError` and
   a push configuration on its task is refused.
9. **The extended card.** A pinned peer may read its own view with
   `agent/getAuthenticatedExtendedCard` (#6124, owner decisions of
   2026-12-06), which the peer card declares with
   `supportsAuthenticatedExtendedCard: true`. The answer is the public peer
   card plus what concerns that peer alone: as `skills`, the workflows its
   credential admits (each with its reviewed public copy where it has one),
   and under `x-inflect-peer` its inbound quota and the push URL on file for
   it. Nothing about any other peer or agent. It is an answer, signed with a
   RESULT receipt like every other, and never pinned, so it carries no card
   signature. A host consumer has none: its cards say
   `supportsAuthenticatedExtendedCard: false` (v0.3) or omit it (v1.0), and
   both spellings of the method are refused `UnsupportedOperationError`.
10. **The card's JWS.** Every card Inflect serves (the peer card, the host
   card and the v1.0 card) carries the spec's `signatures` (#6124, owner
   decisions of 2026-12-06): one JWS, alg `EdDSA`, `kid` the key's
   fingerprint, the public key in the protected header as `jwk`, over the
   RFC 8785 form of the card without `signatures`, made with the same
   workspace key as `x-inflect-signature`. Inflect's own signature covers
   neither signature member, the JWS covers Inflect's, so neither depends on
   the other. A stock client verifies the JWS; Inflect's verifier checks
   both, and a JWS that is present must verify. A card from a deployment
   that predates it carries none and is judged on Inflect's signature. The
   key is trusted because a person pinned the card, never because a header
   names it. It shipped in the same change as push, so the peer card changed
   once. Post-quantum signatures on the card come later, with #6090/#6091.

### Outbound: a task is an external tool call

1. **The send is a tool.** An `a2a-peer` connection
   (`src/app-layer/integrations/providers/a2a-peer-provider.ts`) names one peer
   and holds, as its secret, the credential that peer issued. Its tool
   `mcp__<connectionId>__a2a_send_task` is granted like any external tool, and
   is offered to a run only while the connection is above `DISABLED`, no kill is
   in force on the peer, and the peer is admitted.
2. **Every send is a write.** The rung is the connection's, on the external
   write ladder, whatever the peer declares: `DRY_RUN` journals the intent and
   sends nothing, `PROPOSE_ONLY` makes an `EXTERNAL_WRITE` proposal a person
   approves, and `AUTOMATIC` opens a journal row inside an approved parameter
   set. The prior state is the pinned card hash, endpoint hash and revision and
   the conversation the task continues. Nothing is sent from the call: the
   dispatch pass is the only sender, and before it sends it re-reads both kills,
   admission and whether the pin it recorded still holds. It then claims the row,
   so two passes send a task once; a claimed row that nobody settled becomes
   `INDETERMINATE` and is not sent again.
3. **One wire.** `sendA2aMessage` (`src/lib/agentic/a2a/client.ts`) is the third
   client on `wirePost`, with a closed method set and the secret egress scan.
4. **An accepted task is asked after** (#3743). A peer that answers a send with
   a task still `submitted` or `working` leaves the row `ACCEPTED`, and the
   reconcile pass asks it again with a signed `tasks/get` on the same rails: the
   kill, admission and the recorded pin, then a receipt each way. A verified
   `completed` promotes the row to `APPLIED`, a verified `failed`, `canceled` or
   `rejected` settles it `INDETERMINATE`, and an answer that does not verify
   settles it `INDETERMINATE` too. Nothing else moves it. A row is asked at most
   every quarter of its age, between ten minutes and six hours.

### Receipts on both sides

Every task and every result carries an `inflect-a2a-receipt/1` receipt in the
`x-inflect-a2a-receipt` header: an Ed25519 signature over the canonical
statement, which names the sender, the recipient, the kind, the message ids and
the digest of the exact body (`src/lib/agentic/a2a/receipt.ts`). Inbound
messages are verified against `PeerAgent.signingPublicKey`. Each tenant signs
with its own Ed25519 key, `TenantA2aSigningKey`, whose seed is encrypted under
the tenant's DEK; an OWNER generates and rotates it (`admin.tenant_lifecycle`),
and a tenant with no key refuses A2A in both directions with `NO_SIGNING_KEY`.
A rotation keeps the retired key's public half, and every receipt names the key
id (fingerprint) that signed it. Every message, sent or received, is kept with
its signature, its body and the public key it verifies under as a write-once
`PeerAgentMessage` row, from which `verifyStoredA2aReceipt` re-derives the
receipt. A reply whose receipt does not verify is discarded, and its journal
row settles `INDETERMINATE`.

Since post-quantum step 6 (#6091) a workspace's key also holds an ML-DSA-65
half, and signs everything with both: a rotation mints both halves, and a key
minted earlier gains its half on first use. Its receipts are then
`inflect-a2a-receipt/2`, in the compact header, its card is signed
`Ed25519+ML-DSA-65` with an ML-DSA-65 JWS entry, and its invitation acceptances
are version 2. The receipt version a key signs and the one a verifier requires
both come from the key: a peer whose stored key holds a half refuses a
version-1 receipt from it (`RECEIPT_DOWNGRADED`). The card names the half, so a
peer that pinned the card before the half existed re-approves it once, and its
approval records the half. The card's ML-DSA signatures are stored
(`TenantA2aCardSignature`) and reused, because ML-DSA signing is hedged and a
pin covers the whole card.

### The peers page

`/agents/peers`, reached from the agents Views menu, lists each peer with its
pin, card state and quota, and shows the tenant's signing key: its public key,
its ML-DSA-65 half and suite, and key id, and generate or rotate for an OWNER. A peer's own page carries its
kill switch, its inbound credential (issued with the token shown once, and
revoked), its quota, and every message with whether its receipt verifies. Each
action is gated as its route is.

### Connecting two workspaces: one invitation

Two Inflect workspaces connect with three acts instead of setting everything
up by hand on both sides (#3752, owner decisions 2026-11-11):

1. **Invite**, in A. A person picks who answers for the peer that accepts,
   its supplier and tier, and the one receiving agent and workflows it may
   reach (only workflows that need no input are offered: a peer's task carries
   text only). A gets one code, `<A's card URL>#iflinv_…`, shown once. It works
   once, expires in 7 days and is stored only as its SHA-256.
2. **Accept**, in B. A person pastes the code, reads A's card and approves it.
   That one act registers A with the key its card names, pins the card as read,
   issues A a token, POSTs a signed acceptance to A, and stores the token A
   answers with as B's outbound connection.
3. **Confirm**, in A. The acceptance registered B **unpinned** and stored B's
   token as A's outbound connection. A person approves B's card on its peer
   page, with the ordinary approval. Nothing flows until they do.

Every existing rule holds, because each step is the existing usecase. No card
is trusted on first use: B pins A by a person, A pins B by a person, and the
acceptance pins nothing on A's side. Both outbound connections start with no
rung stored, which reads as DISABLED.

The acceptance (`POST /api/a2a/:slug/invitations`) is the invitation's own
machine route. It is signed with the key the acceptor's OWN card names, over
the exact body, and is fresh for five minutes. So a leaked code cannot make A
register a card whose key the sender lacks. Where B sends it comes from A's
card as B's person pinned it, never from the code. A acts as the person who
created the invitation, re-read when the acceptance arrives: one who has left,
or lost the register key, refuses it. A workspace already connected to the
inviter refuses a new invitation from it (`ALREADY_CONNECTED`) rather than
risk its working token on a refused attempt.

### A kill per peer

`PeerAgentKillSwitch` is a sibling of the agent kill, not a column on the peer.
It is re-read uncached on every message in both directions, lifted only by a
person with a reason (an API key cannot lift it), audited both ways, and
exercised by the scheduled drill as the `PEER` scope. `PeerAgent.status`
SUSPENDED refuses admission as before.

### Who writes what

| Table | Only writer |
| --- | --- |
| `PeerAgentMessage` | `src/app-layer/usecases/a2a-messages.ts` |
| `PeerAgentKillSwitch` | `src/app-layer/usecases/a2a-peer-kill.ts` |
| `PeerAgentInboundCredential` | `src/app-layer/usecases/a2a-peer-credentials.ts` |
| `TenantA2aSigningKey` | `src/app-layer/usecases/a2a-signing-key.ts` |
| `PeerInvitation` | `src/app-layer/usecases/peer-invitations.ts` |
| `A2aPushSubscription` | `src/app-layer/usecases/a2a-push.ts` |
| `A2aPushDelivery` | the `workflow_run_a2a_push` trigger (insert) and `src/app-layer/usecases/a2a-push.ts` |

Held by `tests/guards/agent-harness-single-write-seam.test.ts`.


## Roadmap (future direction)

- **A real peer.** Step 4b was built and tested against an in-process fake
  peer. The pilot with a real vendor's agent stays open on #3752, and it is the
  first time a task crosses an organisation boundary.
- **A card per agent — asked for, and ANSWERED DIFFERENTLY (#3862).** The
  deferral below said a card listing an agent's skills waits "until a real peer
  asks for one". A host consumer asked. The answer was *not* a card per agent,
  and the reason is the one the deferral itself gave: every name it adds is
  something the tenant discloses.

  What shipped instead is a second VARIANT of the per-tenant card, at
  `/.well-known/agent.json` and `/.well-known/agent-card.json`, whose `skills`
  are PRODUCT workflows carrying reviewed public copy — identical for every
  tenant, naming no agent, no tool and no tenant. So the card stopped being
  empty without disclosing anything, which a per-agent card could not have
  done. The grant that decides what a given caller may actually invoke
  (`HostConsumer.workflowKeys`) is deliberately NOT on the card; it is enforced
  per request from the row in `startInboundRun`.

  The original deferral therefore still stands for what it actually covered: a
  card that names a tenant's agents does not exist and still waits for a reason
  to.

  *Superseded text, kept because the reasoning is still the governing one:*
  "The published card is one per tenant (#3742) and names no agent. A card per
  agent a tenant enables for A2A, listing that agent's skills, waits until a
  real peer asks for one, since every name it adds is something the tenant
  discloses."
