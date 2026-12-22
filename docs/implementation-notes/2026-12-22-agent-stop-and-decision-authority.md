# 2026-12-22 — A stop holds at every step, and a decision is a person's

**Commit:** `fix(security): a stopped agent sends and reads nothing, and only a person decides a proposal`

## Design

An agent's standing (its status, and the platform, tenant and agent kill
switches) was asked where a tool call starts. Three other moments now ask it
too, or ask the matching question.

```
tool call   authorizeToolCall                unchanged
resource,   authorizeResourceRead,           the kill switch as before, and now
prompt,     authorizePromptGet               the agent's status; read again at
subscribe                                    each poll of an open subscription
send        agentStopRefusalAtSend           asked by the dispatch pass, the A2A
            (external-write-agent-stop.ts)   send and the in-run Work IQ send
decide      assertPersonDecides              approve, reject, bulk reject: no
            (agent-proposals.ts)             key, agent or job
```

What a stop holds at the send:

| | platform or tenant kill | agent kill | agent not ACTIVE |
|---|---|---|---|
| opened unattended (AUTOMATIC) | held | held | held |
| approved by a person | held | sent | sent |
| approved by a person, A2A task | held | held | sent |

Two records that a caller can add to are bounded as well. One verified receipt
is one row and one audit entry, by a digest of its decoded signature. The A2A
gRPC listener and the HTTP+JSON binding's GETs count callers by address before
the core looks anything up or records a refusal.

## Files

| File | Role |
|---|---|
| `src/app-layer/usecases/external-write-agent-stop.ts` | The one rule asked at a send |
| `src/lib/mcp/authorize.ts`, `src/lib/mcp/auth.ts`, `src/app/api/mcp/route.ts` | The agent's standing on every MCP method |
| `src/app-layer/usecases/agent-proposals.ts` | `assertPersonDecides` |
| `src/app-layer/usecases/agent-action-receipt.ts`, migration `20261222120000_agent_receipt_signature_digest` | One receipt, one row |
| `src/lib/agentic/a2a/grpc-server.ts`, `src/app/api/a2a/[tenantSlug]/rest/[...path]/route.ts` | Per-address limits |
| `src/lib/observability/request-id.ts` | The shape a caller's request id must have |

## Decisions

- **A held write is settled, not parked.** It ends FAILED by name, and lifting
  the kill does not send it. A write that waited out an incident would leave on
  a decision nobody is looking at any more; the agent can ask again.
- **A person's approval outlives an agent-only stop.** Stopping an agent takes
  nothing back from the review queue, so what a person approved stands on their
  decision. A tenant or platform kill stops the workspace's agent activity as a
  whole, so it holds an approved write too. An A2A task speaks to another
  organisation in the agent's name, so an agent kill already held it, and does.
- **The orphan pass's service-principal disable is exempt.** It is part of the
  stop, it names no agent, and its own send precondition bounds it.
- **A receipt posted again is answered, not refused.** A mediator that retries
  after a lost answer gets the stored row and a 200. The first submission's
  attribution stands. Copies stored before the column existed are kept, with no
  digest: the rows are evidence and are not merged.
- **The gRPC listener reads `x-real-ip` and never `x-forwarded-for`.** Caddy sets
  the first to the address that connected to it. A list is something a caller
  can add to.
