# 2026-12-18 — CRM fulfilment and delivery-note screens (Inflect Business P10.3b)

**Commit:** see the pull request for P10.3b.

## Design

```
crm (home) ─► a person with crm.fulfilment and no crm.view is sent to crm/fulfilment

crm/fulfilment ─► FulfilmentClient                 GET crm/fulfilment/orders?status=&cursor=
                    └─ FulfilmentOrderSheet         GET crm/fulfilment/orders/<id>   (order=<id> in the URL)
                         FulfilmentPanel             the order's deliveries and returns, no stock reads offered
                         DeliveryNotesList           the notes issued, each with its checksum and stored PDF
                         Issue delivery note ─► IssueDeliveryNoteModal
                                                  POST crm/fulfilment/movements/<id>/delivery-note-preview   (a DRAFT PDF)
                                                  POST crm/fulfilment/movements/<id>/delivery-notes          {…, commandId}

crm/orders (seller) ─► OrderSheet ─► DeliveryNotesList

admin/crm/delivery-notes ─► DeliveryNoteTemplatesClient     GET admin/crm/delivery-note-templates
                              └─ DeliveryNoteTemplateSheet   GET …/<id>, samples GET …/<id>/preview?locale=&version=
                                   New version ─► TemplateDefinitionModal ─► POST …/<id>/versions {expectedVersion, definition}
                                   Rename / Archive ─► PATCH …/<id> {expectedVersion, templateLabel | retired}
```

## Files

| File | Role |
| --- | --- |
| `src/lib/crm/delivery-note/screens.ts` | Paths, the note body and template definition built from a draft, command ids, the PDF fetch |
| `src/app/t/[tenantSlug]/(app)/crm/fulfilment/*` | Fulfilment's order list, order sheet and issue dialog |
| `src/app/t/[tenantSlug]/(app)/crm/orders/DeliveryNotesList.tsx` | The notes on an order, shared by the seller's and fulfilment's sheets |
| `src/app/t/[tenantSlug]/(app)/crm/orders/FulfilmentPanel.tsx` | Reads either order read through the shape both carry |
| `src/app/t/[tenantSlug]/(app)/admin/crm/delivery-notes/*` | The templates page, sheet, definition dialog, fields editor and archive dialog |
| `src/app/t/[tenantSlug]/(app)/crm/page.tsx`, `CrmOverview.tsx` | The fulfilment link, and the redirect for a fulfilment-only person |

## Decisions

- **The browser checks with the server's own rules.** The issue dialog
  runs `parseFieldValues` and the definition dialog
  `parseTemplateDefinition`, both from `src/lib/crm/delivery-note/fields.ts`,
  so a refusal is shown beside its field before anything is sent, and the
  server still checks everything again.
- **A preview is the note's own body.** The draft PDF is asked with the
  exact body the issue would send, so what the person looked at is what
  is printed, apart from the DRAFT mark and the number.
- **One command id per opening.** An issue that got no answer is sent
  again only by the person, under the same id, so the server replays the
  first note rather than numbering a second.
- **Fulfilment-only people start at their orders.** The CRM home's counts
  are over records such a person may not open, so the page sends them to
  `crm/fulfilment` rather than show numbers they cannot follow.
- **Archiving is final and asks first.** The template stays readable with
  its versions; it is offered for no new note.
