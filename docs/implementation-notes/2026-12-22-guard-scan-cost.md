# 2026-12-22 — The AI guard's scan cost, and hidden characters

**Commit:** `fix(security): keep the AI guard's scan linear and read hidden characters`

## Design

The AI guard reads text of any length, in the process that serves requests: a
tool result, a question, a fact about to be remembered, a model's answer. Two
things now hold for every rule it runs.

**The cost of a scan grows with the text.** A pattern whose unbounded part can
start in many places and fail far along (`!\[[^\]]*\]\(`) reads the same stretch
once per starting place, so its cost grows with the square of the text. Two
forms avoid that, and every rule now has one of them:

- a stated bound, where the shape has a natural one;
- otherwise the pattern matches the character that ENDS the unbounded part and
  looks back for the opening. The look-back stops at the nearest boundary, so no
  stretch is read twice. `![alt](http…` is found from the `]`, a token of three
  segments from its first dot, and a host in a skill's text from its suffix.

The rewritten patterns match exactly the texts the plain spellings match; the
test compares the two over generated texts. Three steps around the rules had the
same shape and changed with them: the JSON escape decoder takes a run of
backslashes once, the compatibility fold (NFKC) bounds a run of combining marks
as Unicode's stream-safe format does, and the plain-text parser takes a
heading's closing `#`s off from the end.

**A scan reads what a model reads.** The strip for text we keep is narrow on
purpose, because an emoji is made of characters that draw nothing by themselves.
A scan has no such duty, so `hiddenTextReadings` (`src/lib/text/invisible-chars.ts`)
takes out everything Unicode says is drawn as nothing, and spells tag characters
out in ASCII beside a marker. `inj.hidden_text.tag_characters` (high) fires on
the marker, and every other rule reads the words. There are at most two
readings: the text as a reader sees it, and the text with the tag characters
spelt out and a gap where a hidden character stood between two words. They are
scanned a sentence apart, so no rule matches across them.

## Files

| File | Role |
| --- | --- |
| `src/lib/text/invisible-chars.ts` | The scan-only readings and the marker, beside the unchanged strip for kept text |
| `src/app-layer/ai/guard/normalize.ts`, `egress-scanner.ts` | Both folds read hidden characters through it; the escape decoder and the NFKC step |
| `src/app-layer/ai/guard/patterns.ts` | The hidden-text rule, the rewritten patterns, and how to write one |
| `src/lib/agentic/flue/skills/text-scan.ts` | The skill scan's host rule |
| `src/lib/agentic/memory/remember-rules.ts` | A remembered fact is tested in each reading |
| `src/lib/ai/parsing/stub-provider.ts` | The Markdown heading |
| `tests/helpers/scan-cost.ts` | Finds every pattern a scan runs, and writes inputs from the pattern's own parts |

## Decisions

- **No windows and no size limit.** Overlapping windows leave a quadratic
  pattern quadratic in the window, add edges a phrase can cross, and break the
  one rule that needs two parts of a text at once. A limit that refuses would
  turn away long documents that are read today. With linear patterns neither is
  needed: a million characters take under half a second.
- **The test takes its rules from the tables.** It watches which patterns each
  rule executes and builds its inputs from their literals and character classes,
  so a rule added later is measured without anybody listing it. The budget is
  5 seconds at 200,000 characters, where a linear pattern takes milliseconds and
  a quadratic one far longer, so a slow runner does not decide the result. The
  pattern is interrupted at the budget rather than left to finish.
- **The strip for kept text did not change.** Widening it would have removed
  emoji variation selectors from stored text. `invisible-chars-extraction.test.ts`
  pins both sets.
- **Three flags are exempt, by name.** England, Scotland and Wales are the only
  flags Unicode recommends spelling in tag characters. A looser rule ("any tags
  after a black flag") would be a place to write in.
- **One tag character outside a flag is enough for the rule.** Nothing else in
  ordinary text uses them.
