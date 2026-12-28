# Answer a request

A request is something your auditors have asked your company for. You answer it by adding files or web links, and then submitting it. The auditors either accept it or send it back to you with a reason.

## Before you start

- You can add to a request, submit it and comment on it only if it is asked of you. A manager can read every request of the company, but must add themselves to a request before working on it. See [Add colleagues to a request](add-colleagues-to-a-request.md).
- You can add files and links while a request is **{{ui:clientRequests.status.OPEN}}** or **{{ui:clientRequests.status.RETURNED}}**.
- Once an audit is completed or cancelled, its requests can still be read but no longer changed.

## Steps

### Find what is waiting for you

1. Sign in, or click **{{ui:clientArea.requests}}** at the top of any page. The {{ui:clientRequests.title}} page opens.
2. Above the list are your figures for open audits: **{{ui:clientDashboard.waiting}}**, **{{ui:clientDashboard.overdueTile}}**, the requests due in the next 7 days, **{{ui:clientDashboard.withAuditor}}** and **{{ui:clientDashboard.accepted}}**. Below them, **{{ui:clientDashboard.returnedTitle}}** lists the requests sent back to you, and a second card lists what is due in the next 7 days. Click a request in either card to open it.
3. **{{ui:myDay.title}}** lists the requests asked of you that are **{{ui:myDay.group.overdue}}**, **{{ui:myDay.group.dueToday}}** or due in the next 7 days, with how many working days are left. Working days are Monday to Friday, less Bulgarian public holidays.
4. If you are a manager, choose **{{ui:requestGroups.team}}** to see every request of your company, or **{{ui:requestGroups.mine}}** to see only those asked of you. The figures above the list follow your choice. A contributor sees only their own requests, so has no such choice.
5. The list is grouped by audit. Each row shows the request's number and title, its **{{ui:clientRequests.colStatus}}**, its **{{ui:clientRequests.colDue}}** date and whether it is asked of **{{ui:clientRequests.askedOfMe}}** or **{{ui:clientRequests.askedOfColleague}}**. Click a group's heading to fold it away.
6. To narrow the list, use the filter: **{{ui:clientRequests.filterStatus}}**, **{{ui:clientRequests.filterAudit}}** or **{{ui:clientRequests.filterOverdue}}**, or type in the search box. Accepted requests are hidden until you switch on **{{ui:clientRequests.showAccepted}}**. Switch off **{{ui:requestGroups.showDetails}}** to hide the descriptions under each title.
7. Click a request to open it.

### Read the request

1. The top of the page shows the request's status and due date. Beside the description are its details: the audit, **{{ui:requestPage.fact.askedBy}}** (the auditors) and **{{ui:requestPage.fact.askedOf}}** (the people at your company who answer it). Your audit firm may show a few fields of its own here too.
2. If your auditors attached files for you to fill in, they are under **{{ui:requestTemplates.heading}}** on the **{{ui:requestPage.tabs.documents}}** tab. Click a file's name to download it, fill it in, and upload your copy in the next steps.
3. If the details show **{{ui:clientRequests.restrictions.fact}}**, the firm has limited this request. It may say:
    - {{ui:clientRequests.restrictions.visibility}} A manager not asked of it does not see it at all.
    - {{ui:clientRequests.restrictions.downloads}} A colleague's file is listed by name only, with **{{ui:requestItems.downloadRestricted}}**.
    - {{ui:clientRequests.restrictions.colleagues}}

### Add files and links

1. On the **{{ui:requestPage.tabs.documents}}** tab, under **{{ui:clientRequests.sectionProvided}}**, find the two forms.
2. To add a file, under **{{ui:clientRequests.fileLabel}}**, choose the file. It may be of any size. The form says which kinds of file are accepted, before you choose one.
3. Optionally, type a **{{ui:clientRequests.itemTitleLabel}}**, which is what the auditors see the file as. Without one, the file's name is used.
4. Optionally, write a **{{ui:clientRequests.itemDescriptionLabel}}** of up to 500 characters, saying what the file is.
5. Click **{{ui:clientRequests.upload}}**. A file larger than 25 MB is sent in the background; see [Send a large file](#send-a-large-file).
6. To add a web link instead, type its full address under **{{ui:clientRequests.linkLabel}}**, starting with https://. Add a title and a description if you wish, then click **{{ui:clientRequests.addLink}}**. Without a title, the website's name is used.
7. Each item you add appears in the list with who added it and when. To change what an item says it is, click **{{ui:requestItems.editDescription}}** or **{{ui:requestItems.addDescription}}** beside it.
8. To take back an item you added, click **{{ui:requestItems.remove}}** beside it. A message lets you click **{{ui:clientRequests.undo}}** for a few seconds before the item is removed. You can remove only items you added yourself.

### Send a large file

A file larger than 25 MB is sent in the background, and joins the request once it is saved. The **{{ui:uploads.title}}** list opens at the bottom of the page and stays there while you look at your other requests. It shows how much has been sent, and about how long is left.

- **{{ui:uploads.action.pause}}** stops sending, and **{{ui:uploads.action.resume}}** goes on from the same place.
- If the connection drops, the list reads **{{ui:uploads.phase.waiting}}** You do not have to do anything.
- When the list reads **{{ui:uploads.phase.finishing}}** the file is on its way into the request. A very large file takes several minutes to finish. The list then reads **{{ui:uploads.phase.saved}}**.
- **{{ui:uploads.action.cancel}}** stops the upload and deletes what was sent, after asking you.

Keep the page open while the file is being sent. On a phone, keep it on the screen: many phones stop sending when you switch to another app or the screen locks. If it stops, nothing sent so far is lost. Open the page again in the same browser: the list shows the file and, if it asks, click **{{ui:uploads.action.chooseFile}}** and pick the same file. Only what is missing is sent.

An upload that receives nothing for 48 hours ends, and what was sent is deleted. You can have at most 3 unfinished uploads at a time.

### Submit it

1. When you have added everything, and **{{ui:uploads.title}}** no longer shows a file being sent to this request, click **{{ui:clientRequests.submit}}** at the top of the page. The {{ui:clientRequests.submitTitle}} window opens.
2. Optionally, write a **{{ui:clientRequests.noteLabel}}**. If the request needs no files, you can answer it with a note alone.
3. Click **{{ui:clientRequests.submit}}**. The request's status becomes **{{ui:clientRequests.status.SUBMITTED}}**, and your auditors are told.
4. If you submitted too early, click the **⋯** button ({{ui:common.ui.moreActions}}) at the top of the page and click **{{ui:clientRequests.recall}}**. The request goes back to **{{ui:clientRequests.status.OPEN}}** and your auditors are told. You can recall a request only before the auditors have accepted or returned it.

### Discuss it with your auditors

1. Open the **{{ui:requestPage.tabs.discussion}}** tab.
2. Write a comment and click **{{ui:comments.post}}**, or click **{{ui:comments.reply}}** under an earlier comment.
3. The **{{ui:requestPage.tabs.history}}** tab shows when the request was sent, submitted, returned and accepted, and by whom.

### Export your list

1. On the {{ui:clientRequests.title}} page, filter the list to what you want.
2. Click **{{ui:evidenceRequestExport.label}}**. An Excel file downloads with the requests on the list, as it is filtered, and their details.

## What happens next

- **Returned**: if the auditors need more, the request comes back as **{{ui:clientRequests.status.RETURNED}}**. The page shows {{ui:clientRequests.returnedTitle}} with their reason. Your earlier items stay. Add what is missing and submit again.
- **Accepted**: when the auditors accept the request, its status becomes **{{ui:clientRequests.status.ACCEPTED}}**. Each item becomes part of the audit's evidence and shows **{{ui:requestItems.accepted}}**. It can no longer be removed or changed. The auditors can still reopen an accepted request, which sends it back to you as returned.
- To choose which emails you get about your requests, see [Choose your emails](choose-your-emails.md).

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| A message that a file is still on its way when you click **{{ui:clientRequests.submit}}** | A file you are sending to this request is not finished, or one that has arrived is still being saved. Once submitted, a request takes no more files | Wait until **{{ui:uploads.title}}** reads **{{ui:uploads.phase.saved}}**, or cancel the upload if it is still being sent, then submit again. A file that has arrived but cannot be saved stops holding the request back after about an hour |
| **{{ui:uploads.title}}** says the request takes files only while it is open or returned | Somebody submitted the request, or its audit was closed, while your file was being sent. What was sent is kept for 48 hours | Ask a colleague to recall the request, or wait for the auditors to return it, then click **{{ui:uploads.action.resume}}** |
| **{{ui:uploads.title}}** says the request was submitted or closed before the file was saved | The file arrived too late and was not added | Recall the request, or wait for the auditors to return it, and add the file again |
| A message under the upload form saying this kind of file cannot be uploaded | The file's kind is not on the accepted list shown on the form | Save the file as one of the accepted kinds, for example PDF, and upload that |
| {{ui:clientRequests.uploadRefused.infected}} | The same file was found to be unsafe before, so it was not kept | Check the file with your own IT team, and upload a clean copy |
| **{{ui:requestItems.flagged}}** beside a file | The file was found to be unsafe, so it cannot be opened | Remove it if you added it, and upload a clean copy |
| **A request can hold at most 50 items from your company.** | The request is full | Remove items you no longer need, or put several files into one ZIP file |
| **Enter a full web address, starting with https://** | The link is not a complete web address | Copy the address from your browser's address bar and paste it |
| {{ui:clientRequests.submitEmpty}} | There is nothing to submit yet | Add a file or a link, or write a note |
| No upload forms and no **{{ui:clientRequests.submit}}** button | The request is not asked of you, has been submitted or accepted, or its audit is completed or cancelled | If you are a manager and the request should be yours, add yourself to it. Otherwise ask the person it is asked of |
| No **{{ui:requestItems.remove}}** beside an item | A colleague added it, or the request has been submitted or accepted | Ask the colleague who added it. After submitting, recall the request first |
| {{ui:comments.readOnly}} | The request is not asked of you | Ask a manager at your company to add you to it |
| **On this evidence request you can download only the files you added.** | The firm limited downloads on this request | Ask the colleague who uploaded the file, or your auditors |
| **This evidence request changed while you were working on it. Reload it and try again.** | Someone else changed the request at the same moment | Reload the page and make your change again |
| **This audit is completed or cancelled, so its evidence requests can no longer change.** | The audit is over | Ask your auditors if something still needs to be added |
| {{ui:evidenceRequestExport.tooLarge}} | The list holds too much for one file | Filter by one audit or one status, and export again |
