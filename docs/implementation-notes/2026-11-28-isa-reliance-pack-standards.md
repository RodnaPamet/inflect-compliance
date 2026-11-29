# 2026-11-28 — The reliance pack names which part supports each auditing standard (#6016)

## Design

Track 2 of `docs/isa-integration-design.md`. An external auditor deciding
whether to rely on the auditor agent's workpapers judges them under ISA 610,
ISA 500, ISA 530 and ISA 230. The reliance pack already held every fact those
evaluations turn on, but left the auditor to map them to the standards from the
snapshot's shape.

`src/lib/agentic/audit-reliance-standards.ts` is a pure, client-safe table,
four entries in a fixed order. Each entry carries:

- the standard's number and short title;
- what the auditor evaluates, in our own words;
- one to four bases. A basis is a statement plus the snapshot fields that carry
  it (`summary.…` / `control.…`, with `[]` for every element of a list);
- the pack limits that bear on the standard.

`planReliancePack` attaches the block to the summary item as `standards`. The
snapshot schema moves to version 3. `RelianceSnapshotBlock` renders the block
when present, so a pack frozen at version 2 reads exactly as before.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/audit-reliance-standards.ts` | The table and `relianceStandardsFor(packLimits)` |
| `src/lib/agentic/audit-reliance.ts` | Summary gains `standards`; schema version 3 |
| `src/components/audits/RelianceSnapshotBlock.tsx` | Renders the block on the pack and share pages |
| `messages/{en,bg}.json` | The block's heading and limits line |
| `docs/agentic-audit-reliance-memo.md` | Describes the block to the auditor |
| `docs/isa-integration-design.md` | Track 2 marked shipped |

## Decisions

- **Pointers, not copies.** A basis names fields rather than repeating their
  values, so the block never disagrees with the facts beside it. A unit test
  walks every pointer against a pack the real planner produced, so a renamed
  field fails CI instead of leaving the auditor a pointer to nothing.
- **Limits copied, never invented.** An entry lists only limits the pack
  carries. ISA 530 and ISA 230 have none that bear today, and their list is
  empty rather than padded. Emptiness is not a clean bill: the pack's own
  limits still stand beside the block.
- **English in the snapshot, rendered verbatim.** The catalogue statement and
  the metric definitions are rendered the same way: a frozen pack is a record
  of what was said when it froze. Only the heading and the limits line are
  translated, and the limits reuse the existing localized limit labels.
- **No memo version bump.** The block changes no procedure, control, limit or
  request, which is the memo's own test for an editorial change.
- **Copyright and wording.** The ISAs are copyright IFAC, so the block cites
  numbers and short titles only and paraphrases. The design's "never conforms
  to" rule is held by a test that refuses conformance wording in any of the
  block's prose.
