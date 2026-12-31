# Send evidence requests

An evidence request asks the client for something you need for an audit: a document, a list, a reconciliation. You write it on a form of its own, choose the client users it is asked of, and either keep it as a draft or send it. Each year, you can copy the earlier audit's requests forward instead of writing them again.

## Before you start

- You need to do fieldwork on this client: be a {{ui:roles.audit.OWNER}}, a {{ui:roles.audit.ADMIN}}, or an {{ui:roles.audit.AUDITOR}} a partner or manager has put on it. The **{{ui:audits.evidenceRequests.panel.new}}** buttons appear for those people only.
- The request belongs to an audit that is planned or in progress. A completed or cancelled audit takes no new requests and its requests can no longer change. A partner or manager creates an audit with the **{{ui:audits.newAudit}}** button on the {{ui:nav.audits}} page.
- A request is asked of client users only. Invite the people who will answer it first. See [Invite the client's people](invite-client-people.md).
- A request has at most five requesters and is asked of at most five people. Nobody can be on both sides.

## Steps

1. In the sidebar, under {{ui:nav.comply}}, click **{{ui:nav.audits}}**, then click the audit in the list. Its details open in a panel.
2. Under {{ui:audits.evidenceRequests.title}}, click **{{ui:audits.evidenceRequests.panel.new}}**. The {{ui:audits.evidenceRequests.form.newTitle}} page opens, with the audit filled in.
   You can also start from the list of every request: open the **{{ui:common.ui.viewsMenu}}** menu on the {{ui:nav.audits}} page and click **{{ui:audits.hub.evidenceRequests}}**, then click **{{ui:audits.evidenceRequests.panel.new}}** and choose the audit at the top of the form.
3. Under {{ui:audits.evidenceRequests.form.sectionRequest}}, fill in:
   - **{{ui:audits.evidenceRequests.form.labelTitle}}**: what you are asking for, up to 200 characters.
   - Optionally, **{{ui:audits.evidenceRequests.form.labelDescription}}**: what the evidence should show, the period, the format, up to 5,000 characters.
   - Optionally, **{{ui:audits.evidenceRequests.form.labelDue}}**.
   - Optionally, **{{ui:audits.evidenceRequests.form.labelChecklistItem}}**, when the audit has a checklist.
4. Optionally, under {{ui:requestTemplates.formSection}}, choose files for the client to download and fill in, such as a blank workbook. A request holds at most 10, each of any size. They are attached when you save. A file larger than 25 MB is then sent in the background, in the **{{ui:uploads.title}}** list at the bottom of the page: keep the page open until it reads **{{ui:uploads.phase.saved}}**. The client sees the file from then on, also when the request was sent to them before.
5. If your firm has named its request fields, choose a value for each under {{ui:audits.evidenceRequests.firmFields.formSection}}. The client sees these values but cannot change them.
6. Optionally, under {{ui:audits.evidenceRequests.tags.formSection}}, add tags: your firm's own labels for sorting work, up to 10, each up to 40 characters. Type a tag to create it, or pick one this client's requests already carry. The client never sees tags.
7. Optionally, under {{ui:audits.evidenceRequests.restrictions.formSection}}, tick any of:
   - **{{ui:audits.evidenceRequests.restrictions.option.visibility}}**: a {{ui:admin.clientPeople.level.MANAGER}} who is not asked does not see the request.
   - **{{ui:audits.evidenceRequests.restrictions.option.downloads}}**: a client user downloads only the files they uploaded themselves, and your templates. A colleague's upload shows by name only.
   - **{{ui:audits.evidenceRequests.restrictions.option.colleagues}}**: only your firm changes who the request is asked of.
   Your firm still sees and downloads everything. The client sees which restrictions apply but cannot change them.
8. Under {{ui:audits.evidenceRequests.form.sectionPeople}}:
   - In **{{ui:audits.evidenceRequests.form.labelRequesters}}**, you are always one. Add up to four more people who do fieldwork on this client.
   - In **{{ui:audits.evidenceRequests.form.labelRequestees}}**, choose one to five client users. The list offers only the client's active users.
   - With more than one person on a side, **{{ui:audits.evidenceRequests.form.labelPrimaryRequester}}** and **{{ui:audits.evidenceRequests.form.labelPrimaryRequestee}}** appear. The first person is primary unless you choose another. A primary is listed first and can be filtered on. Everybody on the request is told the same things.
9. To add several requests in a row, tick **{{ui:audits.evidenceRequests.form.addAnother}}**. The audit and the people stay on the form, and the rest is cleared after each save.
10. Click **{{ui:audits.evidenceRequests.form.saveDraft}}** to keep the request to your firm for now, or **{{ui:audits.evidenceRequests.form.request}}** to send it.
11. If you clicked **{{ui:audits.evidenceRequests.form.request}}**, the dialog {{ui:audits.evidenceRequests.email.title}} opens. Click **{{ui:audits.evidenceRequests.email.send}}** or **{{ui:audits.evidenceRequests.email.skip}}**. The people asked see the request on their own pages either way.

## What happens next

- A message confirms the request was saved, with its number, such as R-12. You return to where you started.
- A draft tells nobody. Only the people doing fieldwork on this client see it. To send it later, open it and click **{{ui:audits.evidenceRequests.transition.OPEN}}**.
- A sent request is {{ui:audits.evidenceRequests.status.OPEN}}. Each client user it is asked of is told on their bell, and is emailed if you chose to. As the due date comes near, they are emailed a week before, the day before and on the day. A client user with requests waiting also gets a summary every Monday morning.
- Emails to client users are in the client workspace's language.
- While a request is {{ui:audits.evidenceRequests.status.DRAFT}}, {{ui:audits.evidenceRequests.status.OPEN}} or {{ui:audits.evidenceRequests.status.RETURNED}}, any of its requesters can change it: open it, open **{{ui:common.ui.moreActions}}** and click **{{ui:audits.evidenceRequests.detail.edit}}**. A client user sees the new wording when they next open it.
- A requester can change the restrictions on the client until the request is accepted: on the request's page, click **{{ui:audits.evidenceRequests.restrictions.change}}** beside {{ui:audits.evidenceRequests.restrictions.fact}}. Every change is recorded.
- Next, see [Review the client's answers](review-client-answers.md).

## Schedule a draft to go out later

A draft can open by itself on a day you choose, so that you prepare the year's requests early and release them when fieldwork starts.

1. On the new request form, under {{ui:audits.evidenceRequests.release.formSection}}, pick a day in **{{ui:audits.evidenceRequests.release.dateLabel}}**: tomorrow or later, within a year.
2. Under **{{ui:audits.evidenceRequests.release.emailLabel}}**, choose **{{ui:audits.evidenceRequests.release.email.send}}** or **{{ui:audits.evidenceRequests.release.email.skip}}**.
3. Click **{{ui:audits.evidenceRequests.form.saveDraft}}**. **{{ui:audits.evidenceRequests.form.request}}** stays greyed out while a day is set.

To schedule a draft you saved already, open it, open **{{ui:common.ui.moreActions}}** and click **{{ui:audits.evidenceRequests.release.scheduleAction}}**. To schedule several drafts of one audit at once, tick them in that audit's section of the request list and choose **{{ui:audits.evidenceRequests.release.scheduleAction}}**. The same menu offers **{{ui:audits.evidenceRequests.release.change}}** and **{{ui:audits.evidenceRequests.release.clear}}**.

- The draft opens from 08:00 Sofia time on that day, as you. It is sent as if you had clicked **{{ui:audits.evidenceRequests.transition.OPEN}}** yourself that morning.
- If it cannot be sent that day, for example because nobody is asked, the audit was closed, or you can no longer send it, it stays a draft. Its date is cleared, the request's page says why, and its requesters and you are told on the bell. It is not tried again: set a new day or send it yourself.
- Copying a request forward never copies its release day.

## Copy requests from last year's audit

1. Open this year's audit from the {{ui:nav.audits}} page, as in step 1 above.
2. Under {{ui:audits.evidenceRequests.title}}, click **{{ui:audits.evidenceRequests.panel.copyForward}}**. The dialog {{ui:audits.evidenceRequests.copyForward.title}} opens.
3. In **{{ui:audits.evidenceRequests.copyForward.from}}**, choose the earlier audit. The newest one comes first.
4. Untick the requests this year does not need. A cancelled request starts unticked. **{{ui:audits.evidenceRequests.copyForward.all}}** and **{{ui:audits.evidenceRequests.copyForward.clear}}** tick or untick them all.
5. Leave **{{ui:requestTemplates.copyLabel}}** on to bring each request's template files with it, or turn it off.
6. Click the **Copy** button. It shows how many requests you chose.

Each chosen request becomes a draft in this audit, and nobody is told. A draft keeps the title, the description, the control, the firm's field values, the tags, the restrictions on the client, and the people who can still take part. You are always a requester. Nothing of last year's answer comes with it: no due date, evidence, response, decision or checklist item, and no release day or related requests. A request whose title is already in this audit is skipped, so copying twice does no harm. The dialog then lists what was skipped and every person, control or field value left out.

## Find and replace across an audit

Change a word or a phrase in every request of one audit at once, such as last year's date.

1. Open the audit from the {{ui:nav.audits}} page. Under {{ui:audits.evidenceRequests.title}}, click **{{ui:audits.evidenceRequests.panel.findReplace}}**.
2. In **{{ui:audits.evidenceRequests.findReplace.find}}**, type the text. It is found exactly as typed, ignoring capitals unless you turn on **{{ui:audits.evidenceRequests.findReplace.matchCase}}**.
3. In **{{ui:audits.evidenceRequests.findReplace.replacement}}**, type the new text.
4. Choose where to look: **{{ui:audits.evidenceRequests.findReplace.inTitles}}**, **{{ui:audits.evidenceRequests.findReplace.inDescriptions}}**, or both.
5. Click **{{ui:audits.evidenceRequests.findReplace.preview}}**. The preview lists every request the text is in, what it becomes, and the requests it leaves as they are, with the reason.
6. Untick any request you want to leave alone, then click the **Replace** button. It shows how many requests will change.

Only your own requests change, the ones you are a requester on, while they are drafts, open or returned. Nobody is told; each change is recorded on its request. A request changed by somebody since the preview is skipped, so preview again.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| No **{{ui:audits.evidenceRequests.panel.new}}** button | You do not do fieldwork on this client, or the audit is completed or cancelled | Ask a partner or manager to put you on the client, or choose an audit that is planned or in progress |
| {{ui:audits.evidenceRequests.chooseAudit.none}} | No audit of this client is planned or in progress | Ask a partner or manager to create the audit |
| {{ui:audits.evidenceRequests.form.needRequestee}} | You clicked **{{ui:audits.evidenceRequests.form.request}}** with nobody in **{{ui:audits.evidenceRequests.form.labelRequestees}}** | Choose a client user, or click **{{ui:audits.evidenceRequests.form.saveDraft}}** instead |
| **Every person a request is sent to must be an active member who can upload evidence, or a client.** | Somebody you chose cannot be asked: here, only an active client user can | Choose the client's people only |
| **Every requester must be an active member who does audit fieldwork.** | A requester you chose does not do fieldwork on this client | Remove them, or ask a partner or manager to put them on the client |
| **This audit is completed or cancelled, so its evidence requests can no longer change.** | The audit was closed | Nothing can change on this audit's requests |
| {{ui:audits.evidenceRequests.form.stale}} | Somebody changed the request while you were editing it | Copy anything you want to keep, then click **{{ui:audits.evidenceRequests.form.loadLatest}}** and make your change again |
| A message that the request was saved but some files were not attached | The request is saved, and those template files did not go through | Add them again on the request's page, under {{ui:requestTemplates.heading}} |
| {{ui:audits.evidenceRequests.release.nothingToSchedule}} | None of the requests you ticked is a draft you may send | Tick drafts of your own |
| {{ui:audits.evidenceRequests.copyForward.noPriorAudit}} | This client has only the one audit | Write the requests on the form instead |
| {{ui:audits.evidenceRequests.findReplace.none}} | The text appears in none of this audit's requests | Check the spelling, or turn off **{{ui:audits.evidenceRequests.findReplace.matchCase}}** |
| {{ui:audits.evidenceRequests.form.failed}} | The request was not saved | Try again |
