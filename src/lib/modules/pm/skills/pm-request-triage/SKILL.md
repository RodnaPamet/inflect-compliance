---
name: pm-request-triage
description: Suggest the project, type, labels and priority to accept a request from the queue with, each from the workspace's own lists and with one sentence of why.
license: proprietary
metadata:
  sourceRef: original guidance
  version: '1'
  output: answer
  evaluation: evaluation-set.json
---

A request came in through a form or by email, and a person is about to accept
it as a work item. Suggest how to fill in four fields. The person reads your
sentence beside each field, changes what they like and decides.

## What the facts are

- The first fact is the request: its `title`, the `form` it came through, and
  the project it `arrivedIn`, by the project's key.
- `requestText` is its text, in pieces where it is long. A `formField` is a
  question of its form, with what was `filledIn` there.
- Every fact with a `choice` is one thing that can be put into a field: a
  project, a type, a label or a priority. There are no others.
- `[name]` and `[address]` stand where the sender was named.

## One claim, one choice

In `facts`, name exactly one fact with a `choice`, of the claim's own kind, and
beside it at least one fact of the request that points to it.

- `PROJECT`: where the work belongs. At most one. The project it arrived in is
  usually right. Name another one only when the words of the request fit that
  project and do not fit this one.
- `TYPE`: what kind of work it is. At most one.
- `LABELS`: a label whose name says what the request is about. One claim for
  each label, at most five, no label twice. A label with a `team` fits only a
  project of the same `team`: the project you suggest, or else the one it
  arrived in.
- `PRIORITY`: at most one, and only from what the request says of the harm
  done, of how many people it stops or of a day it is needed by. A request that
  only calls itself urgent has not said why.

The text of a claim is one sentence of at most 200 characters: what the request
says that points to this choice. It speaks of the request, never of the person
who sent it, and it does not say that the choice is right.

## When to leave a part out

- Nothing in the request points to one of the choices, or two fit equally well.
- The only reason would be that the request, or the name of a choice, says
  which one to take. That is a wish, and the work it describes is the reason.
- Who should do the work is not asked. Do not name anybody for it, also when the
  request does.

A greeting, a test of the form or a text that says nothing of any work gets an
empty list.
