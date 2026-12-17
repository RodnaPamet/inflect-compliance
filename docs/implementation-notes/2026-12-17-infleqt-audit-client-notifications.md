# 2026-12-17 — Infleqt Audit 3e, part 1: telling the client

**Commit:** see the pull request for #6240 (part 1 of 2).

## Design

Owner decisions 73-76 of `docs/infleqt-audit-roadmap.md`:

- 73: a client user is emailed when a request is opened for them, returned for
  more, and as it comes due (a week, a day, the day itself); accepted,
  cancelled and comments stay on the bell.
- 74: every email is in the workspace's default language, as every email
  already is (`notifications/email-wording.ts`).
- 75: a weekly summary on Monday morning of what waits for them, sent only when
  something does.
- 76: the summary is the one client email they can switch off.

Before 3e the server already rang Clients on the bell, but nothing let a
Client read it: the client frame had no bell, the workspace notification API
is outside the client namespace, and every bell linked to the auditors' request
page, which the edge refuses a Client. Part 1 makes what exists reachable and
prepares the emails; part 2 writes them.

```
bell writers ──► readClientUserIds ──► CLIENT? /t/<slug>/client/requests/<id>
                  (membership role,       firm?  /t/<slug>/audits/requests/<id>
                   read fresh)

client frame ──► NotificationsBell client ──► GET  /api/t/<slug>/client/notifications
                                           └► POST /api/t/<slug>/client/notifications/<id>/read
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/notifications/client-links.ts` | The client paths and the one read of which recipients are Clients |
| `src/app-layer/notifications/evidence-request.ts` | Request bells: a Client's links to the client page |
| `src/app-layer/notifications/comment.ts`, `usecases/comments.ts` | A comment on a request rings the Clients it is asked of, with their link |
| `src/app-layer/usecases/audit-evidence-requests.ts` | The opening email sends a Client to its request list |
| `src/app-layer/usecases/client-notifications.ts` | The Client's own bell: list and mark read |
| `src/app/api/t/[tenantSlug]/client/notifications/**` | Its two routes, behind `getClientCtx` |
| `src/lib/auth/client-paths.ts` | The mark-read POST, the eighth client write template |
| `src/components/layout/notifications-bell.tsx` | The shared bell's `client` mode |
| `src/app/t/[tenantSlug]/client/layout.tsx` | The bell in the client header |
| `prisma/migrations/20261217100000_email_client_evidence_request_types` | Three email types, alone |
| `src/app-layer/notifications/templates.ts`, `enqueue.ts` | Their templates, in both languages |

## Decisions

- **Two deploys.** The three `EmailNotificationType` values land in their own
  migration with nothing writing them (rule 4): a worker that has not heard of
  a value fails reading a row that holds it. Part 2 writes them.
- **The role is read at write time, per recipient.** One request can be asked
  of Clients and, in a workspace that left the audit edition, of firm members;
  each gets the link they can follow. The membership is read fresh, not taken
  from the caller.
- **A Client is told of a comment on a request asked of it, and only that.** It
  holds no comment key, so the reader rule that admits firm members would leave
  it out; a manager who is not asked is not told, as for status bells.
- **The client bell lists only links into the client namespace.** A bell
  written before 3e, or one any other writer points at a firm page, is a link
  the Client is refused, so it is not shown rather than shown broken.
- **Mark read is a POST to `…/:id/read`**, not the workspace route's PUT on the
  id: the client namespace admits a write only at an exact template, and a
  POST-only list keeps that set small.
- **The shared bell, not a second one.** The client mode changes the base URL,
  the mark-read request, drops the stream and the inbox link; the rendering,
  polling and wording are the bell's own.
