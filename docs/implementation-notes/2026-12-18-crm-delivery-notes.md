# 2026-12-18 — CRM delivery notes and the fulfilment role (Inflect Business P10.3a)

## Design

A warehouse works confirmed orders through one key, `crm.fulfilment`:

```
sales manager (crm.team_manage)          fulfilment worker (crm.fulfilment)
  template ──► version 1, 2, … (frozen)     confirmed order (no price)
        │            │                           │
        │            └──── latest version ──────►│ delivery read from the stock provider
        ▼                                        ▼ (an APPLIED DELIVERY movement)
  DRAFT preview (nothing stored)           note DN-0001 ── PDF, SHA-256, file record,
                                                          account timeline fact
```

- A template is a label and numbered versions. Each version is a closed
  definition: at most ten controlled fields (TEXT, NUMBER, DATE, CHOICE),
  both languages' labels, a closing line per language, and whether lines
  show warehouse and lot. A change is a new version; retiring is final.
- A note is issued for one delivery the stock provider reported, from the
  template's latest version, in English or Bulgarian. It is rendered and
  stored outside the transaction, then committed under the workspace's note
  lock, which re-checks the command, the movement's note, the template's
  latest version and the next number. A number taken meanwhile renders again.
- Every read of a stored note checks the bytes against the note and its
  file record before serving them.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm-orders.prisma` | The three models; `ORDER_DELIVERY_NOTE_ISSUED` timeline kind in `enums.prisma` |
| `prisma/migrations/20261219140000_crm_delivery_note_kinds` | The enum value, alone (a new enum value cannot be used in its own transaction) |
| `prisma/migrations/20261219140100_crm_delivery_notes` | Tables, triggers, row policies, no DELETE for `app_user` |
| `src/lib/crm/delivery-note/fields.ts` | The definition and field values: parse, check, canonical form (pure, client-safe) |
| `src/lib/crm/delivery-note/content.ts` | A note's canonical content and its hash |
| `src/lib/crm/delivery-note/render.ts` | The PDF (pdfkit, embedded Cyrillic font, deterministic for one content) |
| `src/lib/crm/delivery-note/sample.ts` | The made-up delivery a template preview prints |
| `src/app-layer/usecases/crm/delivery-note-templates.ts` | Templates and versions, the preview, the choices fulfilment reads |
| `src/app-layer/usecases/crm/delivery-notes.ts` | Fulfilment's order reads, note preview, issue, document read |
| `src/app-layer/usecases/crm/delivery-note-views.ts` | The note's list shape, shared with the seller's order read |
| `src/app-layer/usecases/crm/policy.ts` | `assertCrmFulfilment`, `crmFulfilmentDbContext` |

## Decisions

- **The warehouse is a key, not a role.** `crm.fulfilment` sits in the `crm`
  domain, true for OWNER and ADMIN by default; a custom role on any base can
  carry it. It reads no price: the fulfilment selects name no amount, no
  quote or deal id, and the integration test refuses a read that mentions one.
- **The binding, not the authority, is widened.** CRM's tables bind rows to
  the modules whose `view` key the person holds, which is also what decides
  who sees CRM's tasks. Widening that rule to `crm.fulfilment` would show a
  warehouse role every CRM task in the legacy task list. Instead, a
  fulfilment transaction is opened with a context whose `crm.view` is set
  for the binding alone (`crmFulfilmentDbContext`), and a unit test holds
  that this context is only ever the first argument of `runInTenantContext`.
- **Fulfilment reads an order after its account goes private.** The goods
  are owed either way, as finance keeps reading an invoice intent. A seller
  reads a note only where they see its order.
- **One note per delivery, never per return.** A return is the provider's
  fact about goods coming back; printing a note for it would read as goods
  handed over. The trigger holds this for every writer.
- **The delivery date is the movement's own.** It is kept apart from the
  order, confirmation and payment dates, as the НАП check asks. It prints
  its UTC day, so a delivery between midnight and 02:00 Sofia time (03:00 in
  summer) prints the day before (recorded for P10.H).
- **Retention is not finished.** A delivery note is a business record that
  U21 keeps for ten years, but the tenant purge still removes it with the
  workspace. That is the same residual every CRM document carries until the
  retained set covers module records.
