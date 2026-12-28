# 2026-12-28: The day of a stock count (Infleqt Audit 7b-1)

**Issue:** #6256, the first of two pull requests (decision 198). The results at the
desk (projection, upper limit, decisions, conclusion) are 7b-2.

## Design

```
AuditDatasetStockRow ──▶ AuditInventoryReadRepository.drawByValue / drawAtRandom ──▶ one statement
                                                                    │
audit-inventory-counts ─── draw, record of the draw, set aside ─────┤
audit-inventory-counting ─ blind sheet, entries, lines, places ─────┼─▶ AuditInventoryCountRepository
audit-inventory-count-print ─ the sheet as a PDF ───────────────────┘   the only writer of four tables
```

`AuditInventoryCount` holds everything the draw needs to be repeated: the hash of the
list, the places, the size with its reason, each round's interval, the start or the
seed, and what was left out and why. Its lines copy what the list said, so removing
the client's rows changes nothing. Entries, lines and place records are only added; a
count is set aside once. Triggers hold that for every role, and let through the
re-wrap of a key rotation.

**A line** is counted from its entries by one pure rule (`standingOf`): the parts of
the last round that no correction replaced. The SQL that counts progress says the same
and the tests hold the two together.

**Blind.** Two reads, not one with fields hidden: `GET /[countId]` is for the desk and
has the book, `GET /[countId]/sheet` never selects it. A refusal says who and when,
never a number. The answer to something found in the store is the same whether the
list has it or not, and a name typed there stays as typed.

**Locks.** Counting holds the audit's row `FOR SHARE`, so people count side by side
and completing the audit waits milliseconds. A draw holds nothing but the workspace's
turn while it reads the list; then it takes the audit's row, asks everything again,
and writes.

## A draw over a million items

| Draw | Time |
| --- | --- |
| By value, from a misstatement (18,679 lines, refused as too many) | 5.8 to 7.8 s |
| By value, 500 lines typed | 7.6 to 8.3 s |
| At random, 60 lines | 5.5 to 6.7 s |
| The places of the list, with their values | 0.4 to 1.8 s |

As `app_user` with row security; PostgreSQL 16, 4 CPUs shared with other work (load 5
to 7), 256 MB of shared buffers, 4 MB of working memory. The larger numbers are with
the statistics as they are just after an import. A draw stops after 30 s with
`DRAW_TOO_LONG`.

## Decisions

- **One statement for a draw.** Grouping the list is most of the time, and every step
  after it uses the same groups. Its first form was planned as a nested loop over a
  million rows, because nothing tells the planner how many units there are; the names
  are now joined once and the places counted from a distinct list.
- **Certain lines of a typed number** are found among the 1,001 largest values. More
  than that would be refused anyway.
- **Every division is of whole numbers** (`div`), so an interval is never rounded up.
- **The second draw needs a reason, also after the first was set aside,** and also from
  the same file imported again: the hash is what is matched.
- **A number is sent with what the phone knew:** the round, and how many parts. More
  parts are a question to the person, not a silent sum. "Another place" sends the same
  request with the new number of parts; "the same goods again" opens a round.
- **An answer that was saved stays saved.** The key is looked for before the count is
  asked whether it is open, so a phone that sends again after the audit was completed
  is told that its number is in.
- **`1,234` is 1.234 here.** A scale shows it. `1,000`, which nobody types for one, is
  refused, and the page shows how a number was read when it could be thousands.
- **Something found may have no code.** Then it has a name, and the desk decides.
- **Counted in another unit than the list's, a line has no book quantity.** Boxes
  against pieces is not a difference.
- **Counting has a rate limit of its own,** 300 a minute for an address: several
  people share one in a store, and a phone sends everything that waited at once.
- **An entry has an audit row of its own** with ids and codes. The automatic row
  would have held the quantity.
