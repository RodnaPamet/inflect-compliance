# 2026-12-22 — Evidence requests: who is refused what, and the exchange in a browser (Infleqt Audit 4UH, last part)

**Commit:** see the second pull request for #6460, which also carries the editions, phone and Bulgarian part.

## Design

Phase 4U added a dozen things to an evidence request, each with a suite of its
own. This holds them together: for every act, who is refused, what they are told,
and that nothing moved. It found no defect in the usecases.

**Every act has a row.** `evidence-request-refusals.test.ts` imports the request
modules whole and names an act in each row. Its last test compares the rows with
what the modules export, so a new act with no row fails until somebody says who
may not do it. Rows are run in two client workspaces of one firm, by a manager, a
contributor, an auditor and a partner of both, and every request table of both
workspaces is compared before and after a refusal. Each row is also done by the
right person with the same input, so a refusal is never a mistake in the input.

**Every answer to a client has an exact list of keys.**
`client-request-payloads.test.ts` puts everything the firm can put on one request
and holds each answer of the Client namespace to its keys at every depth, and the
Excel file to its headings. What the firm keeps for itself is planted as a value,
found first in the firm's own read, then searched for in every client answer.

**The exchange runs in a browser** (`tests/e2e/client-exchange.spec.ts`): the
form, a template, the firm's field, a tag, a primary person, a note, a related
request, the bell, a release date, My Day, a described file, a restriction, find
and replace and the Excel file, with two auditors and two client users.

## Decisions

- **Each protection was taken out to see its test fail.** Where none failed, a
  second one still refuses: the database's row policies behind a `tenantId`
  filter (the same change fails with the policies off), and the scope's own query
  behind an assert that repeats it. Those are left as they are; the pair is the
  point.
- **A sibling workspace of the same firm is the other tenant.** It is the likely
  mistake: one firm, two clients, a partner in both.
- **The browser test is one test with steps.** Its people and requests build on
  each other, and one test is one workspace to open and to remove.
- **The firm's field value in that test is not one of the product's own words.**
  The seeded firm keeps it, and the phone test reads any word of the English
  catalogue on a Bulgarian page as a missing translation.
