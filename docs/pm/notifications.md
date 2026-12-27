# Notifications

Who hears of what in the module, how, and what each person may switch off. The rules are owner decisions 79, 127 to 142, 638, 656, 702 and 714 to 717, and this repository's decision 842 (the types' names). The table of record is `PREFERENCE_RULES` in `src/lib/modules/pm/notification-preferences.ts`: every type the module writes, its default and what it may be changed to.

## On the Platform's bell

- **A bell is the Platform's `Notification` row** with `sourceModule` `PM` and a type that begins with `PM_`. The Platform's bell and `/notifications` show it only while the workspace holds the module.
- **One writer** (`src/app-layer/notifications/pm/bells.ts`; `tests/guards/pm-notification-types-writers.test.ts`). A usecase says what happened beside its audit entry; the bells of a transaction are written after it commits, in one of their own. So a refused change rings nobody, and a failed bell undoes nothing.
- **Who may be rung** is asked when the bell is written: an active member whose role in the module sees the subject, never the person who did it.
- **What a bell says**: a key and a title, a state, a date, a cycle or a milestone. Never the text of a description, a comment or a page, which are encrypted while a notification row is not. The words are the reader's language (`src/lib/modules/pm/notification-sentences.ts`).
- **Once**: a row's `dedupeKey` names its subject and event. An assignment and "waiting on" ring once a day an item and person; a change by the item's version; a comment by its id.

## Who hears what

| What happened | Who hears |
|---|---|
| Assigned; named as "waiting on" | the person named. A [firm](guests.md#firms) named there rings nobody |
| Mentioned in a comment, a description or a page | the person mentioned |
| A watched item: a state, assignee, date, parent, project, cycle, milestone, estimate or answer changed; a comment | the item's other watchers. A change of the title or the description rings nobody |
| A comment on a watched item, as a choice of its own (decision 714) | whoever turned it on; it replaces the bell above |
| Due in seven days, tomorrow, today | the assignee, and the person the item waits on |
| A review requested, returned, completed, due | see [ADR 0009](adr/0009-review-steps.md) |
| An agent's session on an item started, asks, ended | whoever handed the item over, and its assignee ([docs/pm-external-agents.md](../pm-external-agents.md)) |
| A comment on a watched page | the page's other watchers |
| A new intake request; one back from a snooze | the project's notify list and recipient list; whoever snoozed it |
| A timesheet submitted, returned, approved, not submitted | [time-tracking.md](time-tracking.md) |
| Time off changed by somebody else | the person whose time off it is |
| A calendar change that was not applied; an emailed comment that was not posted | the person whose calendar or reply it is, in the bell alone |
| A file that is held | its uploader, in the bell alone ([files.md](files.md)) |
| A checklist section to sign off; a record completed | [checklists.md](checklists.md) |
| A status report drafted, filed | its writer; its recipient list. Only while `PM_STATUS_REPORT_SENDING` is open |
| A rule's notice; a rule held, a limit reached, a rule's author who left | whom the rule names; whoever manages rules ([automation-events.md](automation-events.md)) |
| 80 percent of a month's AI is used, on the day a plan has an amount (none has one today) | the module's Owners and Admins, once a month, in the bell alone. A Platform notice (`GENERAL`), so not among the types below |
| A webhook on hold; a Slack connection or channel that stopped; an import that ended | whoever manages it, in the bell alone |

## Preferences (decision 132)

`/pm/inbox/notification-preferences` lists each type with its bell, on or off, and its email: off, at once, or in the daily digest. Not every type offers each. No row in `PmNotificationPreference` means the default of the type.

- **The workspace is the ceiling.** A type muted at Admin, Notifications rings nobody, and a workspace whose emails are off sends none. The page says why a choice has no effect.
- **A person's own act**: `GET`, `PUT /pm/notification-preferences` refuse a key and an agent (403 `NOT_A_PERSON`).
- **The daily digest** (`pm-notification-digest`, 08:10 in `NOTIFICATIONS_TZ`) lists what the person chose as Daily and has not read, and their items overdue, due today and due in the next three days, at most 50 lines a section. What the person may no longer see is left out. Nothing to say, no email.
- **Emails** go through the Platform's outbox (`src/app-layer/notifications/pm/mail.ts`), in the workspace's language.
- **The due reminder** (`pm-work-item-due`) runs at 08:00 in the same zone. A change that sets a date already within a window reminds at once.

## The Inbox (decision 134)

`/pm/inbox`: the person's own rows of the module, as Unread, All and Done, with "Mentioned you" as a filter. Marking a row Done also reads it. Each row is asked again on every read and shown only while the person may still see its subject; when access comes back, so does the row. The rail's count goes to `99+`.

**Retention** (decision 135): `pm-notification-purge` deletes a row 90 days after it was marked Done and 180 days after it was read. An unread row is kept.

## Mentions (decisions 127 to 131)

- Type `@` in a description, a comment or a page. At most 20 people an item text. In the stored text a mention is a node, or the token `<@userId>` in plain text sent to the API.
- **The text is not the authority.** A mention names somebody only where a `Mention` or `PageMention` row says so; anything else reads as plain text.
- **Who can be mentioned**: an active member whose role sees the subject. Anyone else is dropped without a word.
- **Whose text mentions**: a person's own. Never an accepted request, a template, a repeated copy, a rule or an agent.
- The mentioned watch the item or page from then on.

## Recipient lists (decisions 138 to 142)

A list of members, of the workspace (`/admin/pm/recipient-lists`, `pm_admin.manage`) or of a project (`/pm/projects/<key>/recipient-lists`, `pm_projects.edit`), at most 500 people. Lists are archived, never deleted. A list says whom to tell, never who may see: whoever uses one asks again that each person is active and may read what is sent (`src/app-layer/notifications/pm/recipient-list.ts`). Lists are used by intake, watchers, reviews, checklists, rules and status reports.

## Comments by email (decisions 714 to 717 and 755 to 760)

Closed unless `PM_EMAIL_COMMENTS=1`. The operator's steps are in [docs/deployment.md](../deployment.md), "Comments by email".

- **The email** of a mention in a comment, and of a comment on a watched item, carries the comment's text. For whoever may comment it also carries a `Reply-To` address made for that person and that item. Only a hash of the address is stored; it lives 90 days past the last email that carried it.
- **A reply** from the member's own sign-in address, verified by the receiving server, is posted as their comment: the text above the quote. Attachments are counted and dropped. At most 30 replies an hour an address and 300 a day a workspace.
- **A refused reply** is recorded as a code. Only a reply that the member truly sent rings them, so that no automatic answer can loop.
- `InboundCommentEmail` holds ids, codes and counts, for 30 days. The Platform's outbox blanks the body of both kinds once sent.

## Routes

`GET /pm/inbox` and its acts, `GET`, `PUT /pm/notification-preferences`, `GET /pm/members` (whom `@` lists), and `/pm/recipient-lists` (read `pm_projects.view`).

The tests are `tests/integration/pm-bells.test.ts`, `pm-due-reminders.test.ts`, `pm-mentions.test.ts`, `pm-notification-preferences.test.ts`, `pm-inbox.test.ts`, `pm-recipient-lists.test.ts` and `pm-notification-retention.test.ts`.
