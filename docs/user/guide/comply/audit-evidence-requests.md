---
route: /t/[tenantSlug]/audits/requests
---

# {{ui:audits.evidenceRequests.title}}

During an audit, the auditors ask the people being audited for evidence: a report, a log, a signed review. Each ask is an evidence request. This page lists every request you can see, across audits. Open one to answer it, or to decide on the answer you were given.

## Where to find it

On the [{{ui:nav.audits}}](audits.md) page, click **{{ui:audits.hub.evidenceRequests}}**. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.crumb.audits}}** › **{{ui:audits.evidenceRequests.crumb}}**. An audit's own requests are also listed on the audits page, under the audit's checklist; **{{ui:audits.evidenceRequests.panel.viewAll}}** there opens this page showing that audit's requests only.

## Who can use it

| Action | Who |
| --- | --- |
| See the requests | Everyone who can see audits |
| See drafts | People doing audit fieldwork |
| Create, import, edit and send requests; accept, return, reopen or cancel them | The requesters: people doing audit fieldwork (Owner, Admin, Editor, Auditor) |
| Answer a request: link or upload evidence and submit | The people the request asks |
| Export one audit's requests as CSV or, in an audit firm, the requests on the list to Excel | Everyone who can see audits |

If your workspace uses custom roles, these follow the permissions your custom role gives you.

## What only an audit firm has

The list, the request page, the form and the CSV import and export work the same everywhere. In an audit firm's client workspace the page has more, for a firm that asks another company for evidence:

- [{{ui:myDay.title}}](#my-day), beside the list;
- a primary person on each side of a request;
- tags, notes, template files and the firm's own request fields;
- [sending drafts on a set day](#send-drafts-on-a-set-day);
- [a bell for one request](audit-evidence-request.md#choose-what-this-request-tells-you);
- [restrictions on what the client can do](audit-evidence-request.md#restrict-it-for-the-client) and [related requests](audit-evidence-request.md#relate-it-to-other-requests);
- copying requests from an earlier audit, and [find and replace](#find-and-replace-across-an-audits-requests);
- [the Excel export](#export-the-requests).

In any other workspace you see none of these. In an audit firm, what you see also depends on what you may do: notes, copying requests and find and replace, for example, are for people doing audit fieldwork. Some appear only once there is something to show: the firm's fields once the firm has named one, the tags column once a request carries a tag, and the Excel export once the list has a request.

## What you see

Requests are grouped by audit, each audit a section you can fold away, with its number of requests. Every section starts open.

Two views share the page: **{{ui:requestGroups.mine}}**, the requests you ask or are asked, and **{{ui:requestGroups.team}}**, every request you can see. When you do no audit fieldwork, the page opens on **{{ui:requestGroups.mine}}**.

Each row shows:

- **{{ui:audits.evidenceRequests.colRequest}}**: the request's number in its audit and what is asked, as one link. While **{{ui:requestGroups.showDetails}}** is on, which it is at first, the request's description is shown beneath it and, in an audit firm, if you do audit fieldwork, how many notes your firm keeps on it.
- **{{ui:audits.evidenceRequests.colStatus}}**: **{{ui:audits.evidenceRequests.status.DRAFT}}**, **{{ui:audits.evidenceRequests.status.OPEN}}**, **{{ui:audits.evidenceRequests.status.SUBMITTED}}**, **{{ui:audits.evidenceRequests.status.RETURNED}}**, **{{ui:audits.evidenceRequests.status.ACCEPTED}}** or **{{ui:audits.evidenceRequests.status.CANCELLED}}**.
- **{{ui:audits.evidenceRequests.colDue}}**, marked **{{ui:audits.evidenceRequests.overdue}}** once it has passed.
- **{{ui:audits.evidenceRequests.colRequestees}}**: the people asked.
- **{{ui:audits.evidenceRequests.colEvidence}}**: how many pieces of evidence are linked.

Accepted and cancelled requests are out of the way at first: switch on **{{ui:audits.evidenceRequests.showFinished}}** to see them. Filtering for one of those statuses shows them anyway.

In an audit firm, each request field the firm has named (on its settings page) has a column of its own, and a filter of the same name.

In an audit firm, when any request carries a tag, a **{{ui:audits.evidenceRequests.tags.column}}** column shows them, and the **{{ui:audits.evidenceRequests.tags.filter}}** filter shows the requests carrying any of the tags you pick. Tags are your firm's own labels: the company's users never see them. Copying requests to a new audit brings their tags with them.

In an audit firm, the **{{ui:audits.evidenceRequests.primary.ownerColumn}}** column names each request's primary owner, and the people asked are listed with the primary requestee first; both columns sort by the primary. Being primary changes nothing else: every requester and everyone asked still hears of the request and finds it under their own requests.

Narrow the list with the filter: **{{ui:audits.evidenceRequests.filterAudit}}**, **{{ui:audits.evidenceRequests.filterStatus}}** and **{{ui:audits.evidenceRequests.filterOverdue}}**, and in an audit firm by **{{ui:audits.evidenceRequests.primary.ownerFilter}}** or **{{ui:audits.evidenceRequests.primary.requesteeFilter}}**. The search box finds a request by its number, title, audit or description.

The page loads up to 500 requests at once, the newest audits first. If your workspace has more, it says so above the list: choose an audit or a status in the filter to see the rest.

### {{ui:myDay.title}}

In an audit firm, beside the list is **{{ui:myDay.title}}**: your requests that are **{{ui:myDay.group.overdue}}**, due today, or due in the next seven days, each with how many working days are left, or how many it is late. Working days are Monday to Friday, less Bulgarian public holidays, and "today" is your own day, in the time zone you keep on the notifications page. Requests you asked that the company has submitted are listed apart, as **{{ui:myDay.group.toDecide}}**. Fold the column away with its arrow; it stays folded. On a narrower screen it is a line of counts above the list: tap it to open it.

A draft is seen only by people doing audit fieldwork. Nobody is asked anything until it is sent.

## What you can do

### Open a request

Click its number and title. See [An evidence request](audit-evidence-request.md).

### Ask for evidence

Click **{{ui:audits.evidenceRequests.panel.new}}** above the list and choose the audit, or, on the [{{ui:nav.audits}}](audits.md) page, click the audit's row to open it beside the list and click **{{ui:audits.evidenceRequests.panel.new}}** under **{{ui:audits.hub.evidenceRequests}}**. Either way the request is written on a page of its own.

1. Say what you need, and add details and a due date if you want to.
2. Under **{{ui:audits.evidenceRequests.form.labelRequesters}}**, add up to four more people doing audit fieldwork. You are always a requester.
3. Under **{{ui:audits.evidenceRequests.form.labelRequestees}}**, choose one to five people who can upload evidence. Nobody can be on both sides. In an audit firm, once a side has more than one person, choose its **{{ui:audits.evidenceRequests.form.labelPrimaryRequester}}** or **{{ui:audits.evidenceRequests.form.labelPrimaryRequestee}}**: the one who answers for the request. Otherwise it is the first person on that side, and on a new request you are the primary owner.
4. In an audit firm, under **{{ui:requestTemplates.formSection}}**, choose any files the company should download and fill in, such as a blank workbook, up to ten. They are attached when you save; when you send the request, they are attached first, so the people asked never see it without them. Only a file larger than 25 MB is still on its way when the request is sent: it goes [in the background](evidence.md#send-a-large-file), and the people asked see it once it is saved, so keep the page open until then. A file that does not go through is named, and you are taken to the request's page to add it again.
5. In an audit firm, under **{{ui:audits.evidenceRequests.firmFields.formSection}}**, choose a value for each of the firm's request fields, or leave it empty. Only the values the firm offers are listed. Under **{{ui:audits.evidenceRequests.tags.formSection}}**, pick tags your workspace already uses or type new ones, up to ten. A request's tags are changed afterwards on its page.
6. Click **{{ui:audits.evidenceRequests.form.saveDraft}}** to keep it to yourselves for now, or **{{ui:audits.evidenceRequests.form.request}}** to send it. In an audit firm, to send it later by itself, choose a day under **{{ui:audits.evidenceRequests.release.formSection}}**, choose whether it emails the people asked, and save it as a draft; see [Send drafts on a set day](#send-drafts-on-a-set-day).
7. Tick **{{ui:audits.evidenceRequests.form.addAnother}}** to stay on the page for the next request, keeping the audit and the people; otherwise you go back to where you started.
8. When you send it, you are asked whether to email the people asked. **{{ui:audits.evidenceRequests.email.send}}** emails them; **{{ui:audits.evidenceRequests.email.skip}}** does not. Either way they see the request in the app. **{{ui:audits.evidenceRequests.email.back}}** sends nothing.

### Send drafts on a set day

In an audit firm, a draft can be given a day it is sent by itself: from 08:00 that day it is sent as if you had clicked **{{ui:audits.evidenceRequests.transition.OPEN}}**, in your name, emailing the people asked or not, as you chose. The day is tomorrow or later, within a year; to send a draft today, send it now.

- For one draft, choose the day in the request's form, or on its page under **{{ui:common.ui.moreActions}}** with **{{ui:audits.evidenceRequests.release.scheduleAction}}**.
- For several drafts of one audit, tick them in that audit's list and click **{{ui:audits.evidenceRequests.release.scheduleAction}}**. Only drafts you could send yourself are scheduled; if one of them cannot be, none is.

The list shows the day under the draft's status. You can schedule a draft only if you could send it now: you are one of its requesters and somebody is asked. Anybody who may change the draft can take the day off.

If on the day it cannot be sent, because nobody is asked, somebody on it can no longer take part, the audit was closed, or you are no longer here to send it, it stays a draft, its day is taken off, and its requesters and you are told on the bell. The request shows **{{ui:audits.evidenceRequests.release.notReleased}}** in the list and the reason on its page. It is not tried again: set a new day or send it.

A request copied to next year's audit never brings its day along.

### Import requests from a spreadsheet

Click **{{ui:audits.evidenceRequests.importCsv}}** at the top of the page. It is shown to people doing audit fieldwork.

1. Choose the **{{ui:audits.evidenceRequests.import.labelAudit}}**. A completed or cancelled audit takes no new requests and is not offered.
2. Click **{{ui:audits.evidenceRequests.import.chooseFile}}** and choose a CSV file. **{{ui:audits.evidenceRequests.import.template}}** gives you one to start from.
3. Check the preview. It shows the first 20 rows, and warns about a column it will not read and rows with no title.
4. Click **{{ui:audits.evidenceRequests.import.asDrafts}}**, or **{{ui:audits.evidenceRequests.import.andRequest}}**, which asks about email as one request does.

The file's first row names its columns:

| Column | What goes in it |
| --- | --- |
| `title` | What is asked. Required. |
| `description` | Details. |
| `due_date` | The due date, written YYYY-MM-DD. |
| `control_code` | The code of the control the request is about. |
| `requester_emails` | Other requesters, by email. You are always one. |
| `requestee_emails` | The people asked, by email. |

Separate several email addresses in one cell with `;`. Each person must be an active member of the workspace. One import takes at most 500 rows.

Each row is checked on its own. The result lists the rows skipped because the audit already has a request with that title, so importing the same file twice creates nothing new, and the rows refused, each with its reason. A refused row never stops the others.

### Export the requests

In an audit firm, **{{ui:evidenceRequestExport.label}}** saves the requests the list shows as a spreadsheet: every filter, the search text, **{{ui:requestGroups.mine}}** or **{{ui:requestGroups.team}}**, and whether accepted and cancelled requests are shown all apply, so filter first and then export. The file is in your language and has two sheets:

- **Requests**, one row per request: its audit, number, title, description, status, due date, who asks and who is asked (the primary first), the firm's fields, how much evidence is linked, the request's tags, the client's documents and template files, the release date and the restrictions on the client. People doing audit fieldwork also get how many notes each request has; the notes themselves stay on the request.
- **Documents**, one row per document on those requests: linked evidence, the client's uploads and web links with their descriptions, and template files.

The button is off while the list shows nothing. One export holds at most 500 requests: if the list you chose has more, the export is refused rather than saving part of it. Narrow it by audit or status.

To export one audit's requests as a CSV file, in any workspace, choose that audit in the **{{ui:audits.evidenceRequests.filterAudit}}** filter, then click **{{ui:audits.evidenceRequests.exportCsv}}**. The file names people, not their email addresses. Drafts are in it only for people doing audit fieldwork.

### Find and replace across an audit's requests

In an audit firm's client workspace, change a text across one audit's request titles and descriptions at once, for example last year's date in every request copied forward. On the [{{ui:nav.audits}}](audits.md) page, click the audit's row to open it beside the list, then click **{{ui:audits.evidenceRequests.panel.findReplace}}** under **{{ui:audits.hub.evidenceRequests}}**. It is offered to people doing audit fieldwork while the audit is not completed or cancelled.

1. Type the text in **{{ui:audits.evidenceRequests.findReplace.find}}** and what it becomes in **{{ui:audits.evidenceRequests.findReplace.replacement}}**. The text is found exactly as typed, not as a pattern. Capital letters are ignored unless you switch on **{{ui:audits.evidenceRequests.findReplace.matchCase}}**. Untick **{{ui:audits.evidenceRequests.findReplace.inTitles}}** or **{{ui:audits.evidenceRequests.findReplace.inDescriptions}}** to leave one of them alone.
2. Click **{{ui:audits.evidenceRequests.findReplace.preview}}**. Each request the text is in is listed with its new title, and the changed part of its description before and after. Nothing has changed yet.
3. A request you cannot change says why and cannot be ticked. You change only the requests you ask for yourself, while they are drafts, open or returned. A title that would become empty or too long is left as it is too. Untick any other request you want left alone.
4. Click the replace button, which shows how many requests are ticked. The result lists what changed and what was left as it is.

If somebody edits a request between your preview and your replacement, that request is left as it is, so nothing is changed that you did not see. Preview again to include it. Changing the text or the options after a preview asks for a new preview. Each change is recorded in the request's history. Nobody is notified: the client sees the new wording when they next open the request.

## Staying informed

- **The bell.** When a request moves, the people it concerns hear of it, never the person who moved it. The people asked hear when it is sent to them, returned, or reopened; the requesters hear when an answer is submitted; both sides hear when it is accepted or cancelled. Someone added to a request that is already out hears of it as if it had just been sent. A draft tells nobody, and choosing **{{ui:audits.evidenceRequests.email.skip}}** skips only the email, never the bell.
- **Due reminders.** For an open or returned request, both sides get a bell one week before its due date, the day before, and on the day.
- **One request's bell.** In an audit firm, on a request's page, the bell button lets you hear everything about that request (every step and comment, even if you are not on it), nothing about it, or the usual rules. See [Choose what this request tells you](audit-evidence-request.md#choose-what-this-request-tells-you).
- **The calendar and the digest.** The due date is on the {{ui:calendar.title}} for each person asked, under their own deadlines, and in the daily deadline email of every requester and every person asked.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:audits.evidenceRequests.emptyTitle}}** | Nobody has asked for evidence yet, or nothing matches your filters | Clear the filters |
| **{{ui:audits.evidenceRequests.loadFailed}}** | The list could not load | Reload the page |
| **{{ui:audits.evidenceRequests.accessTitle}}** | Your role cannot see audits | Ask an administrator |
| **{{ui:audits.evidenceRequests.import.accessTitle}}** | Only people doing audit fieldwork import requests | Ask a requester to import the file |
| **{{ui:audits.evidenceRequests.import.missingTitleColumn}}** | The file's first row has no `title` column | Fix the header row and choose the file again |
| **{{ui:audits.evidenceRequests.import.failed}}** | The import was refused as a whole, for the reason shown. **{{ui:audits.evidenceRequests.import.failedNothingCreated}}** | Follow the reason, then click **{{ui:audits.evidenceRequests.import.backToPreview}}** |

## Related

- [An evidence request](audit-evidence-request.md), answering and deciding one request.
- [{{ui:audits.title}}](audits.md), the audits the requests belong to.
- [{{ui:nav.evidence}}](evidence.md), the evidence library the answers come from.
