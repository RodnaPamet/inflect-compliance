---
route: /t/[tenantSlug]/audits/requests/[requestId]
---

# An evidence request

An evidence request is the auditors' ask for one piece of evidence: what they need, by when, and from whom. Its page is where the people asked answer it and where the requesters decide whether the answer is enough.

## Where to find it

Click a request on [{{ui:audits.evidenceRequests.title}}](audit-evidence-requests.md), or on the [{{ui:nav.audits}}](audits.md) page under the audit's checklist. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.crumb.audits}}** › **{{ui:audits.evidenceRequests.crumb}}** › the request's number.

## Who can use it

| Action | Who |
| --- | --- |
| See the request | Everyone who can see audits; a draft, only people doing audit fieldwork |
| Link or upload evidence, and submit | The people the request asks, while it is open or returned |
| Edit, send, accept, return, reopen or cancel | The requesters |
| Attach or remove template files (audit firms) | The requesters, while it is a draft, open or returned |
| Put tags on or take them off (audit firms) | People doing audit fieldwork, at any status, until the audit is completed or cancelled |
| Relate it to other requests, or unlink one (audit firms) | People doing audit fieldwork, at any status, while this request's audit is not completed or cancelled |
| Import a file the company provided as data (audit firms) | People doing audit fieldwork who may download evidence, once the request is accepted |
| Discuss it | Everyone who can see it |

The buttons on the page are exactly what you can do now. A button you do not see is something the request's status, or your part in it, does not allow. Nobody accepts their own answer: if a requester also submitted it, another requester accepts it.

Some parts of the page exist only in an audit firm's client workspace: the primary people, tags, notes, template files, the firm's request fields, the release date, the request's bell, the restrictions on the client and the related requests. See [What only an audit firm has](audit-evidence-requests.md#what-only-an-audit-firm-has).

## What you see

**The header.** The request's title and number, its **{{ui:audits.evidenceRequests.detail.metaStatus}}** and **{{ui:audits.evidenceRequests.detail.metaDue}}**, and the one next step you can take: **{{ui:audits.evidenceRequests.transition.SUBMIT}}** for the people asked, **{{ui:audits.evidenceRequests.transition.ACCEPT}}** with **{{ui:audits.evidenceRequests.transition.RETURN}}** beside it on a submitted request, **{{ui:audits.evidenceRequests.transition.OPEN}}** on a draft. Everything else you may do, such as **{{ui:audits.evidenceRequests.detail.edit}}** and **{{ui:audits.evidenceRequests.transition.CANCEL}}**, is under **{{ui:common.ui.moreActions}}** (the ⋯ button).

**{{ui:requestPage.facts}}.** A column of the request's facts: the **{{ui:requestPage.fact.audit}}**, the **{{ui:requestPage.fact.request}}** number, the **{{ui:requestPage.fact.due}}** date, who it is **{{ui:requestPage.fact.askedBy}}** and who it is **{{ui:requestPage.fact.askedOf}}**. In an audit firm, on each side the primary, the one who answers for the request, is listed first and marked **{{ui:requestPeople.primary}}**; the company's users see both primaries too. If you may edit the request, click the star beside another name to make that person primary; nothing else about the request changes. When the primary leaves a side, the next person on it becomes primary. The firm's request fields follow, each with this request's value. The company's users see the values too, but only the requesters change them, on the request's form. Last come the **{{ui:requestPage.fact.tags}}**, your firm's own labels for sorting its work; the company's users never see them. If you do audit fieldwork, click **{{ui:requestTags.add}}** to pick a tag your workspace already uses or type a new one, and the cross beside a tag to take it off (you can undo it for a few seconds). A request carries up to ten tags, each up to forty characters, and one tag is the same whatever its capital letters. On a phone the column sits above the rest.

**{{ui:requestPage.description}}.** The details the requesters gave, in a panel you can fold away.

**{{ui:audits.evidenceRequests.notes.heading}}.** In an audit firm, beside the description, notes your firm keeps on the request: who wrote each one and when. Only people doing audit fieldwork see them; the company's users never do. Write one under **{{ui:audits.evidenceRequests.notes.addLabel}}** and click **{{ui:audits.evidenceRequests.notes.add}}**. You can **{{ui:audits.evidenceRequests.notes.edit}}** or **{{ui:audits.evidenceRequests.notes.delete}}** your own notes, not anybody else's; a changed note is marked **{{ui:audits.evidenceRequests.notes.edited}}**. Once the audit is completed or cancelled its notes no longer change.

**The tabs.**

- **{{ui:requestPage.tabs.documents}}**: the **{{ui:audits.evidenceRequests.detail.evidenceHeading}}** linked to the request, and **{{ui:audits.evidenceRequests.detail.responseHeading}}** given with the answer. In an audit firm these come after the **{{ui:requestTemplates.heading}}**, files your firm attached for the company to download and fill in, and what the company provided through its own pages (**{{ui:audits.evidenceRequests.detail.clientItemsHeading}}**). The number on the tab counts each document once: an answer you accepted is also the evidence it became. Linking evidence to a request lets the people who can see the request download it. An item the company provided may carry a description, up to 500 characters, under its name: what the person who added it says it is. Only that person can change it, until your firm accepts the request; accepting copies it into the new evidence record's description.
- **{{ui:requestPage.tabs.discussion}}**: a thread for questions about the request. The company's users asked see it too. A notification about a new comment opens this tab. On a draft, remember that they read every comment once you open the request, also those written before. In an audit firm, keep what is only for your firm under **{{ui:audits.evidenceRequests.notes.heading}}**.
- **{{ui:requestPage.tabs.history}}**: when the request was created, sent, submitted and decided, and by whom, with the **{{ui:requestPage.returnReason}}** when it was returned.
- **{{ui:requestPage.tabs.related}}**: in an audit firm's client workspace, the other requests your firm has related to this one, from any audit of the workspace, each with its status and audit. See [Relate it to other requests](#relate-it-to-other-requests).

## What you can do

### Answer it

1. Click **{{ui:audits.evidenceRequests.evidence.upload}}** to add a file, which becomes evidence and is linked at once, or choose existing evidence under **{{ui:audits.evidenceRequests.evidence.pick}}** and click **{{ui:audits.evidenceRequests.evidence.link}}**.
2. Click **{{ui:audits.evidenceRequests.transition.SUBMIT}}**. Add a **{{ui:audits.evidenceRequests.act.noteLabel}}** to explain what you provided, or why there is none, and click **{{ui:audits.evidenceRequests.transition.SUBMIT}}** again.

To take back a link, click **{{ui:audits.evidenceRequests.evidence.unlink}}**. You have a few seconds to click **{{ui:audits.evidenceRequests.evidence.undo}}**. The evidence itself stays in the library.

### Decide on an answer

- **{{ui:audits.evidenceRequests.transition.ACCEPT}}** closes the request as accepted.
- **{{ui:audits.evidenceRequests.transition.RETURN}}** sends it back to the people asked. Give a **{{ui:audits.evidenceRequests.act.reasonLabel}}**; they see it.
- **{{ui:audits.evidenceRequests.transition.REOPEN}}** sends an accepted request back, also with a reason.

In an audit firm, a file on an accepted request that is a table, such as a stock list or the year's sales, can also become data of the audit: click **{{ui:auditDatasets.importAction}}** beside it. See [Import a client's file](client-data-import.md).

Your decision is about the answer you read. If the people asked take it back and submit again while the page is open, the page says so: click **{{ui:audits.evidenceRequests.resubmitted.show}}** and read it, and then you can accept or return it.

### Send a draft

Click **{{ui:audits.evidenceRequests.transition.OPEN}}**. You are asked whether to email the people asked: **{{ui:audits.evidenceRequests.email.send}}** or **{{ui:audits.evidenceRequests.email.skip}}**.

In an audit firm, to send it later by itself, choose **{{ui:audits.evidenceRequests.release.scheduleAction}}** under **{{ui:common.ui.moreActions}}**, pick the day and whether it emails the people asked, and click **{{ui:audits.evidenceRequests.release.schedule}}**. The day shows under **{{ui:audits.evidenceRequests.release.fact}}**, and from 08:00 that day the draft is sent in your name. **{{ui:audits.evidenceRequests.release.change}}** moves it; **{{ui:audits.evidenceRequests.release.clear}}** keeps it a draft. If it could not be sent on its day, the page says why. See [Send drafts on a set day](audit-evidence-requests.md#send-drafts-on-a-set-day).

### Attach templates

In an audit firm, while the request is a draft, open or returned, a requester can attach up to ten files for the company to download and fill in, such as a blank workbook. A file may be of any size; one larger than 25 MB is sent [in the background](evidence.md#send-a-large-file) and joins the list once it is saved. On the **{{ui:requestPage.tabs.documents}}** tab, under **{{ui:requestTemplates.heading}}**, choose a file and click **{{ui:requestTemplates.attach}}**; click **{{ui:requestTemplates.remove}}** to take one away, and you have a few seconds to click **{{ui:requestTemplates.undo}}**. The company's users see the templates on their own page of the request. Once the request is submitted or accepted its templates no longer change. When requests are copied to next year's audit, **{{ui:requestTemplates.copyLabel}}** brings their templates along.

### Choose what this request tells you

In an audit firm, the bell button in the page's header says what this request's notifications do for you. Click it and choose:

- **{{ui:audits.evidenceRequests.bell.option.ON}}**: you are told of every step and every comment of this request, even if you neither ask nor are asked it, and whatever your general setting for status changes says.
- **{{ui:audits.evidenceRequests.bell.option.DEFAULT}}**: the usual rules. If you are on the request, your notification settings decide; if you are not, you are told nothing.
- **{{ui:audits.evidenceRequests.bell.option.OFF}}**: you are told nothing about this request, not even its due-date reminders.

The choice is yours alone and only for this request; it is not copied when requests are copied to next year's audit. Company users have no bell: somebody asked to answer a request is always told.

### Restrict it for the client

In an audit firm's client workspace, the request's details show **{{ui:audits.evidenceRequests.restrictions.fact}}**. Click **{{ui:audits.evidenceRequests.restrictions.change}}** and switch any of these on or off:

- **{{ui:audits.evidenceRequests.restrictions.option.visibility}}**: only the company users the request is asked of see it. A company manager it is not asked of no longer sees it anywhere.
- **{{ui:audits.evidenceRequests.restrictions.option.downloads}}**: a company user downloads only the files they uploaded themselves, and your templates. Their colleagues' uploads are listed by name and description only.
- **{{ui:audits.evidenceRequests.restrictions.option.colleagues}}**: no company user adds colleagues to the request. Only your firm changes who it is asked of.

All three are off until somebody turns one on. Anyone who can change the request can change them, at any status until it is accepted, including while an answer waits for your decision; you can also set them in the request's form. Your firm keeps seeing and downloading everything. The company users see which restrictions apply, and cannot change them. Each change is recorded in the audit log, and the restrictions come along when the request is copied to next year's audit.

### Relate it to other requests

On the **{{ui:requestPage.tabs.related}}** tab, choose a request under **{{ui:requestPage.related.pick}}** and click **{{ui:requestPage.related.link}}**. The request can be in any audit of the workspace, so this year's bank statements can sit beside last year's. A link works both ways: the other request lists this one too. Click **{{ui:requestPage.related.unlink}}** to take a link off (you can undo it for a few seconds).

Related requests are your firm's own working links: the company's users never see them. A request has up to 20 related requests. You link from a request whose audit is still open; the other request's audit may be completed, so this year's request can point to last year's. Once both audits are completed or cancelled, the link no longer changes. Links are not copied when requests are copied to next year's audit. Each link and unlink is recorded in the audit log.

### Change or cancel it

Under **{{ui:common.ui.moreActions}}**, **{{ui:audits.evidenceRequests.detail.edit}}** changes what is asked, the due date and the people, while the request is a draft, open or returned. **{{ui:audits.evidenceRequests.transition.CANCEL}}** closes it for good; it keeps its history. A draft cancelled before it was sent stays between the people doing audit fieldwork, and tells nobody.

Only what you changed in the form is saved. If somebody else changed the request after you opened the form, nothing is saved and the form says so, with what you typed still in it. **{{ui:audits.evidenceRequests.form.loadLatest}}** replaces it with the request as it is now.

## What happens next

Each step rings the bell for the people it concerns, never for the person who took it: the people asked when the request is sent, returned or reopened; the requesters when an answer is submitted; both sides when it is accepted or cancelled. While the request is open or returned, both sides are reminded a week before the due date, the day before and on the day. In an audit firm, a request's bell changes this for you alone (see [Choose what this request tells you](#choose-what-this-request-tells-you)). See [{{ui:audits.evidenceRequests.title}}](audit-evidence-requests.md#staying-informed).

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:audits.evidenceRequests.detail.notFound}}** | The request does not exist, is in another workspace, or is a draft you cannot see | Go back to the list |
| **{{ui:audits.evidenceRequests.detail.noEvidence}}** | Nothing is linked yet | Link or upload evidence |
| **{{ui:audits.evidenceRequests.act.failed}}**, or a reason | The step was refused | Follow the reason, then try again |

## Related

- [{{ui:audits.evidenceRequests.title}}](audit-evidence-requests.md), every request, and importing and exporting them.
- [{{ui:nav.evidence}}](evidence.md), the evidence library.
