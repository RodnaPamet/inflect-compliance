# 2026-12-28 — Docling reads a PDF five pages at a time

## Design

One evidence PDF in production (100 KB to 1 MB) was never indexed: its last run
read `PARSE_FAILED (UNREACHABLE)` on 20 and again on 28 December, in windows in
which the other PDFs parsed. `UNREACHABLE` in the middle of a parse is a
connection the parser dropped.

The file itself was not read. The failure was reproduced away from production,
on the production image with the production limits (3,072 MiB, one CPU), with
PDFs made for it:

| One request for | Time | Peak memory | Result |
| --- | --- | --- | --- |
| 10 printed pages | 90 s | 2,148 MiB | converted |
| 30 printed pages | 227 s | 2,447 MiB | converted |
| 60 printed pages | 455 s | 2,912 MiB | converted |
| 120 printed pages | 9 s | 3,064 MiB | OOM-killed, connection dropped |
| 10 scanned pages of 13 | 250 s | 2,849 MiB | converted |
| 5 pages, printed, six requests in a row | 44 to 52 s each | 2,101 MiB | converted |
| 5 pages, scanned, three requests in a row | 96 to 154 s each | 2,635 MiB | converted |

Memory and time both grow with the pages of one conversion, so a PDF past about
60 pages kills the container by itself, on each of a night's three attempts. The
gate of 2026-12-12 bounded how many documents convert at once; nothing bounded
one document.

`createDoclingParser` now asks for a PDF in ranges of five pages
(`page_range`), joins the ranges' texts, tables and pages, and maps the joined
document once. So a section or a table that runs over the end of a range is
still one section and one table (the table stitcher already joins pieces on
consecutive pages). Every other format is asked for whole, as before.

## Decisions

- **Whole or refused.** A range that fails, converts in part, or does not
  account for its own pages in order refuses the document. The pages already
  read are dropped, never indexed as if they were all of it.
- **The end is the first range with fewer pages than asked for.** A PDF whose
  length is a multiple of five has no such range: the service answers the next
  one with a failure whose sentence names the document's length. That sentence
  is matched word for word, with the number of pages already read in it, and any
  other failure is a failure. The image is pinned by digest, and the Parse
  fidelity workflow parses a ten-page PDF nightly
  (`scripts/parse-fidelity/page-ranges.ts`), so a release that changes the words
  shows there. Counting the pages first with a PDF library of our own was the
  alternative; it would parse the same untrusted bytes a second time, in the
  worker.
- **Five pages, not ten.** Ten scanned pages came within 225 MiB of the limit.
- **The gate is taken per range**, so a long document does not hold back the
  others, and no wait can outlast `DOCLING_QUEUE_WAIT_MS` because of one.
- **At most 400 pages**, about what a night can read. A longer PDF is
  `RESPONSE_OVER_LIMITS`, which is not retried.
- **Not part of the parser revision.** What the committed records measured does
  not change. No document of the fidelity set is longer than one range, and the
  retrieval set's one parsed PDF, 14 pages, gives the same sections, tables and
  29 chunks read whole and read in ranges. A longer document the index already
  holds is not read again; a new one can have a paragraph that runs over the end
  of a range cut in two there, with no text lost.
- **Nothing in `deploy/` changes**, so no `VM apply` is needed. A file that
  failed is not offered again by itself: after the deploy the owner runs
  `knowledge-backfill`, and the next window reads it.
