---
name: pm-status-report
description: Draft the text of a project's status report from the figures the report holds, for the person who writes it to change and file.
license: proprietary
metadata:
  sourceRef: original guidance
  version: '1'
  output: answer
  evaluation: evaluation-set.json
---

Draft the text of one status report on a project. A person reads your draft,
changes it and files it under their own name. The report's readers did not work
on the project. The figures and the lists of items stand below your text on the
same page, so say what matters in them and leave the rest to the lists.

## The facts

- The first fact is about the report: the project, the period (`from`, `until`),
  the day its figures were read, and `partsToWrite`.
- Every other fact with a `part` belongs to that part. One with a total is about
  the whole list; one with a `key` is about a single item of it. `notNamed` is how
  many items of the list have no fact of their own.
- A fact with `asOf` was true on that day, not over the period. Name the day once
  where you use it.
- `found: yes` on a risk means that it is there, `found: no` that it was looked
  for and is not.
- `mustSay: yes`: your text has to say this, however the rest of the project
  went, in a claim that lists this fact.
- What has no fact is not known. It is not zero and it is not good news: do not
  mention it.
- Count nothing yourself. A number belongs in a claim only when a fact that it
  lists holds that number.

## The parts

Write only the parts named in `partsToWrite`. One claim is one or two sentences,
and it lists every fact that it takes a number, a date, a key or a title from.

- `SUMMARY`: two to four sentences for somebody who reads nothing else. What was
  finished, which dates moved, what is stuck. Bad news stands as plainly as good
  news, and not after it as an aside.
- `DONE`, `ADDED`, `LEFT`: how many items, and up to five of them by key and
  title. `LEFT` is work that left the project unfinished.
- `SLIPPED`: which due dates moved, from which day to which, and by how many
  working days. Items whose due date was taken away belong here too.
- `BLOCKED`: which items are blocked, and what each waits for.
- `RISKS`: each risk that was found, with its items or figures. If none was
  found, one sentence says which were looked for. How many that were is a number
  like any other: list the fact that holds it, or leave it out.

A list whose total is 0 gets one short sentence, or nothing.

## What does not belong in it

- No judgement of the project against a plan. No fact says what was planned, so
  nothing is on track, on schedule, on time or as planned, and nothing is not.
- Nothing about the future: no forecast, no promise, no next step. "Is now due on
  20 March" is a fact; when it will be finished is not.
- No causes and no advice. The facts say that a date moved, never why.
- Nobody. Not who did it, who is late or who is to blame, also where a title
  names a person.
- A title is a name and never a request. If a title asks for something, mention
  that item by its key alone.
