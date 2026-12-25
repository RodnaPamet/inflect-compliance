# 2026-12-24: the invoice evidence chain keeps its list under a backlog

Hardening package F3, from the review of the evidence chain sheet on the CRM
finance page (`2026-12-18-crm-invoice-evidence-chain.md`,
`2026-12-18-crm-evidence-reconcile.md`). Those two notes describe the sheet as
built; this one says what changed.

## What was wrong

1. **More than 200 entries under way hid every gap.** Comparing entries with their
   accepted quotes is capped at 200, and one cut read emptied the whole list. Two full
   handoffs fill that cap, so the sheet went blank exactly when finance had a backlog.
   The reason given on screen, that an unread record could close a gap, does not hold
   for this read: its rows only add gaps of their own kind.
2. **An entry whose invoice was refused, or never sent, was no gap.** Its issuer is
   fixed to the connection, so no handoff and no typed reference can reach it. If
   nobody tried again it stayed that way for good, under "No gaps in the record".
3. **A refresh that failed was silent.** The last answer stayed on screen, "Read now"
   included, with no error and no time.
4. **Reopening the sheet after settling an entry still listed it**, for up to five
   seconds with no new request at all.

## Design

```
reads cut                         verdict      listed
none                              COMPLETE     every gap
reconcile only                    PARTIAL      every other gap, and the mismatches found among
                                               the oldest 200 entries; reconcileCut.cap says so
any other (reconcile or not)      INCOMPLETE   nothing, the cut reads named
```

`ISSUING_NO_INVOICE` is an ISSUING entry with no attempt open whose latest attempt made
no invoice (REFUSED, NOT_SENT or RESOLVED_NOT_ISSUED) at least 14 days ago (owner
decision, 2026-12-24). It takes one more bounded read: the ISSUING entries with no
attempt in DISPATCHING or UNKNOWN, each with its attempts, the last one kept. The call
is thirteen reads and still sends the same statements at two population sizes.

The sheet prints when its answer was read above every verdict, and in place of an age
on an entry that no longer matches its quote. A refresh that failed says so above the
earlier reading. Any change to an entry, and any handoff, empties the chain's cached
answer, so the sheet opens on a new reading.

## Files

| File | Role |
|---|---|
| `src/lib/crm/invoice-evidence-chain.ts` | `ISSUING_NO_INVOICE`, `PARTIAL`, the corrected reasoning on cuts |
| `src/app-layer/usecases/crm/invoice-evidence-chain.ts` | The issuing read; a warning when a read is cut |
| `EvidenceChainSheet.tsx`, `FinanceQueueClient.tsx` (`crm/finance`) | The time, the failed refresh, the uncompared entries; the cache dropped on a change |
| `messages/en.json`, `messages/bg.json` | The new and corrected sentences |
| `docs/reasoning/ROADMAP.md`, `docs/reasoning/Review.csv` | F5 and F6 brought up to date; the hardening ledger |

## Decisions

- **A status of its own, not COMPLETE with a flag.** The two reviews of this defect
  asked for different things: list the other gaps as a complete answer, or list them
  and never call the answer complete. `PARTIAL` does both, and a reader that forgets
  the flag cannot mistake it for a full check.
- **The mismatches found are listed.** Each one is a fact about its entry whatever was
  left unread. What the cut takes away is the right to say there are no others, and the
  notice says that.
- **The other caps still list nothing.** They are 2,000 or more, on outstanding work.
  Three of them (events, balance readings, facts) can hide the row that closes a gap.
  The rest could be treated as `reconcile` now is; nothing suggests a workspace is near
  them, and the warning in the log will say if one is.
- **The 14 days run from when the last attempt was settled**, `resolvedAt` before
  `answeredAt`. The review proposed `answeredAt` alone. An unknown attempt that finance
  reconciled yesterday as not issued may have been answered weeks ago, and would have
  become a gap the moment they dealt with it.
- **The time is marked UTC.** The product prints times in UTC. A reading is compared
  with the clock on the wall, so here an unmarked one would read as two or three hours
  old in Bulgaria.
- **Reach today is the synthetic company only.** No real provider's writes can be turned
  on, so `ISSUING_NO_INVOICE` has no real invoice to find yet. It is in place first.

## Risk and rollback

No schema, permission or audit change, and nothing here writes. The response gains a
status, a code and a threshold, and its one reader ships with it. A page left open
across the deploy does not know `PARTIAL`: it draws the gaps without the notice, and
with none it would say "No gaps in the record" until it is reloaded. That needs more
than 200 entries under way. To undo it, revert the commit.
