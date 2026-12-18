# 2026-12-17 — CRM inbox page (P08.2b)

## Design

The screen for P08.2a's conversations and P08.2a2's reviewed reply outbox:
`crm/inbox`, a main page of CRM. One new server read, nothing else on the
server.

```
page.tsx (server)          getTenantCtx; isCrmMailReviewer
  ├─ listCrmMailThreads(view, connectionId, limit 50)   the first page
  └─ listCrmInboxMailboxes                              the mailbox filter
       └─ InboxClient      views (ToggleGroup) · mailbox filter · DataTable · Load more
            └─ ThreadSheet GET crm/inbox/threads/<id>
                 ├─ take / leave / assign   POST …/assign  { expectedVersion, assigneeUserId }
                 ├─ link                    LinkThreadModal  → POST …/link
                 ├─ unlink                  UnlinkThreadDialog → POST …/unlink
                 ├─ share / close / reopen  POST …/<command> { expectedVersion }
                 ├─ messages                the stored copies, bodies only while kept
                 ├─ replies                 status, recipient, outcome, delivery
                 │    ├─ discard            CancelReplyDialog → POST crm/inbox/replies/<id>/cancel
                 │    └─ record outcome     ResolveReplyModal → POST …/resolve { outcome }
                 └─ ReplyComposer           POST …/replies { body, commandId }
```

The list's first page is read on the server for the view and the mailbox in
the URL, and the browser then asks the API for the same path
(`inboxListPath`), so a filter in the URL is the server's query. The view,
the mailbox and the open conversation live in the URL (`replaceState`, and
`popstate` restores them).

## Files

| File | Role |
| --- | --- |
| `crm/inbox/page.tsx` | The view and mailbox from the URL, the first page, the mailboxes |
| `crm/inbox/InboxClient.tsx` | Views, mailbox filter, the list, the sheet's mount |
| `crm/inbox/ThreadSheet.tsx` | One conversation: state, commands, messages, replies, reply box |
| `crm/inbox/ReplyComposer.tsx` | Write a reply, queue it with a command id kept across retries |
| `crm/inbox/LinkThreadModal.tsx` | Pick the account and the person the conversation is about |
| `crm/inbox/UnlinkThreadDialog.tsx` | Danger confirmation for dropping CRM's link |
| `crm/inbox/CancelReplyDialog.tsx` | Danger confirmation for discarding a queued reply |
| `crm/inbox/ResolveReplyModal.tsx` | Record what the mailbox shows for an UNKNOWN reply |
| `crm/inbox/use-thread-commands.ts` | One POST per command, the toasts, the stale handling |
| `crm/inbox/inbox-ui.ts` | Wire types, value lists, pure helpers (views, paths, ids) |
| `crm/inbox/filter-defs.ts` | The mailbox filter |
| `usecases/crm/mail-threads.ts` | `listCrmInboxMailboxes`, the filter's one read |

## Decisions

- **The server decides what is offered.** Every command is shown from the
  detail's `can` and each reply's `can`; the page never recomputes them from
  the role, so a later rule on the server needs no page change. The assignee
  picker appears only where `can.assignOthers` says so.
- **Private review is a view, held on the server.** The private-review view
  is offered only to `crm.mail_review` holders, and a URL naming it reads as
  the inbox for anybody else; the server's own visibility rule still decides
  what any view returns.
- **The mailbox filter names no address.** `listCrmInboxMailboxes` returns
  the label, the id and whether the connection was revoked, for the mailboxes
  the person is on, and nothing to a key.
- **A reply is queued, not sent, and the page says so.** The toast reads
  "Reply queued"; the row then shows what the outbox did. One command id is
  kept across retries of the same text, so a retry after a lost answer
  replays the first reply instead of queueing a second; a changed text gets a
  new id.
- **UNKNOWN is resolved by a person, never resent.** An UNKNOWN reply offers
  "Record what happened", sent or not sent as the mailbox shows, to its author or a
  sales manager (the reply's `can.resolve`). There is no resend button.
- **Unlink is a confirmation, not an undo toast.** It is a version-checked
  command that leaves the mail untouched and is reversed by linking again, as
  the finance unlink is.
- **A stale refusal is read again, never retried.** A `CRM_STALE_VERSION`
  reloads the conversation and asks the person to act again.
- **Three primaries**: the reply box's "Send reply", the link dialog's "Link" and
  the record-outcome dialog's "Record". Everything else opens a dialog or
  makes one reversible change and is secondary or ghost.
