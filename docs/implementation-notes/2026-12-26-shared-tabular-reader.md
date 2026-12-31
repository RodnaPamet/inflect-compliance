# 2026-12-26 — One reader for CSV and .xlsx files (Infleqt Audit, Phase 6)

**Commit:** see the pull request

## Design

`src/lib/tabular/` turns a stored file into rows, a piece at a time, whatever
kind of table it is. It has no database, no screen and no owner decision in it
beyond the default limits; the dataset import (6b, 6c) is its first caller.

```
openTabular(() => storage.readStream(key))
  └─ kindOf(first 4 KB)            what the file IS, from its bytes
       ├─ csv    inspectCsv (whole file once: encoding, delimiter, size)
       │         → csvRows (the stream again)
       ├─ xlsx   spool to an unlinked temporary file (≤ 200 MB)
       │         → ZipFile (directory checked first) → XlsxWorkbook
       └─ else   refused by name
  rows({ sheet, headerLine }) → AsyncIterable<TabularRow> + live stats
```

Two levels of "no". A `TabularRefusal` is about the file and is thrown. A
`TabularIssue` is about one row, which is still handed over with its line, so an
import that one bad row stops can still list every bad row.

`values.ts` reads an amount or a day out of a cell: exactly, or refused by a
named reason.

## Files

| File | Role |
| --- | --- |
| `types.ts` | The row, the issues, the refusal codes, the limits, `RowGate` (header, width, row limit) |
| `csv-text.ts` | Encoding, delimiter and records; pure. The PM importer reads through it |
| `csv.ts` | The same over a stream |
| `zip.ts` | A package's directory and entries, from an open file |
| `xml.ts` | A bounded XML reader with no document type and no declared entity |
| `xlsx.ts` | Workbook, styles, shared text, rows |
| `values.ts` | `parseDecimal`, `parseDay` and their cell forms; pure |
| `open.ts` | Detection, the temporary copy, `openTabular` |

## Decisions

- **An .xlsx is copied to disk first.** Its directory is at its end and storage
  answers a stream with no byte range. The alternative, the package in memory,
  costs its size in a worker with about 300 MB to spare. The copy is unlinked as
  soon as it is open, so a killed worker leaves nothing.
- **Our own ZIP and XML readers.** JSZip holds the package and its parts in the
  heap. `sax` and `saxes` parse a document type and collect a token of any
  length. What is needed here is small, and the bounds are the point. No
  dependency was added.
- **Shared text is packed in buffers outside the heap**, up to 96 MB, then
  refused by name. As strings it would cost several times its length. A heap
  limit does not see those buffers: a worker that reads several workbooks at
  once pays for each ("Measured").
- **A cell says its type.** `1.234` from a number cell is a number written with
  a point; from a text cell it is ambiguous. `decimalCell` keeps a caller from
  forgetting which.
- **A fraction is held to 15 significant digits.** Excel stores a typed 1.1 as
  `1.1000000000000001`; fifteen is what it keeps of what somebody typed. A whole
  number keeps every digit, also written `1.23E+15`. With exactly 16 digits
  either is possible, and the last one goes only when three or more zeros go with
  it: in 356,000 results of ordinary arithmetic that is all but 246, and of
  900,000 amounts with real sixteenth digits it is one in a thousand.
- **A formula with no stored value is an issue, not an empty cell**, and so is
  every formula of a workbook marked `fullCalcOnLoad`. XlsxWriter, which pandas
  uses where it is installed, stores 0 for each and sets that mark. A program
  that does calculate and sets it anyway is reported too: opening the file in
  Excel and saving it settles both, and a stock value of zero settles nothing.
- **A UTF-8 file with a damaged character is refused, with its line.** Guessed
  as a code page, one bad byte garbled every Cyrillic name in the file. It is
  told from a code page by what is still valid: more than two good characters
  for each bad one. The PM importer's guess is untouched.
- **On a tie the comma loses.** A semicolon file with a decimal comma in every
  row splits evenly both ways. The shape says so (`delimiterCertain: false`).
- **The PM importer keeps its own delimiter guess**, to keep its behaviour
  exactly. That guess has a defect the shared one does not: see below.

## Measured

Node 22, one core, on the build machine; the peak is the whole process.

| File | Rows | Time | Peak memory |
| --- | --- | --- | --- |
| CSV, about 400 MB, read twice | 3,000,000 × 9 | 6 s | 100 MB |
| .xlsx by LibreOffice, 151 MB of XML | 200,000 × 15 | 5 s | 102 MB |
| .xlsx by openpyxl, 202 MB of XML | 200,000 × 15 | 7.5 s | 102 MB |
| .xlsx with 600,000 different texts, 90% of the shared-text limit | 200,000 × 12 | 16 s, writing it included | 157 MB |

The last is the worst case for one file: about 160 MB, 96 of them outside the
heap that `--max-old-space-size` bounds. Five at once would add some 480 MB to a
768 MB container, so an import should run one at a time.

Those figures are Node 22's. Node 24, which production runs, starts with a
larger young generation and fills it whatever the program does: the same CSV
file then peaks at about 205 MB, at one million rows and at three. With
`--max-semi-space-size=8` it is 96 MB. A worker pays for that area once, not once
per file, but a memory budget has to be measured on Node 24.

The longest the event loop was held was 43 ms, most of it the generator's.

## Known limits

- No workbook saved by Excel itself was available to test with; LibreOffice's
  and openpyxl's were.
- A workbook made by XlsxWriter and saved again by LibreOffice keeps the zeros and
  loses the mark, so nothing in the file tells. An import should ask about an
  amount column that is zero in every row. The same holds for the other cells of
  an array formula XlsxWriter spread over several, which carry a 0 and no formula.
- UTF-16 with no byte-order mark is refused unless the caller names it.
- A row is not addressable: to go on from row N, a caller reads from the start
  and drops N rows (about 2 µs each).
- In the PM importer, a file separated by semicolons whose 8,192nd character is
  inside a quoted cell is read as comma-separated, because every candidate
  delimiter fails on the cut sample. It was so before this change.
