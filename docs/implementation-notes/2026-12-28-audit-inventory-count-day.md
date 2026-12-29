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
the client's rows changes nothing. Entries, lines and place records are never changed; a
count is set aside once. Triggers hold that for every role, and let through the
re-wrap of a key rotation. Deleting is refused to the app's own role by its grants. The
owning role can delete: removing an audit or a workspace needs it.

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

## The pages

```
counts/              the counts of an audit
counts/new           list or none, places, misstatement or number, day; the estimate is
                     worked out in the browser by the functions the server draws with
counts/[id]          the desk: lines beside the book, places and memo, how it was drawn
counts/[id]/enter    the store: a card per line, blind; also typing from paper
```

**A number on the phone.** Save puts it in the browser's storage and only then sends it.
It is sent when a page of the count opens, when the signal returns, when the page is
looked at again, and every 30 s while there are any; one at a time and in the order
typed. A request waits 20 s for its answer. Another line goes on when one is refused.

| Kept | Not kept |
| --- | --- |
| The line's id, what is typed with or without Save, the split figures, the day and time, codes, round, parts known, the key | Names, codes of items, places, units, notes, where exactly, the book, others' counts |

A number whose note was lost with the page says so (`hadWords`) and waits for the person
to write it again or send it without. If it had been saved already, the server answers
that the key was used, and the first words stand.

**One bar at the bottom says the most pressing thing,** and sticks there. A notice above
the cards made them jump under the thumb each time a number went out.

**What has no Save yet** is kept under a key of its own (`typing-numbers.ts`) and never
sent. "Change it" writes that first and drops the waiting number after.

**A saved number passes on what it knew plus itself,** not the total of the server's
answer: that total can hold a colleague's part which nobody was asked about.

## Files

| File | Role |
| --- | --- |
| `src/lib/hooks/unsent-work.ts` | What a device keeps for a person until it is sent; knows nothing of counts |
| `src/lib/hooks/use-sign-out.ts`, `components/auth/SignOutForm.tsx` | The only ways to sign out; both ask while something waits |
| `src/lib/audit-inventory/waiting-numbers.ts` | The fields that are kept, the order and the answers of sending |
| `src/lib/audit-inventory/entry-draft.ts` | What stops a number before it is sent, with the server's rules |
| `src/lib/audit-inventory/typing-numbers.ts` | What is typed and has no Save yet |
| `counts/[countId]/draw-recipe.ts` | The steps that repeat a draw, in either language |
| `counts/_components/use-waiting.ts` | Sends what waits, on every page of the count |

## A draw over a million items

| Draw | Time |
| --- | --- |
| By value, from a misstatement (18,679 lines, refused as too many) | 5.8 to 7.8 s |
| By value, 500 lines typed | 7.6 to 8.3 s |
| At random, 60 lines | 5.5 to 6.7 s |
| What can be drawn, whole and for each place (12 places) | about 3.8 s |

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
  the same file
  imported again, or read again as another day or currency: a list is one while the hash
  of its content or its file and sheet are the same, through any chain of the two.
- **"May not be enough", where the design (4.3) had "are not enough".** Before the draw
  the rounds that take the largest items are not known, and each can only lower the
  interval. So a number that looks too small can turn out to be enough. After the draw the
  page compares the interval that was used, and then says it as a fact.
- **The estimate is of what can be drawn,** not of the list's total: goods below zero
  lower the total and are never drawn, so it asked for too few lines.
- **What a sample by value says is one-sided.** With no error found, the interval times
  the factor bounds how much too high the books are. The page says that, and that goods
  written too low are found by counting what stands in the store.
- **The formula compares whole numbers.** Divided as it stands, a spreadsheet's binary
  fractions drew another line where a running total falls on a hit, in more than 10 of 300
  made-up lists; `draw-recipe.test.ts` holds it to exact arithmetic.
- **A correction keeps the day of the number it corrects,** unless it was counted again.
  Correcting a typing mistake the next morning moved the count to the next day.
- **An own number that was saved without an answer** is told from a colleague's part by
  who saved the parts this phone did not know of. It is corrected, not added.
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
- **A line somebody counts while another types is asked about.** The page reads the sheet
  again every two minutes, and the second person's number would have gone as one more
  part. It goes with what they knew when they began.
- **The day chosen while counting is in the address.** A phone throws a page away, and
  the next numbers must not get another day. It is not in the browser's storage.
- **A number names who typed it** (`typedByUserId`). On a shared phone a page can stay
  open after somebody else signs in; their session does not send the first person's
  numbers.
- **Something found in the store needs a signal.** It has a name and a code in it, and
  those are not kept on a phone.
- **The steps to repeat a draw** are written for a spreadsheet with the draw's own
  numbers. A random draw needs a SHA-256, which a spreadsheet has no function for, and
  the page says so.
- **Results are said to come later on every tab,** so nobody looks for them.
- **An entry has an audit row of its own** with ids and codes. The automatic row
  would have held the quantity.
