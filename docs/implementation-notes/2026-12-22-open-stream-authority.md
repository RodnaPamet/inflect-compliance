# 2026-12-22 — An open stream follows the authority that opened it

## Design

A request is authorized when it arrives. An event stream then stays open for
minutes, and nothing on the request path looks at it again. Three streams (the
notification bell, a run's live tail, an assistant turn) now ask, while they
are open, whether their reader would still be admitted.

The rule is in two halves, kept apart so that the timing has one definition and
the question has one definition:

- `guardStream` decides WHEN. Before anything is delivered, if the last answer
  is older than 5 seconds; once a minute while nothing is delivered; and never
  past 15 minutes, when the stream ends and the reader opens a new one through
  every gate again. A burst shares one question and is written in order.
- `streamAuthority` decides WHAT. For a person: the session row, the
  `sessionVersion` backstop, an ACTIVE membership in a workspace that is not
  deleted. For a key: the key's own tail and the agent it speaks for. A route
  that asked for a permission passes it, and it is judged on a context resolved
  at that moment.

A refusal and an answer that cannot be read both end the stream. The bell sends
`event: end` with a reason and closes; `EventSource` reconnects after the
`retry` it was given (1 to 5 seconds, spread out), and a reader who may no
longer listen is refused there, which `EventSource` does not retry. The run tail
sends its own `end` with `access`. An assistant turn shows a refusal and aborts
the model call.

Personal notifications are for the signed-in person. Listing, marking and
streaming them refuse an API key and an agent, whose `userId` is somebody
else's.

A read keyed by a task id asks for the task first wherever the rows it returns
carry no row policy of their own. The activity feed reads the audit trail, whose
rows know only their workspace.

## What one open stream costs

| Stream | One answer | A minute, idle | A minute, busiest |
| --- | --- | --- | --- |
| Bell | 3 single-row indexed reads | 3 reads | 12 answers, 36 reads |
| Run tail, assistant | the same, and a member's context resolved | 1 answer | 12 answers |

An idle tab therefore costs less than the bell's own poll, and no answer holds a
connection between questions. One person holds at most 10 bells per workspace in
one process; past it the tab is answered 429 and polls.

## Files

| File | Role |
| --- | --- |
| `src/lib/http/stream-guard.ts` | When a stream asks, and what each answer does |
| `src/app-layer/stream-authority.ts` | What is asked, for a person and for a key |
| `src/lib/security/session-tracker.ts` | `isSessionLive`, a read that touches nothing |
| `src/lib/notifications/notification-sse.ts` | The bell's stream, its end and its cap |
| `src/app-layer/usecases/notification.ts` | A person's own notifications, a person only |
| `src/app/api/t/[tenantSlug]/agent-runs/[id]/stream/route.ts` | The run tail |
| `src/app/api/t/[tenantSlug]/assistant/stream/route.ts` | The assistant turn |
| `src/app-layer/usecases/task.ts` | The activity feed's check; watchers who left |
| `src/components/layout/notifications-bell.tsx` | Reads the list when a stream re-opens |

## Decisions

- **An unreadable answer ends the stream.** The request path is fail-open on a
  session read, because refusing would sign everybody out. A stream has nothing
  to lose: its reader reconnects, and the request path decides.
- **The question does not move `lastActiveAt`.** An open tab is not a person at
  work, and the oldest-session eviction reads that column.
- **PM's change notices keep their own re-check.** They carry no content, and
  their owner decisions place the session check at the 15-minute renewal. A2A
  and MCP subscriptions ask before every event and every poll already.
- **A second factor, an identity provider's rule and a key's address range are
  asked at the renewal, not in between.** They are decided by a sign-in or a
  request, which a stream has only when it opens.
- **The bell reads its list when a stream re-opens.** A stream replays nothing,
  so what was published between two of them reached nobody.
- **A watcher who left keeps the row.** It says what they watched; only the bell
  is withheld, and it returns if they do.
