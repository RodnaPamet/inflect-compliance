# 2026-12-13 — Agent 365 Step 6c: the reply to a Teams or Outlook message

## Design

A message 6b decided is owed one reply: a fixed sentence when it was refused, or
the run's answer when its run settles. The reply is queued by the database and
sent by a job, and the job sends nothing until a source constant is turned on.

```
Agent365Message RECEIVED → refused ─┐  trigger agent365_message_reply_on_decision
Agent365Message RECEIVED → STARTED  │    (refusal at once; an answer too if the run
                                    │     had already settled)
WorkflowRun RUNNING → settled ──────┤  trigger agent365_message_reply_on_run_settled
                                    ▼
                         Agent365MessageReply PENDING
                                    │  agent-365-message-reply (every minute)
                                    ▼
   claim → AGENT365_REPLIES_ACTIVE? ── no ──► HELD / REPLIES_NOT_ACTIVE
                │ yes
   older than an hour? ──► EXPIRED / TOO_LATE
   identity ACTIVE, connection still its own? ──► CANCELLED
   service URL host on REPLY_SERVICE_HOSTS? ──► REFUSED (host name logged)
   compose (workspace language): refusal sentence | answer (guardEgress) +
           proposals waiting + run link
   token: blueprint → token exchange (fmi_path) → agent identity →
          https://api.botframework.com/.default, held to aud/app-only/agent/tenant
   POST {serviceUrl}/v3/conversations/{id}/activities/{activityId}
      2xx SENT · 429/5xx back-off then FAILED · 401/403 REFUSED · other REJECTED
```

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261213230000_agent365_message_reply/migration.sql` | The outbox table, its CHECKs, two SECURITY DEFINER triggers, RLS, INSERT/DELETE revoked from `app_user` |
| `prisma/schema/agentic.prisma`, `auth.prisma` | `Agent365MessageReply` and its relations |
| `src/app-layer/integrations/providers/microsoft-agent-365/reply-activation.ts` | `AGENT365_REPLIES_ACTIVE = false` |
| `src/app-layer/integrations/providers/microsoft-agent-365/bot-framework-reply.ts` | The Bot Framework token hop, the host check, the reply POST |
| `src/app-layer/usecases/agent-365-message-replies.ts` | The sweep: claim, hold, expire, re-check, compose, send, settle |
| `src/app-layer/jobs/agent-365-message-reply.ts` + registry, schedule, types | The every-minute job |
| `src/lib/observability/integration-metrics.ts` | `agent365.message.reply.outcome` |
| `messages/en.json`, `messages/bg.json` | `agent365Reply.*` |

## Decisions

- **Triggers, not the usecase, queue a reply.** A run's status has many writers
  (the worker, the reaper, an operator's Abort, the settle helpers); the same
  shape as `a2a_push_enqueue` and `agent365_telemetry_enqueue` means none can
  forget. The decision trigger also covers the race where a fast worker settles
  the run before 6b's decision writes `runId`: the run trigger then found no
  message, so the decision trigger queues the answer.
- **INSERT and DELETE revoked by name.** The repository's default privileges
  grant `app_user` every new table in full, so `GRANT SELECT, UPDATE` alone
  does not take INSERT away; the telemetry migration's comment claims it does.
  This migration revokes both and its test proves an `app_user` insert fails.
- **Held, not unscheduled, while off.** The job runs and settles every reply
  `HELD`, so a dashboard tells "switched off" from "nothing arrived", and a
  reply queued while off is never sent hours later when it is turned on.
- **An hour, then expired.** A reply is a pointer back to the run; arriving
  after the conversation has moved on, it is noise.
- **Text composed at send time, never stored.** The row carries a kind, a
  status and a code. The answer comes from `settledRunAnswerText` (the A2A
  answer reader, which does not scan) and passes `guardEgress` in the reply
  sweep, the same discipline as the other two outbound readers.
- **The workspace's language**, through `workspaceTranslator`, for refusals to
  non-members too: the agent is the workspace's, and the sender is unknown.
- **Unknown outcomes read as the run refusal**: it tells a stranger nothing.
- **The host list is a source constant** (`smba.trafficmanager.net`, owner
  decision); a new host is added on the evidence of a live delivery naming it.
