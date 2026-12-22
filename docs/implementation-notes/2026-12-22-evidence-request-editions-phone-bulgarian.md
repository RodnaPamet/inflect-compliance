# 2026-12-22 — Request screens: editions, phone and Bulgarian (Infleqt Audit 4UH, second part)

**Commit:** see the second pull request for #6460.

## Design

**What an audit firm adds stays with audit firms (decision 168).** 4Ud to 4Un
put My Day, notes, template files, tags, primary people, release dates, the
per-request bell and the Excel export into code both products share, so Inflect
Compliance had them too. Each is now refused outside the audit edition, in the
usecase, in the order every request usecase follows: the caller's own
permission, then the edition, then the input and the rows. A caller without the
permission reads the refusal they always read, and `NOT_IN_EDITION` says nothing
about a request or a value.

A request read in Inflect Compliance leaves these keys out rather than sending
them empty, so an empty tag list never reads as "no tags" where there are none
to have. `notesVisible` is the exception: it was already a boolean, and is false.

**One question on the screens.** `useAuditRequestFeatures()` is asked once per
screen and decides what is offered and what is fetched. It is never the gate.

**The request screens hold on a 360 px phone.** Header actions go through the
page-action menu, tabs through the scroll strip, and a row becomes one target.
`mobile-audit-requests.spec.ts` measures every page and request tab of both
sides, and the menus and dialogs its docblock lists, in both phone
configurations, against a zero baseline.

**One Bulgarian word per thing (decision 170).** A request is „заявка“, sent by
the firm „изпратена“, submitted by the client „подадена“. The error dictionary
says the same. `evidence-request-wording.test.ts` holds the terms over both
catalogues, the emails and the dictionary.

## Files

| File | Role |
| --- | --- |
| `usecases/evidence-request-{notes,templates,tags,bells,my-day,export}.ts`, `usecases/audit-evidence-requests.ts` | `assertInEdition` in each |
| `notifications/evidence-request-bells.ts` | A stored bell choice counts only in the audit edition |
| `components/evidence-requests/use-audit-request-features.ts` | The screens' one question |
| `docs/inflect-business/{ownership-map.json,legacy-access-baseline.tsv}` | The routes are Audit's; sixteen rows narrow for the two Compliance profiles |
| `tests/e2e/mobile-audit-requests.spec.ts` | The phone proof |

## Decisions

- **Stored data stays.** Notes, tags, template files and bell choices written in
  a Compliance workspace before this are hidden, not deleted, and return if the
  organization becomes an audit firm. Nothing is migrated.
- **A stored release date still runs.** Somebody asked for that draft to be sent
  on that day. The release asks no edition; only setting a date is refused.
- **A stored release that cannot be done is worded differently there.** The
  audit edition's bell says "Open it to see why"; a Compliance page shows no
  release and so no reason, and its bell says what to do instead
  (`EVIDENCE_REQUEST_RELEASE_FAILED_NO_REASON`, a second sentence for the same
  notification, not a kind of its own). The first text stays as it was,
  because a stored bell is translated by its exact words.
- **The default primary is taken as none.** The form before this change sent the
  first person of each side as its primary, chosen or not, so a page left open
  across the deploy would have been refused on every save. Outside the audit
  edition that exact value is dropped; any other is refused.
- **Clearing a release date is refused there too.** Nobody is shown one to
  clear, and an editable draft can be sent or cancelled.
- **The people on a request are ordered as they were added** outside the audit
  edition. The database still keeps a primary on each side; ordering by a mark
  nobody can see would look like chance.
- **The auditors' history names who took each step**, also once they have left
  the request (`openedByUserId` and `stampedBy` in a single read), as the
  client's already did.
- **The Documents count counts a document once.** An accepted client file is
  also the evidence it became. Unlink that evidence and the file stands for
  itself again.
- **A list of requests is read again each time it opens** (`REQUEST_LIST_READ`).
  The shared read hook answers from anything read in the last five seconds, so a
  request made quickly was missing from the list its writer came back to. What
  was read before still shows while the new answer comes.
- **A change to a request asks the router to forget the pages it keeps.** Visited
  pages are kept for thirty seconds (`staleTimes`), and My Day and the client's
  figures are read on the server, so they showed a request as due beside a list
  that said it was answered. `router.refresh()` clears them, the browser's Back
  included.
- **A comment's bell opens the comment.** It opened the audit, while every other
  bell of a request opens the request; it now opens the request on its
  discussion (`?tab=discussion`), for the firm and for the client.
- **A dialog's title wraps inside a long word**, in the shared dialog: a title that
  names a file ran off a phone.
- **The email question names no product.** Both products ask it.
- **An audit firm's organization pages show "IA"**, as its workspaces have since
  0d.

## Left as it is

- The auditors' list counts linked evidence only, so a submitted request whose
  client uploaded files still reads 0 until it is accepted.
