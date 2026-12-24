# Review the client's answers

When a client user submits a request, it waits for your decision. Read what they provided, then accept it, which puts each item into the evidence register, or return it with a reason so they can try again. Notes and related requests let your firm keep its own working record beside the request.

## Before you start

- To accept, return, reopen or cancel a request, you must be one of its requesters, and do fieldwork on this client. The buttons appear only for the people who may use them.
- The audit must be planned or in progress. A completed or cancelled audit's requests can no longer change.
- A request you can decide on is {{ui:audits.evidenceRequests.status.SUBMITTED}}. To find them, see [Stay on top of requests](stay-on-top-of-requests.md): {{ui:myDay.title}} lists them under {{ui:myDay.group.toDecide}}.

## Steps

1. Open the request: click its title in the request list, in {{ui:myDay.title}}, or in the audit's {{ui:audits.evidenceRequests.title}}.
2. Read the request's page. The {{ui:requestPage.tabs.documents}} tab shows:
   - under {{ui:audits.evidenceRequests.detail.clientItemsHeading}}, each file the client uploaded and each web link they added, with who added it, when, and the description they gave. Click a file to download it. A web link opens in a new tab, and its address is shown beside it.
   - under {{ui:audits.evidenceRequests.detail.responseHeading}}, the note the client submitted with their answer, if any.
3. Read the {{ui:requestPage.tabs.discussion}} tab for anything the client wrote. Comments there are seen by both your firm and the client.
4. Decide:
   - To accept, click **{{ui:audits.evidenceRequests.transition.ACCEPT}}**. In the dialog {{ui:audits.evidenceRequests.act.acceptTitle}}, click **{{ui:audits.evidenceRequests.transition.ACCEPT}}** again.
   - To send it back, click **{{ui:audits.evidenceRequests.transition.RETURN}}**, beside it. In the dialog {{ui:audits.evidenceRequests.act.returnTitle}}, write the **{{ui:audits.evidenceRequests.act.reasonLabel}}**. The people asked see it, so say what is missing. Then click **{{ui:audits.evidenceRequests.transition.RETURN}}**.

## What happens next

- An accepted request is {{ui:audits.evidenceRequests.status.ACCEPTED}}. Each item the client provided is added to the evidence register, linked to the request, and reads {{ui:requestItems.accepted}}. Its description becomes the evidence's description, followed by the request it answered. From then on the client can no longer remove or change it.
- A returned request is {{ui:audits.evidenceRequests.status.RETURNED}}. The client users asked see your reason on the request's page and are emailed. They add what is missing and submit again.
- Each step is listed on the {{ui:requestPage.tabs.history}} tab, with who took it. The client sees the same history of sent, submitted, returned and accepted.
- A client user can take back a submitted request you have not decided yet. It goes back to {{ui:audits.evidenceRequests.status.OPEN}}.
- An accepted or cancelled request leaves the request list until you turn on **{{ui:audits.evidenceRequests.showFinished}}**.

## Reopen or cancel a request

- To reopen an accepted request, for example when you find a problem later, open it and click **{{ui:audits.evidenceRequests.transition.REOPEN}}**. Give a **{{ui:audits.evidenceRequests.act.reasonLabel}}**, which the people asked see. The request goes back to the client as {{ui:audits.evidenceRequests.status.RETURNED}}, and they are emailed.
- To cancel a request you no longer need, open **{{ui:common.ui.moreActions}}** and click **{{ui:audits.evidenceRequests.transition.CANCEL}}**, then confirm. You can cancel a draft, an open, a submitted or a returned request. A cancelled request keeps its history and cannot be opened again.

## Keep notes for your firm

Notes are your firm's working notes on a request. The client never sees them, on any page, export, email or bell. Everybody at your firm who does fieldwork on this client and can see the request reads and writes them.

1. On the request's page, find {{ui:audits.evidenceRequests.notes.heading}}, beside the description.
2. In **{{ui:audits.evidenceRequests.notes.addLabel}}**, type the note.
3. Click **{{ui:audits.evidenceRequests.notes.add}}**.

Each note keeps its author and the time it was written. Only its author can click **{{ui:audits.evidenceRequests.notes.edit}}** or **{{ui:audits.evidenceRequests.notes.delete}}** on it; an edited note is marked {{ui:audits.evidenceRequests.notes.edited}}. After you delete a note, a message lets you click **{{ui:audits.evidenceRequests.notes.undo}}** for a few seconds. Once the audit is completed or cancelled, its notes can no longer change.

## Relate requests

Link requests that belong together, such as this year's request and last year's, or two requests about the same balance. Related requests are your firm's own: the client never sees them.

1. On the request's page, open the {{ui:requestPage.tabs.related}} tab.
2. In **{{ui:requestPage.related.pick}}**, choose the other request. It can be in any audit of this client.
3. Click **{{ui:requestPage.related.link}}**.

The link shows on both requests. To remove it, click **{{ui:requestPage.related.unlink}}** on either one. A request can have at most 20 related requests. Copying requests forward to a new audit does not copy these links.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| No **{{ui:audits.evidenceRequests.transition.ACCEPT}}** or **{{ui:audits.evidenceRequests.transition.RETURN}}** button | The request is not {{ui:audits.evidenceRequests.status.SUBMITTED}}, or you are not one of its requesters | Ask one of its requesters, or have a requester add you to the request |
| **This evidence request is not in a state that allows that.** | The request moved on since you opened it, for example the client took it back | Reload the page and look at its status |
| **Only a requester on this evidence request can do that.** | You are not one of its requesters | Ask one of its requesters to decide |
| **This audit is completed or cancelled, so its evidence requests can no longer change.** | The audit was closed | Nothing can change on this audit's requests |
| A file reads {{ui:requestItems.waitingForCheck}} | The virus check has not cleared it yet | Wait and open the page again. It can be opened once the check has cleared it |
| A file reads {{ui:requestItems.flagged}} | The virus check found it unsafe, so it cannot be opened | Return the request and ask the client for a clean copy |
| {{ui:audits.evidenceRequests.notes.readOnly}} | The audit is completed or cancelled | Notes on it can no longer change |
| {{ui:audits.evidenceRequests.notes.failed}} | The note was not saved | Try again |
| A message that this request already has the most related requests it can have | It has 20 related requests | Unlink one before you relate another |
| {{ui:requestPage.related.failed}} | The link was not made or removed | Try again |
