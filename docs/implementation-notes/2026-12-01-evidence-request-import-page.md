# 2026-12-01 — Evidence request import page, E2E and help pages (#6039, 10b)

## Design

`/audits/requests/import` is the page over Step 9c's import API. The browser
reads the CSV (`import-csv.ts`, over the shared `parseCsvRecords`), shows what
it read, and posts structured rows; every judgement about a row — who an email
names, whether a control code exists, whether a title is a duplicate — stays
with `importEvidenceRequests`, which reports each refused row by code. The page
translates the code; it decides nothing.

The server page reads the fieldwork floor and refuses everyone else with a
page saying why, the same floor the route's `audits.fieldwork` key and the
usecase ask. The list shows **Import CSV** to the same people.

The two endings are the single request's: **Import as drafts**, or **Import
and request**, which asks the same "email the people asked?" question through
the same `EmailChoiceModal`.

## Files

| File | Role |
| --- | --- |
| `audits/requests/import/page.tsx` | Fieldwork gate; passes `?audit=` through |
| `audits/requests/import/ImportRequestsClient.tsx` | Audit choice, file, preview, the two endings, the result |
| `audits/requests/import/import-csv.ts` | The column names, the row cap, the reading, the template |
| `audits/requests/RequestsClient.tsx`, `page.tsx` | The Import CSV link, fieldwork only |
| `tests/e2e/tenant-members.ts` | `addTenantMember`, `created`, `tenantApi`, moved out of the phone journeys' support file |
| `tests/e2e/audit-evidence-requests.spec.ts` | Owner imports → client answers → return → resubmit → accept |
| `docs/user/guide/comply/audit-evidence-request(s).md` | The help pages |

## Decisions

- **No new primary button.** The two endings are both choices, neither the
  default, so both are secondary; the email question's primary is the shared
  dialog's. The app-wide primary ceiling (173) does not move.
- **The column names are fixed English keys**, as the export's are, so a file
  reads the same whatever the interface language; the format card shows them as
  code. Several people in one cell are separated by `;`, since `,` separates
  cells.
- **What the file says that the importer will not read is shown, not
  dropped**: a header cell it does not know (a misspelt `requestee_email` would
  otherwise silently ask nobody), rows with no title, and a file with no
  `title` column at all, which is refused before anything is sent.
- **The page's cap is the API's.** `IMPORT_MAX_ROWS` is 500 and a test holds it
  to the request schema's own maximum, so a file over it is said to be too
  large rather than sent and refused.
- **The E2E's owner creates the request by importing it.** Picking a person in
  the people picker is the least stable thing a browser test can do; the import
  names the client by email, which is also the half of 10b the spec exists to
  cover.
