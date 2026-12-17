# 2026-12-17 — CRM inbox sync and triage (P08.2a)

## Design

P08's second step: read a connected team mailbox into CRM's inbox, route
each conversation to the people allowed to see it, and let sellers work it
(take, assign, link to an account or person, close, reopen). Nothing is sent:
replies, the reviewed outbox and its delivery failures are P08.2a2; the page
is P08.2b.

```
manager (crm.team_manage, a person)
   └─ POST admin/crm/channels/:id/sync ─► ModuleOutboxEvent (crm-channel-sync)
                                            one waiting per connection
module-outbox-dispatch ─► crm-channel-sync job ─► applyCrmChannelSync
   └─ syncCrmMailbox (system principal, workspace from the outbox row)
        loop ≤ 10 pages of 100:
          adapter.listMail(cursor)              OUTSIDE any transaction
          tx: lock connection, ask again        live? unpaused? same grant time? same cursor?
              insert messages (skip duplicates) one per (connection, provider id)
              upsert threads, route them        SHARED / PRIVATE
              move the cursor
        consume the event                       after the run
sellers ─► crm/inbox/threads…                    list · read · take · assign
                                                 link · unlink · close · reopen · share
```

The adapter contract gained `listMail`. The synthetic provider reads
`CrmChannelFixtureMessage` rows (written only by tests and seeds; `app_user`
cannot change them) in sequence order, answers a cursor `syn-mail.<seq>`, and
keeps bodies out of a page unless the grant carries the content scope. A
cursor whose next messages are no longer kept (fixture rows removed from the
front) answers `CURSOR_EXPIRED`, and a revoked token `GRANT_REVOKED`, so
every failure is exercised in process.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm-channels.prisma`, migration `20261217160000_crm_mail_threads` | Thread, message and fixture models; CHECKs, guard triggers, RLS, grants |
| `src/lib/crm/channels/{contract,synthetic,resolve}.ts` | `listMail` on the adapter contract and the synthetic mailbox |
| `src/app-layer/usecases/crm/mail-sync.ts` | Request, job, page-by-page read, routing |
| `src/app-layer/usecases/crm/mail-threads.ts` | Inbox list, detail and triage commands |
| `src/app-layer/usecases/crm/channel-connections.ts` | Bodies removed on content-off and revoke; a removed member's conversations unassigned |
| `src/app-layer/usecases/crm/policy.ts` | `visibleMailThreadWhere`, `isCrmMailReviewer`, `assertMayAssignMailToOthers` |
| `src/lib/permissions.ts` | `crm.mail_review` (OWNER, ADMIN; no key scope) |
| `src/app/api/t/[tenantSlug]/crm/inbox/threads/…`, `admin/crm/channels/[connectionId]/sync` | Routes |

## Decisions

- **Read outside, write inside, ask again under the lock.** A provider call
  never runs inside a transaction. Each page's transaction locks the
  connection and compares what the read started from (revocation, pause,
  when the grant was made, the cursor). Anything moved, and the page is dropped
  with nothing written: a revocation during a run stops it, and two runs at
  once cannot both move the cursor.
- **The event is consumed after the run, not inside its effect.** The
  module-outbox contract stamps an event in the transaction of its effect.
  Here the effect is several transactions, one per page, so there is no one
  transaction to stamp in. The effect is idempotent on its own (a unique key
  per connection and provider message id, a cursor moved only from the value
  read), so a retry or a duplicate delivery writes nothing twice; the
  contract document records the exception.
- **Route by the other side, never by the mailbox.** An inbound message is
  routed by its sender, an outbound one by its recipients, and the mailbox's
  own address is left out. People are matched by the keyed address hash CRM
  already stores. An address two people share, or more counterparts than the
  router reads, is ambiguous; ambiguity and private records make a
  conversation private, as CRM.md asks.
- **Private is sticky in one direction.** A shared conversation that brings
  in a private or ambiguous address becomes private again. A private one
  stays private until a reviewer shares it: a later shared message does not
  undo a reason to keep it private.
- **Bodies follow the content switch.** The subject is metadata and always
  kept (sanitised, capped). A body is kept only while the switch is on,
  checked under the lock, and turning it off or revoking removes every body
  of the connection in that same transaction. The message trigger admits
  only that removal; everything the provider said is otherwise frozen.
- **Visibility is the mailbox's named members.** Holding `crm.view` is not
  enough: a conversation belongs to the members a manager put on the
  connection. Private ones also need `crm.mail_review`, which is a person's
  (no API-key scope reaches it), and an API key sees no conversation at all.
- **Linking never touches mail.** Link and unlink change CRM's association
  and nothing else; the import reversal now keeps a created account or
  person that a conversation links, as it keeps one with deals.
- **No periodic read yet.** A per-workspace schedule needs a tenant-carrying
  dispatcher (a `crm-` job with no workspace in its payload pauses as
  `NO_TENANT`), so the read is on request until P08.2a2.
