# 2026-12-21 — Evidence-request list as an Excel file (Infleqt Audit 4Un)

**Issue:** #6457, part of #6220. Owner decisions 156-159 in `docs/infleqt-audit-roadmap.md`.

## Design

Both request lists (the auditors' and a client user's) read every request the
caller may see and narrow it in the browser: filters, search, My/Team and
"Show accepted". Decision 157 says the file holds exactly what the list shows,
so the narrowing moved out of the two client components into one pure,
client-safe module, `src/lib/audit-evidence-requests/list-filter.ts`. The
screens and the export both call it.

```
list (browser)                         export (server)
  state, search, view, accepted ──► listExportQuery ──► GET …/export/xlsx?…
  filterRequests(rows, …)                parseListExportQuery
                                         listEvidenceRequests(ctx, {})   (the list's own read)
                                         filterRequests(rows, …)          (the same function)
                                         inListOrder → writeXlsx
```

The client export goes through `readClientRequestsForExport`, which reads under
`clientEvidenceRequestWhere` as the client list does, narrows with
`filterClientRequests`, and only then reads the documents of the requests it
kept, in one statement each.

The workbook has two sheets: Requests (one row per request with its details)
and Documents (linked evidence, client uploads and links with their
descriptions, template files). Headings and status words are in the exporter's
language (`export-wording.ts`); a person's own text is written as written. Every
text cell is an inline string, so nothing in it runs as a formula.

## Files

| File | Role |
| --- | --- |
| `src/lib/audit-evidence-requests/list-filter.ts` | The two lists' narrowing, grouping and the export query's (de)serialisation |
| `src/lib/audit-evidence-requests/export-wording.ts` | Sheet, heading and status words, en and bg |
| `src/app-layer/usecases/evidence-request-export.ts` | The firm's and the client's workbook, the audit row |
| `src/app-layer/usecases/client-evidence-requests.ts` | `readClientRequestsForExport`, under the Client scope |
| `src/app/api/t/[tenantSlug]/audits/evidence-requests/export/xlsx/route.ts` | Firm export, `audits.view` |
| `src/app/api/t/[tenantSlug]/client/requests/export/route.ts` | Client export, `getClientCtx` |
| `src/components/evidence-requests/ExportExcelButton.tsx` | The button on both lists; fetches, words a refusal, saves the file |

## Decisions

- **The CSV stays.** It is Inflect Compliance's too and its columns are the
  import's; the Excel file sits beside it (decision 156).
- **One narrowing, not two.** A server-side copy of the list's filters would
  drift from the screen the first time somebody adds a filter. The functions
  moved, and the components re-export them so their tests did not move.
- **The query names the state, not the rows.** The button sends filter values,
  the search text and the two switches; the server reads and narrows itself.
  Sending row ids would let a caller name requests the list never showed.
  `parseListExportQuery` refuses any parameter the list never sends.
- **Refuse, never cut.** The list's read stops at 500 requests. Past it the
  export refuses (`EXPORT_TOO_LARGE`) even though the screen shows its first
  500: a file is passed on and read later, and a silently partial one would be
  read as complete. An export with nothing left after the filters is refused
  too (`NOTHING_TO_EXPORT`); the button is off in that case anyway.
- **Notes as a count.** Their text is encrypted at rest and stays on the request
  (decision 159). The column appears only for someone who may read notes.
- **Audit-edition columns only in the audit edition.** Tags, client documents,
  templates, release dates and restrictions exist only there; an Inflect
  Compliance workspace's file has none of those columns.
- **The audit row carries counts only**: no title, name or search text, which
  could be anything a person typed.
