# 2026-12-18 — Infleqt Audit 4Uc: the request form on its own page

Issue #6446, owner decisions 109 to 111 in `docs/infleqt-audit-roadmap.md`.

## Design

The evidence-request form was a dialog opened from three places. It is now
one page, `RequestFormPage`, at two addresses:

| Address | Use |
| --- | --- |
| `/audits/requests/new` | a new request; `?audit=` fixes the audit when the person started from one |
| `/audits/requests/:id/edit` | the same form, filled in from the request |

Both take `?back=`, the address the page returns to. `safeBackHref` holds it
to a page of the same workspace (`/t/<slug>/…`, no protocol-relative address,
no backslash, no control character) and falls back to the request list.

The callers are links now:

- the list's "Request" goes to `new`, returning to the list with its filters;
- an audit's panel goes to `new?audit=<id>`, returning to `/audits?selected=<id>`,
  which reopens that audit's sheet;
- Edit (in the request page's "More" menu) goes to `:id/edit`, returning to
  the request.

The form keeps every rule the dialog held: at most five people on each side,
nobody on both, the caller implied as a requester on a new request, Request
refused locally with nobody asked, the email question before sending, and the
server's refusal shown as it words it. `new` takes audit fieldwork as the
create route does; `edit` reads the request's own `actions.edit` and says when
it can no longer be edited.

## Files

| File | Role |
| --- | --- |
| `src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormPage.tsx` | The form, `safeBackHref`, `requestFormHref`, `nextRequestForm`, `openAuditChoices` |
| `src/app/t/[tenantSlug]/(app)/audits/requests/new/page.tsx` | New request, behind fieldwork |
| `src/app/t/[tenantSlug]/(app)/audits/requests/[requestId]/edit/page.tsx` | Editing |
| `RequestFormModal.tsx`, `NewRequestFromList.tsx` | Removed; the choose-an-audit dialog is the page's audit picker |

## Decisions

- **"Add another" is a tick box, not a third button.** A new request has two
  endings, draft and Request, and adding another applies to both; a box
  beside them says it once instead of doubling the buttons. It keeps the
  audit and the people and clears the title, description, due date and
  checklist item (`nextRequestForm`), and puts the cursor back in the title.
- **The audit is fixed, not prefilled, when the person came from one.** A
  request started from an audit's panel belongs to that audit; the list's
  button, which has no audit, offers the open ones, newest first.
- **The checklist comes from the audit's own read** (`GET /audits/:id`), so
  the page needs no prop from the sheet that used to pass it.
