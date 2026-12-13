# 2026-12-13 — Agent 365 Step 6b: the messaging endpoint

## Design

Microsoft delivers a Teams or Outlook message to an agent's Entra identity
through the Bot Framework Connector, as a POST to the endpoint registered for
the agent's blueprint. Inflect's endpoint is one URL per workspace,
`/api/agent365/:tenantSlug/messages`, and `handleInboundAgent365Message`
decides in this order:

```
slug → workspace (edition side door `agent365-message`)
activity → a message addressed to recipient.agenticAppId
         → an ACTIVE AgentEntraIdentity of this workspace with that app id
token    → verifyBotFrameworkToken(audience ∈ {blueprint app id, identity app id})
         → the activity's Entra tenant is the identity's
         → the identity's connection still names its tenant and blueprint
claim    → Agent365Message RECEIVED (unique: identity, conversation, activity)
decide   → sender is a member (both ways) → text present and short enough
         → agent ACTIVE, not killed, breaker not latched
         → profile version in force allows MESSAGE
         → startWorkflowRun(member ctx + agentId, profile:@vN:message, {message})
record   → the claim moves once to its outcome; one audit row
```

What Microsoft documents, and so what the verifier holds: issuer
`https://api.botframework.com`, the fixed OpenID document and its key set
(RS256, endorsements), five minutes of skew, and a `serviceUrl` claim equal to
the activity's. What it does not document: whether the audience is the
blueprint's app id or the agent identity's. The owner chose "either of ours",
taken from Inflect's record of the addressed identity (#6341).

## Files

| File | Role |
| --- | --- |
| `src/app-layer/integrations/providers/microsoft-agent-365/bot-framework-token.ts` | The Connector token check, with its own key fetch through `safeFetch` so it can honour endorsements |
| `src/app-layer/integrations/providers/microsoft-agent-365/activity.ts` | The activity reader: a Teams message or an Outlook email notification, as one MESSAGE |
| `src/app-layer/usecases/agent-365-messages.ts` | The decision, the member match and the record |
| `src/app/api/agent365/[tenantSlug]/messages/route.ts` | The route: body cap, and an answer that says only accepted or refused |
| `prisma/schema/agentic.prisma`, migration `20261213220000_agent365_message` | `Agent365Message`, its CHECKs, RLS and the decided-once trigger |
| `src/lib/agentic/agent-profile.ts`, `src/app-layer/usecases/agent-profile-runs.ts` | The `:message` key and its declared input; MESSAGE becomes writable |
| `src/lib/edition/edition.ts`, `src/lib/auth/guard.ts` | The side door and the machine-caller prefix |

## Decisions

- **A key suffix, not a flag on the run.** A profile definition declared no
  input, so a profile run had no way to receive a person's words. The Test run
  already marks itself in the key, which every reader (the worker included)
  sees, so a message run does the same with `:message`, and its definition
  declares `message` as its one input. The run's input is then sealed,
  labelled `agent.run-input` and fenced as untrusted data by the existing
  machinery. The generic start path cannot use the key (`PROFILE_MESSAGE_KEY`).
- **Members are matched both ways.** Forwards from the object id through the
  directory sync to one user; backwards through 5a's `resolveOwnerSponsor`,
  which must give the same object id. A second account carrying the address
  makes the match ambiguous rather than a guess. External auditors and Clients
  run no agent and are refused as non-members.
- **Claim first.** Concurrent redeliveries of one activity could otherwise
  start two runs. The `RECEIVED` row and its unique key decide which delivery
  acts; the trigger freezes the row once it leaves `RECEIVED`. A process that
  dies between the claim and the decision leaves a `RECEIVED` row, and a
  redelivery of that activity then starts nothing: the message is lost rather
  than run twice.
- **The 512-character input cap applies.** A run's input value is capped at
  `MAX_RUN_INPUT_VALUE_CHARS`, so a longer message is refused
  (`REFUSED_TOO_LONG`) rather than truncated, which would change its meaning.
  Long Outlook emails meet this first; raising the cap is a separate decision.
- **The door says nothing.** A refused delivery is answered with a bare 400 or
  401 and its reason is logged as a code. A decided message (started or
  refused) is answered 200: it was received. The reply to the person is 6c's.
- **No reply yet.** The record keeps what a reply needs (the conversation and
  the service URL the signed token named). Microsoft documents neither the
  reply's scope for an agent identity nor the production service hosts, so 6c
  is built switched off and allowlisted, per the owner's decisions.
