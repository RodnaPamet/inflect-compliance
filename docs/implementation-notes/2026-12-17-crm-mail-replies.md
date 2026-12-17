# 2026-12-17 — CRM inbox replies through a reviewed outbox (P08.2a2)

## Design

P08's step 2 asks to "assign, link, reopen and reply through a reviewed
outbox", to "track delivery failures", and to keep private mail and
suppressed recipients out of it. P08.2a built the inbox and its triage; this
step adds the reply. Nothing reaches a real mailbox: the only provider is
the synthetic one inside Inflect.

"Reviewed outbox" is read as: a reply is stored and queued, never sent from
the request; the job that sends it reviews everything again at the moment of
sending; and an outcome nobody observed is reviewed by a person rather than
guessed.

```
assignee or sales manager
   └─ POST crm/inbox/threads/:id/replies ─► CrmMailReply QUEUED
        + ModuleOutboxEvent crm-mail-reply-send          one transaction
module-outbox-dispatch ─► crm-mail-reply-send ─► applyCrmMailReplySend
   tx 1: lock connection, lock reply
         still QUEUED? author active, sees it, may reply?
         mailbox live, unpaused, reply switch on, text kept?
         recipient not suppressed (latest fact, mail_reply or *)?
         ── no  ─► FAILED / SUPPRESSED with a code, event consumed
         ── yes ─► SENDING, committed            attempt on record first
   adapter.sendMail                               outside any transaction
   tx 2: lock, still SENDING?
         SENT ─► OUTBOUND copy on the conversation, delivery PENDING
         FAILED ─► only failures that say nothing was sent
         UNKNOWN ─► timeout, odd answer, throw
         event consumed
author or manager ─► cancel (QUEUED only) · resolve (UNKNOWN or stalled)
sync / send ─► checkCrmMailDeliveries ─► DELIVERED / FAILED (audited)
```

The recipient is the sender of the conversation's latest inbound message.
A caller never names an address, so a reply cannot be pointed at somebody
the conversation never heard from.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm-channels.prisma`, `enums.prisma`, `auth.prisma` | `CrmMailReply`, its status, outcome and delivery enums, relations |
| `prisma/migrations/20261217180000_crm_mail_replies/` | table, shape CHECK, `crm_mail_reply_guard`, grants without DELETE, RLS |
| `src/lib/crm/channels/contract.ts`, `synthetic.ts` | `sendMail`, `mailDelivery`, `SEND_FAILURES_NOT_SENT`; the synthetic sender's tags |
| `src/app-layer/usecases/crm/mail-replies.ts` | queue, cancel, resolve, the send job, delivery checks, the read model |
| `src/app-layer/usecases/crm/policy.ts` | who may reply on a conversation, who may change a reply |
| `src/app-layer/usecases/crm/mail-threads.ts` | a conversation's replies and its `can.reply` |
| `src/app-layer/usecases/crm/mail-sync.ts` | asks delivery after each read |
| `src/app-layer/usecases/crm/channel-connections.ts` | content off or revoke also removes reply bodies |
| `src/app/api/t/[tenantSlug]/crm/inbox/…` | three POST routes |
| `src/lib/modules/crm/jobs.ts`, executor registry, manifest, ownership map | the job and the routes |

## Decisions

- **The attempt is committed before the request.** The reply is SENDING in
  a committed transaction before the provider is asked (Architecture.md: an
  attempt is persisted before a provider request). A job that dies after
  that leaves a SENDING row; past `CRM_MAIL_REPLY_SEND_GRACE_MS` it reads as
  UNKNOWN (`STALLED`).
- **Unknown is never resent.** Only the failures that say the message did
  not leave (refused, grant revoked, unavailable) settle FAILED. A timeout,
  an answer out of shape or a throw is UNKNOWN, and nothing sends it again.
  Its author or a sales manager looks in the mailbox and records
  RESOLVED_SENT or RESOLVED_NOT_SENT; the unknown's code is kept. A second
  run of the job finds the reply no longer QUEUED and does nothing.
- **Suppression is the latest fact.** An address is suppressed when its
  latest consent fact withdraws `mail_reply` or every purpose (CRM.md: the
  latest suppression overrides any snapshot). No record is not suppression:
  a reply answers somebody who wrote first. It is checked at queueing and
  again at sending.
- **A bounce is not a withdrawal.** A failed delivery is recorded and
  audited. Only the person, or a member recording their words, withdraws
  consent; reading a bounce as one would let a mail server change consent.
- **Re-checked as the author.** At sending the job asks whether the author
  is still an active member who sees the conversation and may reply on it.
  A seller who was moved off the conversation, or left, is refused
  `AUTHOR_NOT_ALLOWED`.
- **The text is frozen.** The trigger freezes the recipient, subject, body,
  author, conversation and command; the encrypted columns admit only the key
  rotation's re-wrap and, for the body, removal. A reply's status moves only
  along its graph with the version one higher each step, and delivery moves
  only from PENDING.
- **Reply bodies follow the content switch.** Turning content off, or
  revoking the connection, removes reply bodies with the messages'. A queued
  reply whose body was removed is refused `SENDING_NOT_GRANTED`.
- **The copy dedupes with the sync.** The sent reply's OUTBOUND copy is
  stored under the provider's message id, so a later read of the mailbox
  finds it and stores nothing twice.
- **Cancel races the send.** Cancel takes the reply's lock and only a
  QUEUED reply; once the job has claimed it, cancel answers 409.
- **No periodic read yet.** Delivery is asked after a send and after each
  synchronisation. A scheduled per-workspace read stays deferred: a CRM job
  with no workspace in its payload pauses as `NO_TENANT`.
