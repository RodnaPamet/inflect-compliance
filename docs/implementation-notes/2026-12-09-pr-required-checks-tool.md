# 2026-12-09 — "is it green" becomes a tool instead of a remembered rule

**Commit:** `(this PR)` ci: a tool that answers whether a PR's REQUIRED checks are present and green

## Design

CLAUDE.md has said for months that green means *"every required check PRESENT
and successful"* and to *"verify by check NAME rather than a count — a check
that never ran is indistinguishable from one that passed"*. The rule was right
and written down, and it kept being got wrong anyway, always the same way:

```
pending == 0  &&  failures == 0     ->  "green"
```

Both halves are trivially true of an EMPTY set.

`scripts/pr-required-checks.mjs` answers the question positively, by name, and
`npm run pr:checks <N>` is how it is called. It reads the required set from the
repository's own rulesets rather than carrying a list, and returns five states
by exit code: `0` green, `1` red, `2` pending, `3` INCOMPLETE (a required
context does not exist yet), `4` unknown (the probe failed).

## Files

| File | Role |
|---|---|
| `scripts/pr-required-checks.mjs` | the verdict, positive and by name |
| `tests/guards/required-checks-verdict.test.ts` | runs it against the states that produced the false greens |
| `CLAUDE.md` | the existing "verify by NAME" passage now names the tool |
| `package.json` | `npm run pr:checks` |

## Decisions

- **Five exit codes, not two.** `INCOMPLETE` exists because it is the state
  every false green was actually in, and it is invisible to a remainder count:
  "nothing outstanding" cannot distinguish "finished" from "not started".
  `UNKNOWN` exists because a failed probe must not borrow a verdict's code —
  `|| echo 0` is the shape that branch refuses.

- **The required set is read from the rulesets, never written down.** A literal
  list drifts from branch protection silently and in the one direction that
  matters: a context added there and not here would be missing from every
  verdict the tool ever gives. Reading it also means `Test` arrives as the
  ROLLUP name, so matching is exact and the seven `Test (shard N/7)` rows are
  never mistaken for the thing that gates. A guard asserts no required context
  appears as a literal in the script.

- **A SKIPPED required context is not green.** A skip has two causes — a path
  filter, or a cascade from a failed upstream — and the tool cannot tell them
  apart, so it reports INCOMPLETE rather than guessing. Conservative in the
  only direction that is safe: it refuses to call something green.

- **A failure outranks an absence.** A red context is news whatever else is
  missing; ordering the absence check first would bury it behind "not yet".

- **The guard RUNS the script rather than importing it**, because the exit code
  is the contract every caller reads. And its cases are the real states, not
  invented ones: the #6202 rollup at 16:14:02Z (six contexts, all seven
  required absent), the empty rollup, and the seven shards passing with no
  `Test` rollup. A repair to a detector is worth what its demonstration on the
  input that defeated it is worth.

- **Mutation-proved by reintroducing the bug.** Pasting
  `pending == 0 && failures == 0` back in fails 6 of the 13 cases. The six
  narrower routes to the same place — folding ABSENT into green, counting
  SKIPPED as passing, letting an absence outrank a failure, a failed probe
  returning green, an unreadable required set returning green, prefix-matching
  the `Test` rollup — each fail too.

## The guard's FILE NAME tripped a guard, which is the convention working

`tests/guards/pr-required-checks.test.ts` was the obvious name — it guards
`scripts/pr-required-checks.mjs`. `no-epic-named-ratchets` refused it: `/^pr-/`
is how that guard catches a ratchet named after a single pull request
(`pr-b-…`, `pr-1-…`) and it cannot tell a concept from a PR number. Renamed to
`required-checks-verdict.test.ts`, which is what the convention asks for anyway
— name a guard for the INVARIANT it protects. Not allowlisted: that list's own
docstring says to shrink it, and an exemption would have been the wrong trade
for a free rename.

## A stale count in CLAUDE.md is why Class A was never run

Building the guard, I ran the two assertion-reach ratchets CLAUDE.md documents
and believed that was the family. There are **three**: Class A lives in
`tests/guardrails/raw-source-assertion-ratchet.test.ts`, stands on the same
`tests/helpers/assertion-reach.ts`, and was absent from the section that says
"Two downward ratchets".

So the stale number did exactly the harm a stale number does, in the file whose
whole job is telling an assistant what to run — and the section's own closing
advice is *"read the constant, never a number quoted about it"*, written after
six figures in it had rotted. Corrected to three with a Class A bullet, in this
PR, because the next person to add a guard would have missed it the same way.

Worth separating from a second thing that looked identical: a 96-file local run
reported six failures in Class A and Class D, and those were ARTEFACTS — the
run spanned a file rename and a script edit, so its output describes no tree
that ever existed. All three ratchets pass on the committed tree. One of the
two findings was real and one was noise, and the only way to tell was to re-run
on a tree that was not moving.

## Why it is a tool at all

The memory this came from says it better than I can restate it: *"every
verification discipline I adopt, I then fail to apply to the NEXT tool I
build… prefer the MECHANISED version of a rule over the remembered one — a lint
rule, a shared helper, a guard — because those keep working at hour nine."*

Four CI watchers were hand-written in one session and three had this hole. The
fourth was correct because it was written immediately after reading the
failure, which is not a property that survives a week.
