---
route: /t/[tenantSlug]/evidence
---

# {{ui:evidence.title}}

The {{ui:evidence.title}} holds the workspace's evidence: the files, text notes and links that show your controls work in practice. One record can support several controls, and each record goes through review before it counts as approved.

## Where to find it

Click **{{ui:nav.evidence}}** under {{ui:nav.comply}} in the sidebar. The breadcrumb reads **{{ui:evidence.list.crumbDashboard}}** › **{{ui:evidence.title}}**. Links from other pages, such as a control's {{ui:controls.detailPage.tabEvidence}} tab or the calendar, open this page with one record's details already showing. The dashboard's quick-add link for evidence opens this page with the menu for adding evidence already open, for roles that can add evidence.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page, search and filter it, and open any record's details | Every role: Owner, Admin, Editor, Reader, Auditor and AI admin |
| Download a file | Owner, Admin, Editor. Readers, Auditors and AI admins only when the evidence is linked to at least one control |
| Add files, text notes, links and ZIP imports | Owner, Admin, Editor |
| Edit evidence, replace a file, set a retention date, archive and unarchive | Owner, Admin, Editor |
| Link evidence to a control, or unlink it | Owner, Admin, Editor |
| Submit for review, re-submit and re-review | Owner, Admin, Editor |
| Approve or reject, one record at a time or in bulk | Owner, Admin |
| Assign an owner in bulk | Owner, Admin, Editor |
| Delete in bulk | Owner, Admin |
| Comment, and reply in a discussion | Owner, Admin, Editor, Auditor |
| Edit or remove your own comment | Owner, Admin, Editor, Auditor |
| Remove anybody's comment | Owner, Admin |

Readers, Auditors and AI admins see no **{{ui:evidence.addEvidence}}** button and no edit, archive or review buttons, and they cannot tick rows or cards. **{{ui:evidence.list.bulkDelete}}** is for Owners and Admins. Readers, Auditors and AI admins get a download button only on evidence linked to a control; on other evidence the details panel reads **{{ui:evidence.detail.downloadNeedsControl}}**.

Whatever your role, nobody can approve or reject evidence they submitted for review; another Owner or Admin must do it. Changing the note, the link address or the file of evidence that is approved or waiting for review counts as submitting it. Only {{ui:evidence.statusLabels.SUBMITTED}} evidence can be approved or rejected, and a rejection needs a reason. If the evidence changes after you opened it, your decision is refused and the page shows the new version to read. Nobody can download archived evidence, so archived evidence shows no download button.

If your workspace uses custom roles, a role without permission to view evidence cannot open this page, and finds no evidence listed on controls, risks, assets and other records; a role that may view evidence but not download it sees no download button. The page shows the add, edit, archive, unarchive, submit and bulk buttons only when both the built-in role your custom role is based on and the evidence permissions the custom role was given allow them. Linking evidence to a control, or unlinking it, also needs permission to edit controls, wherever you do it. Without that permission, the details panel shows no control picker and no cross, the forms that add evidence have no control field, and the edit form shows the linked controls but does not let you change them. A custom role that cannot view controls can still open this page, but the {{ui:evidence.filters.controlId}} filter and the control pickers offer no controls. In the details panel, the **{{ui:panels.linkedTasks.task}}** button needs the **{{ui:admin.resourceLabels.tasks}}** permission **{{ui:admin.roles.actions.create}}**.

## What it is for

Use the library to collect proof for your audits and keep it current. Add a piece of evidence once and link it to every control it supports. Have it reviewed, and give it a retention date so that it leaves the active set when it stops being valid. Approved evidence linked to controls is what an audit pack takes in.

## What you see

**Summary cards.** Four cards sit above the list: {{ui:evidence.list.kpiTotal}}, {{ui:evidence.list.kpiDraft}}, {{ui:evidence.list.kpiSubmitted}} and {{ui:evidence.list.kpiApproved}}. Click a status card to filter the list to that status, and click it again to drop the filter; {{ui:evidence.list.kpiTotal}} clears every filter. **{{ui:common.table.editKpiCards}}** on the toolbar adds four cards that filter by review currency: {{ui:evidence.filterEnums.freshness.current}}, {{ui:evidence.filterEnums.freshness.expiring}}, {{ui:evidence.filterEnums.freshness.expired}} and {{ui:evidence.filterEnums.freshness.needsReview}}. The cards count the workspace's active evidence, the same evidence the list shows by default, and they do not change with the search or the filters.

**The toolbar.**

- **{{ui:evidence.addEvidence}}** opens a menu: {{ui:evidence.list.createFileUpload}}, {{ui:evidence.list.createTextNote}}, {{ui:evidence.list.createLink}} and {{ui:evidence.list.createBulkImport}}. Only roles that can add evidence see it.
- **{{ui:common.ui.filter}}** holds the search and the filters. Its search box, **{{ui:evidence.list.searchPlaceholder}}**, filters as you type. It matches titles, note text, link addresses and file names. The filters are {{ui:evidence.filters.type}}, {{ui:evidence.filters.status}}, {{ui:evidence.filters.retention}}, {{ui:evidence.filters.freshness}}, {{ui:evidence.filters.controlId}}, {{ui:evidence.filters.folder}} and {{ui:evidence.filters.category}}. Each active filter shows as a pill beside the button.
- {{ui:evidence.filters.retention}} chooses which part of the library you see: {{ui:evidence.list.retentionActive}}, the default; {{ui:evidence.list.triageExpiring}}, evidence whose next review date, or failing that its retention date, falls in the next 30 days; or {{ui:evidence.list.retentionArchived}}, archived or expired evidence.
- **{{ui:evidence.list.viewList}}** and **{{ui:evidence.list.viewGallery}}** switch between the table and a grid of cards. **{{ui:common.table.toggleColumns}}**, in the list view only, chooses which columns are shown. The filters and the view are kept in the page address, so a filtered view can be bookmarked or shared.

**The table.** The newest evidence comes first. Click a heading to sort, and click a row to open its details.

| Column | What it shows |
| --- | --- |
| {{ui:evidence.evidenceTitle}} | The evidence's name. Hover a long name to read all of it |
| {{ui:evidence.type}} | The kind of file, such as PDF, image or spreadsheet, or Link or Text |
| {{ui:evidence.control}} | The first linked control's code, with +1, +2 and so on for more. Hover it to see them all |
| {{ui:evidence.colHeaders.category}} and {{ui:evidence.colHeaders.folder}} | The labels set when the evidence was added or edited, or a dash |
| {{ui:evidence.colHeaders.retention}} | {{ui:evidence.list.retentionActive}}, Expiring with the days left (within 30 days of the retention date), {{ui:evidence.list.retentionExpired}}, {{ui:evidence.list.retentionArchived}}, or {{ui:evidence.list.retentionNoPolicy}} when there is no retention date. The date sits under the badge, except on archived evidence |
| {{ui:evidence.colHeaders.freshness}} | {{ui:evidence.filterEnums.freshness.current}}, {{ui:evidence.filterEnums.freshness.expiring}}, {{ui:evidence.filterEnums.freshness.expired}} or {{ui:evidence.filterEnums.freshness.needsReview}}: the same groups the {{ui:evidence.filters.freshness}} filter and cards use. It is read from the next review date, or from the retention date when there is no review date: expired once that date has passed, expiring soon within 30 days of it. {{ui:evidence.statusLabels.NEEDS_REVIEW}} evidence always reads {{ui:evidence.filterEnums.freshness.needsReview}}, and evidence with neither date reads {{ui:evidence.filterEnums.freshness.current}} |
| {{ui:evidence.status}} | {{ui:evidence.statusLabels.DRAFT}}, {{ui:evidence.statusLabels.SUBMITTED}}, {{ui:evidence.statusLabels.APPROVED}}, {{ui:evidence.statusLabels.REJECTED}} or {{ui:evidence.statusLabels.NEEDS_REVIEW}} |
| {{ui:evidence.ownerLabel}} | The member who owns it, or the name typed on a text note |
| {{ui:evidence.colHeaders.actions}} | Icon buttons, described below |

The {{ui:evidence.colHeaders.actions}} column holds **{{ui:evidence.list.editEvidence}}**, **{{ui:evidence.list.archiveEvidence}}** (or **{{ui:evidence.list.unarchiveEvidence}}** on archived or expired evidence) and, on files you may download, **{{ui:evidence.list.downloadFile}}**. It also holds the review step that applies: **{{ui:evidence.submitForReview}}** on {{ui:evidence.statusLabels.DRAFT}} and {{ui:evidence.statusLabels.REJECTED}} evidence, **{{ui:evidence.list.reReview}}** on {{ui:evidence.statusLabels.NEEDS_REVIEW}} evidence, and, for Owners and Admins, **{{ui:evidence.approveEvidence}}** and **{{ui:evidence.rejectEvidence}}** on {{ui:evidence.statusLabels.SUBMITTED}} evidence. A file that was found to be infected shows **{{ui:evidence.scan.infected}}** in place of the download button and cannot be downloaded.

**The gallery.** One card per record, with its freshness, retention and status badges. On a file you may download, an image shows a thumbnail, a PDF card reads **{{ui:common.ui.openPdf}}** and opens in a new tab, and a download button sits on the card. Click a card to open its details. Roles that can edit evidence can also tick cards, and the selection bar offers only the actions your role can apply.

**The details panel.** It opens at the side of the page and shows, from top to bottom:

- The status. For a file, a preview of an image or PDF and a **{{ui:evidence.detail.download}}** button or, when you cannot download it, **{{ui:evidence.detail.downloadArchived}}** or **{{ui:evidence.detail.downloadNeedsControl}}**.
- The type, owner and category; the evidence's own **{{ui:evidence.detail.metaDescription}}**, when one was written; the task, risk or asset a file was uploaded from; the next review date; and the date of the last change. Evidence imported from SharePoint has a **{{ui:evidence.detail.viewInSharePoint}}** link.
- The controls the evidence is used by, or **{{ui:evidence.detail.noControlsLinked}}**.
- A note's text, under **{{ui:evidence.text.contentLabel}}**, or a link's address, under **{{ui:evidence.edit.addressLabel}}**. A link opens in a new tab only when its address is safe to follow. An address starting with javascript:, data:, vbscript: or file: is shown as plain text that cannot be clicked.
- **{{ui:evidence.detail.usedByLabel}}**, counting the controls, risks and assets it supports, and its **{{ui:evidence.detail.tagsLabel}}**.
- **{{ui:evidence.detail.fileMetaTitle}}**: the file's name, size and type, its **{{ui:evidence.detail.fileHash}}** fingerprint with a copy button, and its retention and expiry dates. For a file, **{{ui:evidence.detail.versionsLabel}}** follows, with a download button for each earlier version when you may download the file.
- **{{ui:evidence.detail.reviewHistoryTitle}}**: each submission, approval and rejection, who made it, when, and any reason given.
- The tasks linked to the evidence. Roles that can create tasks also get a **{{ui:panels.linkedTasks.task}}** button to raise one.

The footer holds the edit button and the review buttons that apply.

## What you can do

### Upload files

Choose **{{ui:evidence.addEvidence}}** › **{{ui:evidence.list.createFileUpload}}**. In the **{{ui:evidence.upload.title}}** form, drop files under **{{ui:evidence.upload.filesLabel}}** or click to browse. It accepts PDF, Word, Excel, CSV, text, JSON, ZIP and image files (JPG, PNG, GIF, WebP), of any size. A file larger than 25 MB goes to the **{{ui:uploads.title}}** list; see [Send a large file](#send-a-large-file). A screenshot is uploaded as an image file; there is no separate screenshot type.

The other fields are optional, and all but the title apply to every file: **{{ui:evidence.upload.titleLabel}}** (a single file only; several files are each named after their file), **{{ui:evidence.upload.retainLabel}}** (today or later), **{{ui:evidence.formFields.controlsLabel}}**, **{{ui:evidence.formFields.categoryLabel}}**, **{{ui:evidence.formFields.descriptionLabel}}** and **{{ui:evidence.upload.folderLabel}}**. The three fields every evidence form shares work the same way in each form:

- **{{ui:evidence.formFields.controlsLabel}}** takes every control the evidence supports. Pick as many as apply.
- **{{ui:evidence.formFields.categoryLabel}}** offers ten standard categories first: Policy or procedure, Configuration or screenshot, Log or report, Contract or agreement, Audit or assessment, Training record, Approval or sign-off, Certificate or attestation, Ticket or change record, and Other. Then come the categories the workspace's evidence already uses. To use a new one, type it into the search and choose it. Leave the field empty for no category.
- **{{ui:evidence.formFields.descriptionLabel}}** says what the evidence shows and why it supports its controls, in plain text of up to 2,000 characters.

Click **{{ui:evidence.upload.upload}}**; **{{ui:evidence.upload.stop}}** cancels the uploads still running. Each file becomes its own record, and the form closes once every file has uploaded or, for a large one, has started. When the workspace has SharePoint connected, **{{ui:evidence.upload.importSharePoint}}** picks files from there instead.

### Send a large file

A file larger than 25 MB is sent in the background. The **{{ui:uploads.title}}** list opens at the bottom of the page and stays there while you work on other pages. It shows how much has been sent, how fast, and about how long is left.

- **{{ui:uploads.action.pause}}** stops sending, and **{{ui:uploads.action.resume}}** goes on from the same place.
- If the connection drops, the list reads **{{ui:uploads.phase.waiting}}** You do not have to do anything; **{{ui:uploads.action.tryNow}}** does not wait for the next try.
- When everything has been sent, the list reads **{{ui:uploads.phase.finishing}}** The evidence appears in the table a little later, and the list then reads **{{ui:uploads.phase.saved}}**. A very large file takes several minutes to finish.
- **{{ui:uploads.action.cancel}}** stops the upload and deletes what was sent, after asking you.

Keep the page open while the file is being sent. If it was closed or reloaded, open Inflect again in the same browser: the list shows the file and reads **{{ui:uploads.phase.needs-file}}** Click **{{ui:uploads.action.chooseFile}}** and pick the same file. Its name, its size and the time it was last changed must match. Only what is missing is sent. An upload that receives nothing for 48 hours ends, and what was sent is deleted.

You can have at most 3 unfinished uploads at a time. A picture or a PDF larger than 25 MB is not shown in the details panel; download it to open it.

### Add a text note or a link

- **{{ui:evidence.list.createTextNote}}** opens **{{ui:evidence.text.title}}**. **{{ui:evidence.text.titleLabel}}** is required. **{{ui:evidence.formFields.controlsLabel}}**, **{{ui:evidence.text.ownerLabel}}**, **{{ui:evidence.formFields.categoryLabel}}**, **{{ui:evidence.text.folderLabel}}**, **{{ui:evidence.text.contentLabel}}** and **{{ui:evidence.formFields.descriptionLabel}}** are optional. The content is the note itself; the description says what it shows. The owner here is a name you type, not a member of the workspace. Click **{{ui:evidence.text.submit}}**. A note's text is always shown as plain text, so a web address typed into a note does not open as a link.
- **{{ui:evidence.list.createLink}}** opens **{{ui:evidence.linkModal.title}}**. **{{ui:evidence.linkModal.titleLabel}}** and **{{ui:evidence.linkModal.urlLabel}}** are required, and the address must be a full one, such as one starting with https://. **{{ui:evidence.formFields.controlsLabel}}**, **{{ui:evidence.formFields.categoryLabel}}**, **{{ui:evidence.linkModal.folderLabel}}** and **{{ui:evidence.formFields.descriptionLabel}}** are optional. Click **{{ui:evidence.linkModal.submit}}**. The address keeps any query string after the ? exactly as typed. Only spaces and characters such as < and > are encoded, which does not change where it points.

When you save any form on this page, markup such as HTML tags is removed from the text you typed: the title, note, description, category, folder, owner name and any rejection reason. A note's or a link's title made of nothing but markup is refused; an uploaded file is named after the file instead.

### Import a ZIP file

Choose **{{ui:evidence.list.createBulkImport}}**. In **{{ui:evidence.bulkImport.title}}**, drop one .zip file, of any size. If you want, choose a **{{ui:evidence.bulkImport.defaultControlLabel}}** and type a **{{ui:evidence.bulkImport.folderLabel}}** for every record it creates. Click **{{ui:evidence.bulkImport.startImport}}**. Each PDF, Office, image, text, CSV or JSON file in the archive becomes its own record; other files are left out. An archive inside the archive is not opened: import it on its own.

An archive larger than 25 MB is first sent in the background, as [Send a large file](#send-a-large-file) describes, and the form closes. When all of it has arrived, its import begins by itself.

Inflect unpacks the archive in the background, so you can close the form and the page. While an import is under way, a line above the table says so; click **{{ui:evidence.bulkImport.show}}** to open the form again. Under **{{ui:evidence.bulkImport.importsHeading}}** it lists all your imports that are not over and the last 20 that ended in the past two days, with how many files are done. Open **2 files left out** under an import to read which ones they were, up to 500 of them, and why.

An archive may hold up to 10,000 files, and up to 1 TB once unpacked. A larger one is refused before anything is added: split it. If there is no free space for its files, the import waits up to a day for it and then stops. You can have ten unfinished imports at a time. An import that stops on its way keeps the files it has already added, and says why it stopped. If you lose your right to upload evidence while it runs, it stops.

### Edit evidence or replace a file

Click **{{ui:evidence.list.editEvidence}}** on a row, or the pencil in the details panel. The **{{ui:evidence.edit.title}}** form holds **{{ui:evidence.edit.titleLabel}}**, a note's **{{ui:evidence.text.contentLabel}}** or a link's **{{ui:evidence.edit.addressLabel}}** (a file has neither), **{{ui:evidence.edit.tagsLabel}}** separated by commas, **{{ui:evidence.edit.ownerLabel}}**, **{{ui:evidence.formFields.categoryLabel}}**, the evidence's own **{{ui:evidence.formFields.descriptionLabel}}**, **{{ui:evidence.edit.controlsLabel}}**, **{{ui:evidence.edit.folderLabel}}** and **{{ui:evidence.edit.retentionLabel}}**. Click **{{ui:evidence.edit.save}}**.

- Closing the form with unsaved changes asks **{{ui:evidence.edit.discardTitle}}**: **{{ui:evidence.edit.discardConfirmLabel}}** closes it, **{{ui:evidence.edit.discardCancelLabel}}** returns to the form.
- Empty the **{{ui:evidence.text.contentLabel}}** box to clear a note's text. To clear the evidence's description, empty the **{{ui:evidence.formFields.descriptionLabel}}** box under **{{ui:evidence.formFields.categoryLabel}}**. A link's address cannot be cleared: **{{ui:evidence.edit.linkNeedsUrl}}** appears and the save button is greyed out. Clear the retention date to remove it.
- For a file, choose a new file under **{{ui:evidence.edit.replaceFileLabel}}**. It uploads at once. If you changed nothing else, the form closes; otherwise it stays open and reads **{{ui:evidence.edit.replacedKeepEditing}}**, so click **{{ui:evidence.edit.save}}** to keep the rest. The new file may be of any size; one larger than 25 MB replaces the current file when it has [arrived](#send-a-large-file). The record keeps its controls, retention and review history, and the earlier file stays under {{ui:evidence.detail.versionsLabel}}.

### Review evidence

1. An Owner, Admin or Editor clicks **{{ui:evidence.submitForReview}}** on the row, or **{{ui:evidence.detail.submitForReview}}** in the details panel, and the evidence becomes {{ui:evidence.statusLabels.SUBMITTED}}. Rejected evidence is sent again with **{{ui:evidence.detail.resubmit}}**, and {{ui:evidence.statusLabels.NEEDS_REVIEW}} evidence with **{{ui:evidence.list.reReview}}**.
2. An Owner or Admin who did not submit it clicks **{{ui:evidence.approveEvidence}}** or **{{ui:evidence.rejectEvidence}}**.
3. To reject, type a **{{ui:evidence.reject.reasonLabel}}** in the **{{ui:evidence.reject.title}}** dialog, then click **{{ui:evidence.reject.confirm}}**.

### Link evidence to controls

In the details panel, choose a control in **{{ui:evidence.detail.linkControlPlaceholder}}**, then click **{{ui:evidence.detail.linkControlButton}}**. To unlink one, click the cross beside it. For five seconds a message reads {{ui:evidence.detail.controlUnlinked}} and offers **{{ui:evidence.detail.undo}}**. The evidence stays in the library either way.

### Archive and unarchive

Click **{{ui:evidence.list.archiveEvidence}}** on a row, and it leaves the {{ui:evidence.list.retentionActive}} view. To bring it back, choose {{ui:evidence.list.retentionArchived}} under {{ui:evidence.filters.retention}} and click **{{ui:evidence.list.unarchiveEvidence}}**. Evidence archived because its retention date passed comes back too: unarchiving clears its expiry and the retention date that passed, so the nightly run does not archive it again. Set a new retention date afterwards if it needs one.

### Change many records at once

In the list view, tick up to 100 rows, choose an action from **{{ui:common.table.chooseAction}}** and click **{{ui:common.table.apply}}**:

- **{{ui:evidence.list.bulkApprove}}**, for Owners and Admins, approves only the {{ui:evidence.statusLabels.SUBMITTED}} evidence you did not submit yourself, and skips any that changed after you opened the list. A message says how many were approved and skipped.
- **{{ui:evidence.list.bulkAssign}}** gives them all one owner. Leave the owner empty to unassign them.
- **{{ui:evidence.list.bulkDelete}}**, for Owners and Admins, asks you to confirm, then removes them from the library. There is no undo.

### Download a file

Click **{{ui:evidence.list.downloadFile}}** on a row, the download button on a gallery card, or **{{ui:evidence.detail.download}}** in the details panel. When the same file is uploaded to several records, Inflect keeps one copy that they share, and it downloads through a record that is still live. Archiving or deleting one of those records does not block the others.

The file an access review of AI agents produces downloads only for that review's reviewer and for people who manage the agent register. Everyone else sees the record, and the details panel says why there is no download.

### Discuss the evidence

Open a record's details: its comments are at the bottom of the panel. Each comment starts a discussion, and the **{{ui:comments.reply}}** button under it adds a reply to that discussion. Anyone who can open the evidence reads the comments; Owners, Admins, Editors and Auditors write them. Commenting never lets you edit the evidence itself.

You can **{{ui:comments.edit}}** your own comment, which then shows **{{ui:comments.edited}}**, and **{{ui:comments.remove}}** it. Owners and Admins can remove anybody's. A removed comment reads **{{ui:comments.removed}}**, and its replies stay. You have a few seconds to **{{ui:comments.undo}}** a removal.

A new comment tells the evidence's owner in the notification bell; a reply also tells everyone who has already commented in that discussion. The notification names the item, never what was written.

## What happens next

- **New evidence** starts as {{ui:evidence.statusLabels.DRAFT}}. Nobody has reviewed it yet.
- **Approval and rejection** send a notification to the evidence's owner, when a member is set as owner. A rejection's notification carries the reason.
- **Changing approved evidence**, by editing its note or link address or replacing its file, sends it back to {{ui:evidence.statusLabels.SUBMITTED}}, and an Owner or Admin other than the person who changed it approves it. Other edits leave the approval in place.
- **Review dates.** Once a day, approved evidence whose next review date has passed becomes {{ui:evidence.statusLabels.NEEDS_REVIEW}}. This page has no field for the next review date; evidence that an integration collects automatically carries one.
- **Retention dates.** Once a day, evidence whose retention date has passed is archived and marked {{ui:evidence.list.retentionExpired}}. Evidence archived that way is deleted for good 365 days after it expired, unless you unarchive it or give it a retention date that has not passed. Evidence you archive yourself is kept.
- **Deleted evidence** leaves the library at once and is removed for good after 90 days. Until then an Owner or Admin can restore it through the Inflect API; this page has no restore button.
- **The audit log** records adding, editing, uploading, replacing, reviewing, archiving, linking, retention changes, deleting, downloading and previewing. An image or PDF shown in the details panel, or an image shown in the gallery, is recorded as a preview, not a download. **{{ui:common.ui.openPdf}}** on a gallery card is a download.
- **Audit packs** take in approved evidence that is linked to controls and is neither expired nor archived.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:evidence.noEvidence}}** | The workspace has no evidence | Add evidence, or ask an Owner, Admin or Editor |
| **{{ui:evidence.list.emptyActiveTitle}}** | All of the workspace's evidence is archived or expired | Click **{{ui:evidence.list.showArchived}}** |
| **{{ui:evidence.list.emptyFilterTitle}}**, **{{ui:evidence.list.emptyArchivedTitle}}** or **{{ui:evidence.list.emptyExpiringTitle}}** | Nothing matches the search, the filters or the retention view | Click **{{ui:evidence.list.clearFilters}}** |
| **{{ui:evidence.list.archivedNoticeTitle}}** above the list | You are looking at archived evidence, which should not go into active audit packs | Unarchive what you need |
| A banner saying only the first 5,000 results are shown | The view holds more evidence than the page loads at once | Narrow it with a filter or the search |
| A message when you submit, approve or reject evidence | The review was refused, and the message gives the reason: for example, you submitted the evidence yourself, it was reviewed already, it changed after you opened it, or a rejection has no reason. **{{ui:evidence.list.reviewFailed}}** means no reason came back | If you submitted it, ask another Owner or Admin. Otherwise reload the page to see the current status |
| A message after a bulk action, or **{{ui:evidence.list.bulkFailed}}** | A bulk action was refused, for example because more than 100 rows were selected. The message gives the reason when Inflect sends one | Follow the reason, or select fewer rows and try again |
| A red box in a form, with a reason | Nothing was saved. A file can be refused for its type or size, or because the same file was found to be infected before | Follow the reason given |
| **{{ui:evidence.upload.spProbeErrorTitle}}** | Inflect could not check the SharePoint connection, so its import is hidden | Reopen the form later, or ask an Admin to check the integration |
| **{{ui:evidence.edit.retentionFailed}}** | Your other changes were saved, but the retention date was not | Click **{{ui:evidence.edit.save}}** again |
| **{{ui:evidence.edit.updateFailed}}** or **{{ui:evidence.edit.replaceFailed}}** | The change was not saved | Reload the page and try again |
| A red message under the control picker in the details panel | The control was not linked, and the message gives the reason, for example that the control was not found. **{{ui:evidence.detail.linkControlFailed}}** means no reason came back | Follow the reason given, or reload the page and try again |
| A control you unlinked comes back in the details panel, with a message | The unlink did not go through, and the message says why | Follow the reason, or reload the page and try again |
| A red message in the details panel in place of the record | The record could not be loaded, for example because it was deleted | Close the panel and reload the page |
| **{{ui:evidence.detail.downloadArchived}}** or **{{ui:evidence.detail.downloadNeedsControl}}** in the details panel | The evidence is archived, or your role needs it linked to a control before you can download it | Unarchive it, or ask an Owner, Admin or Editor to link it to a control |

## Related

- [Attach evidence to a control](../../how-to/get-started/attach-evidence-to-a-control.md), step by step from the control's own page.
- [Build an audit pack](../../how-to/audits/build-an-audit-pack.md), which takes in approved evidence.
- [{{ui:controls.list.pageTitle}}](../govern/controls.md), whose Evidence column counts the evidence linked to each control.
