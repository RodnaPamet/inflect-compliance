# Intake

Requests that wait for a person's decision before they become work: from members through a form, from anyone through a public form, and by email. The rules are owner decisions 85 to 99, 120 to 123, 682, 683, 715 and 716, and this repository's decisions 823, 845 and 852. What an operator opens is in [docs/deployment.md](../deployment.md), "Public intake forms" and "Intake by email".

## The model

`prisma/schema/pm-intake.prisma`. A request is a row of its own, not a work item, until somebody accepts it.

- **`ProjectIntake`**: whether a project takes requests, whom it tells (people, and one recipient list), and its email address.
- **`IntakeForm`**: a project's form: a name, its definition, who may send (`MEMBERS` or `PUBLIC`), a daily cap and a version. Archived, never deleted.
- **`IntakeRequest`**: its channel, its status (`PENDING`, `SNOOZED`, `ACCEPTED`, `DECLINED`, `MERGED`), its title in plain text; its body, answers, the explanation of a decline and the internal remark, encrypted. An outside requester's name and address are encrypted too, with a keyed hash of the address to find it by.
- **`IntakeFollowUp`**, **`IntakeInboundEmail`** (ids, codes and hashes alone) and **`IntakeBlockedSender`** (the address's keyed hash alone).

## Who may

`pm_intake.view`, `.triage` and `.manage`. Accepting also asks `pm_work_items.create`; sending through a members' form asks `pm_projects.view`. Settings → Intake (`/admin/pm/intake`) holds each project's switch, notify list, forms, email address and blocked senders.

## Forms

One schema a form (`src/lib/pm/intake/form-definition.ts`): what the browser checks is what the server checks. A field is a text, a choice, a number, a date, a link and so on, optionally filling one of the project's custom fields when the request is accepted. **Forms** (`/pm/forms`) lists the members' forms that are open. A form that is not open is a 404, whatever the reason.

## Triage

**Intake** (`/pm/intake`, and `/pm/projects/<key>/intake` for one project) shows New, Snoozed, Spam and Decided beside the selected request. A project's page links to its own, with the number of new ones (`GET /pm/intake/requests/count?projectId=`), which the partial index `IntakeRequest_waiting` answers however many decided requests are kept.

- **Accept** makes the work item in a project, with a type, a status, a priority and an assignee, in the transaction that decides the request. The requester watches it.
- **Decline** takes a reason, an explanation for the requester and a remark that only the triagers read. As spam it may also block the sender.
- **Merge** into a work item or into another open request. **Snooze** until a date; `pm-intake-snooze-wake` brings it back. **Move** to another project. **Reopen** a decided one.
- Every act names the version read, and a request that somebody decided meanwhile is refused, never decided twice.
- **Similar** (`GET /pm/intake/requests/:id/similar`): under an open request, up to five work items and open requests that look like it, each with why. By words always, by meaning too where that search is open ([search.md](search.md)). It suggests; the person merges.
- **Suggest with AI** (`POST /pm/intake/requests/:id/suggestion`): on a click, a model reads the request and the lists it can be accepted with, and the Accept dialog opens with a project, a type, labels and a priority filled in, and a line of why under each. The person changes what they like and accepts, through the accept above. An assignee is never suggested. The question is `pm-request-triage` ([module-questions.md](../module-questions.md)); what is sent stands in [sub-processors.md](../sub-processors.md), entry (i).
  - The button is there where the question can be asked: `AI_MODULE_QUESTIONS`, a model that passed the evaluation, the workspace's own AI switches. Whoever can turn on a switch of the workspace that is off sees that instead, with the way there.
  - Strangers write these texts. One that reads like an instruction to a model is not sent (`AI_FACT_READS_AS_ORDER`), and the person accepts by hand. What is sent can at most lead to a wrong choice from the workspace's own lists.
  - The answer is checked against the lists again before the dialog opens. A label or project that went meanwhile is left out, and the dialog says so.
  - Whether the suggestion was accepted as it was, changed, or not used is on the answer's row of the AI decision log (`/agents/decisions`). One nobody decided about, because the tab was closed, stays pending there.
- `pm-intake-purge` deletes a decided request after 90 days, and one declined as spam after 7.

## Public forms

Closed unless `PM_INTAKE_PUBLIC_FORMS=1`. Then a form may be made `PUBLIC`, and anyone with its link (`/pm-forms/<publicId>`) sends a request with `POST /api/pm-intake/forms/<publicId>`.

- **One 404** for an unknown id, a members' form, an unpublished or archived one, a project whose intake is off and a workspace without the module.
- **The checks, in order** (`src/lib/pm/intake/public/http.ts`, then `src/app-layer/usecases/pm/intake-public.ts`): 5 posts a minute and 30 an hour an address and form; no cross-site post; JSON of at most 64 KB; the form; a signed form token between 3 seconds and 24 hours old, good once; a proof of work the browser solves while the person types; a trap field, answered as a success and stored nowhere; the form's own schema; a blocked sender, answered as a taken request; then the form's daily cap (200) and the workspace's (2,000).
- **Email to the requester** only after they confirm their address on `/pm-forms/confirm/<token>`, by a button and never by opening the link. Then they hear once whether the request was accepted, declined or merged. The emails name the form and a short reference, never the request's text.
- The pages are in the workspace's language, are not indexed and set no cookie.

### Feedback on the module itself

"Send feedback" on the module's home (`src/components/pm/feedback/SendFeedback.tsx`) opens the address the deployment names in `PM_FEEDBACK_FORM_URL`, as a rule a public form of the operator's own workspace; with none named there is no button. The dialog before it says what is sent: only what the person writes, and no name, email, workspace or page. So the app adds nothing to the address and posts nothing itself, the browser is told not to name the page it came from, and an address that carries a query, a fragment or an account is refused at start-up (`src/lib/security/feedback-form-address.ts`). A public form reads no session, so a member who is signed in is anyone there.

## Intake by email

Closed unless `PM_INTAKE_EMAIL=1`. Each project gets an address of its own, `<token>@<PM_INTAKE_EMAIL_DOMAIN>`, which can be replaced at any time.

- **The webhook** `POST /api/pm-email/resend` checks the signature over the raw bytes before it reads anything, and gives every verified delivery the same answer. It records the delivery and fetches nothing.
- **The job** `pm-intake-email-fetch` fetches the message and parses it (`src/lib/pm/intake/email/`). Automatic answers, bounces and list mail are dropped and never answered. A message is stored once.
- **While the module may only be read** the receipt is recorded and the message waits, unread. The nightly wake asks for it once the module may be written again.
- **Limits**: 30 emails an hour and 300 a day an address, 10 an hour a sender.
- **The sender** is believed only by the results of the configured receiving server (`PM_INTAKE_EMAIL_AUTHSERV_ID`). A verified sender is sent an acknowledgement and later the decision; anyone else is stored and never written to.
- **A follow-up** to the request's reply address, from its own requester, is added to the request and wakes a snoozed one.
- **Attachments** are counted and not kept.

## Who hears

A new request rings the project's notify list and its recipient list, but not its sender; a request back from a snooze rings whoever snoozed it ([notifications.md](notifications.md)). A public request rings once its sender's address is confirmed.

The tests are `tests/integration/pm-intake.test.ts`, `pm-intake-public.test.ts`, `pm-intake-email.test.ts` and `pm-intake-similar.test.ts`, the `intake-` files in `tests/unit/pm/` (the parsers' and the public form's fuzz tests among them), and the guard `tests/guards/pm-public-intake-boundary.test.ts`.
