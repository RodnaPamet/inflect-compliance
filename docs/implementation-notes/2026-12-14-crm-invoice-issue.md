# 2026-12-14 — CRM invoice issuing and attempt reconciliation (P07.3a)

## Design

P07.3's first half: "Persist attempt state before dispatch. Treat an
unconfirmed outcome as unknown, block retries and require reconciliation."
CRM.md's failure example is the rule this change is built around: once a
command may have reached the accounting provider, a timeout moves the attempt
to Unknown, the payload hash, actor, time and reference are kept, and an
operator settles it from the external records. A queue retry never creates a
second document in that state, and safety is never inferred from a method or
an HTTP status.

```
finance (crm.finance_review)
  │
  ├─ POST …/intents/:id/issue        { connectionId, expectedVersion, commandId }
  │     tx 1: lock intent ─ write attempt (DISPATCHING, hash, tag inflect:<id>)
  │           first attempt: issuer CONNECTION + issuerConnectionId,
  │                          QUEUED → ISSUING, event ISSUE_STARTED
  │     send createInvoice            (no transaction open)
  │     read back the named invoice   (currency + gross must match)
  │     tx 2: settle the attempt
  │           ACCEPTED  → invoice link + intent LINKED (same tx)
  │           REFUSED / NOT_SENT → finance may try again, same connection
  │           UNKNOWN   → open until reconciled
  │
  ├─ GET  …/intents/:id/attempts/:attemptId/candidates
  │     complete search of the book since the attempt (less 10 min overlap):
  │     invoices carrying the tag, invoices with the intent's figures
  │
  └─ POST …/intents/:id/reconcile    { attemptId, expectedVersion, resolution, … }
        LINK        book invoice id → read back → TAGGED_IN_BOOK | MATCHED_IN_BOOK (note)
        NOT_ISSUED  NOT_IN_BOOK (complete search found nothing) | OTHER (note)
        anything the book does not bear out → UNRESOLVED, audited, nothing written
```

`CrmInvoiceAttempt` is the record: one row per attempt, numbered per intent,
holding the request's SHA-256, the tag sent with it, the actor and the times,
the outcome code, the book's invoice id and number, and the resolution. A
partial unique holds one open attempt (DISPATCHING or UNKNOWN) per intent; the
guard trigger lets an attempt only move forward and freezes its request.

`CrmAccountingFixtureInvoice` is the synthetic test company's book. Each
invoice is written in a transaction of its own by the fixture transport, as a
provider would write it, so the faults the hardening needs are real: a reply
dropped after the book stored the invoice, a crash after it, a text answer, a
server error, an answer naming no invoice.

## Files

| File | Role |
|---|---|
| `prisma/migrations/20261214070000_*`, `20261214070100_crm_invoice_issue` | Enum values (`ISSUING`, `ISSUE_STARTED`, attempt states), the two tables, the intent's issuer connection, the link's connection, attempt and book id, CHECKs, partial uniques, triggers, grants, RLS |
| `src/lib/crm/accounting/issue.ts` | The draft from the accepted revision, the answer classification, the read-back check, the effective state |
| `src/lib/crm/accounting/issue-policy.ts` | The brake on new attempts and the dispatch grace period |
| `src/lib/crm/accounting/{nula,fixture,resolve}.ts` | `createInvoice`, the closing read and the invoice list in Nula's documented shapes; fixture faults; the book handed to the fixture transport |
| `src/app-layer/usecases/crm/invoice-issue.ts` | Issuing, the candidates read, reconciling |
| `src/app-layer/usecases/crm/invoice-{intents,links,handoffs}.ts` | Attempts in the intent's detail, `can.issue` / `can.reconcile`, a CONNECTION issuer refused by the typed reference, the `ISSUING` handoff exclusion |
| `src/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/{issue,reconcile,attempts/[attemptId]/candidates}/route.ts` | The routes, each a literal `requirePermission('crm.finance_review', …)` with a strict body |

## Decisions

- **The attempt is committed before the request leaves.** A crash between the
  two leaves a DISPATCHING attempt, which reads UNKNOWN after the grace period
  and blocks every further attempt until finance reconciles it. The opposite
  order would leave an invoice in the book with no record that CRM asked for it.
- **The issuer is fixed by the first attempt, not by the first success.** Once
  a request may have reached a book, the manual handoff and a typed reference
  are as dangerous as a retry: either would make a second invoice for the same
  accepted revision. That is the P07.H regression ("A timeout creates a second
  invoice"), and the integration test drives exactly that path.
- **ACCEPTED needs a read-back.** A created id is not trusted until CRM reads
  the invoice back with the intent's currency and gross. A book that names an
  invoice CRM cannot read back leaves the attempt UNKNOWN, never ACCEPTED.
- **UNKNOWN is the default.** Only a plain refusal (REFUSED) and a request that
  provably never left (NOT_SENT) are anything else. A timeout, a dropped reply,
  a server error and an answer in text are all UNKNOWN; CRM.md warns that
  several of Nula's answers are strings.
- **NOT_IN_BOOK needs a complete search.** The search pages through the book
  from ten minutes before the attempt (the overlap with the update window that
  CRM.md asks for), up to a page limit; a search that stops early or cannot be
  read decides nothing. A found tag forbids NOT_ISSUED outright, whatever
  finance writes.
- **A match without the tag is finance's call, with a note.** An invoice with
  the right figures but no tag may be the attempt's (a provider that drops
  tags) or somebody else's. It is linked only when finance says why, and never
  when another intent already holds it.
- **No real book is reachable.** `NULA` keeps the unreachable transport from
  P07.2, and writes turn on only for the synthetic company, so nothing in this
  phase sends a request outside the process.
- **Balances, payment dimensions and the screens are P07.3b and P07.3c.**
