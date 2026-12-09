---
route: /t/[tenantSlug]/findings
---

# {{ui:findings.title}}

The {{ui:findings.title}} lists every finding in the workspace: the nonconformities, observations and opportunities raised in audits and assessments. It shows each finding's severity, type, the control it concerns, where it came from, who owns it and how far it has got towards closure.

## Where to find it

The register has no entry in the sidebar. Open it from any of these:

- **{{ui:nav.audits}}** under **{{ui:nav.comply}}** in the sidebar opens the {{ui:audits.title}} page. Open the **{{ui:common.ui.viewsMenu}}** menu and click **{{ui:audits.findingsTab}}** under **{{ui:audits.hub.related}}**. While the workspace has no audits, step 5 of **{{ui:audits.hub.startTitle}}**, **{{ui:audits.hub.step5Title}}**, opens it too.
- On the dashboard, the arrow in the top-right corner of the **{{ui:dashboard.openFindings}}** card. The register opens filtered to findings that are not closed.
- On a task raised by a finding, the finding's title under **{{ui:tasks.source.heading}}**.
- On {{ui:nav.calendar}}, a finding's due date. The register opens with that finding's panel open.

The breadcrumb reads **{{ui:findings.list.crumbDashboard}}** › **{{ui:findings.title}}**. When you arrive from another page, a back link to it sits above the breadcrumb.

## Who can use it

| Action | Roles |
| --- | --- |
| View the register | Every role: Owner, Admin, Editor, Reader, Auditor and AI admin |
| Open a finding's panel and read every field | Every role |
| Create a finding | Owner, Admin, Editor, Auditor |
| Edit a finding | Owner, Admin, Editor |
| Move a finding to its next status | Owner, Admin, Editor |
| Prepare a finding raised in an audit for review, or review one somebody else prepared | Owner, Admin, Editor, Auditor |
| Change the text of a finding you raised, before it is prepared | Auditor (Owners, Admins and Editors use **{{ui:findings.detail.edit}}**) |
| Comment, and reply in a discussion | Owner, Admin, Editor, Auditor |
| Edit or remove your own comment | Owner, Admin, Editor, Auditor |
| Remove anybody's comment | Owner, Admin |

Readers and AI admins see no **{{ui:findings.newFinding}}** button, no {{ui:common.actions}} column and no **{{ui:findings.detail.edit}}** button. Auditors see **{{ui:findings.newFinding}}** but not the other two: an Auditor describes a finding and leaves its assignee and due date to the workspace, so its form has neither field.

If your workspace uses custom roles, the role's own **{{ui:admin.resourceLabels.findings}}** permissions decide: **{{ui:admin.roles.actions.view}}** to open the register, **{{ui:admin.roles.actions.create}}** to create a finding, and **{{ui:admin.roles.actions.edit}}** to edit one or move its status. Changing also needs a base role that can make changes: Owner, Admin or Editor. Creating needs that, or the role's **{{ui:admin.roles.actions.fieldwork}}** permission, which is how an Auditor-based role creates findings; such a role cannot set a finding's assignee or due date. A role without view sees **{{ui:findings.accessTitle}}** instead of the register.

## What it is for

Use the register to follow every finding to closure, whichever audit raised it: see what is open, what is waiting for verification and who owns it, and record findings that came from outside a fieldwork audit.

## What you see

**The header.** The title, its description and the **{{ui:findings.newFinding}}** button with a plus sign.

**The filter.** **{{ui:common.ui.filter}}** above the table filters the register by {{ui:findings.status}}; you can pick more than one. The filter is kept in the page's address, so a link to a filtered register opens filtered.

**The table.** Newest findings first. **{{ui:common.table.toggleColumns}}** above the table chooses which columns are shown, and your browser remembers the choice. The table has no search or sorting, and a long list loads more rows as you scroll.

| Column | What it shows |
| --- | --- |
| {{ui:findings.findingTitle}} | The finding's title |
| {{ui:findings.severity}} | {{ui:findings.low}}, {{ui:findings.medium}}, {{ui:findings.high}} or {{ui:findings.critical}} |
| {{ui:findings.type}} | {{ui:findings.nonconformity}}, {{ui:findings.observation}} or {{ui:findings.opportunity}} |
| {{ui:findings.colHeaders.control}} | The control the finding is raised against, by its code or name. Click it to open the control. A dash means none |
| {{ui:findings.colHeaders.source}} | Where the finding came from: the audit cycle, which opens the cycle; the audit, which opens it on the {{ui:audits.title}} page; or **{{ui:findings.adHoc}}** for a finding raised on this page with no audit |
| {{ui:findings.owner}} | The member it is assigned to. An older finding may show a name typed in by hand. A dash means nobody |
| {{ui:findings.status}} | {{ui:findings.open}}, {{ui:findings.inProgress}}, {{ui:findings.readyForVerification}} or {{ui:findings.closed}} |
| {{ui:findings.review.colReview}} | For a finding raised in an audit, where its audit review stands: {{ui:findings.review.state.DRAFT}}, {{ui:findings.review.state.PREPARED}} or {{ui:findings.review.state.REVIEWED}}. A dash means the finding is not reviewed this way |
| {{ui:common.actions}} | The button that moves the finding to its next status. Shown only to roles that can change findings |

**The finding's panel.** Click a row to open the finding in a panel at the side, over the register. The page's address then names the finding, so you can share a link to it. The panel shows the finding's severity and status, then its {{ui:findings.create.labelType}}, {{ui:findings.create.labelAssignee}}, {{ui:findings.create.labelDueDate}}, {{ui:findings.create.labelOriginatingAudit}}, {{ui:findings.create.labelDescription}}, {{ui:findings.create.labelLinkedControl}}, {{ui:findings.create.labelCompensatingControl}}, {{ui:findings.detail.labelRisks}} and {{ui:findings.create.labelAnalysis}}. Close the panel to return to the register as you left it.

## What you can do

### Create a finding

Click **{{ui:findings.newFinding}}**. The **{{ui:findings.create.title}}** dialog has three parts:

- **{{ui:findings.create.sectionDetails}}**: a **{{ui:findings.create.labelTitle}}** and a **{{ui:findings.create.labelDescription}}**, both required; a **{{ui:findings.create.labelType}}**, starting on {{ui:findings.typeOptions.OBSERVATION}}; a **{{ui:findings.create.labelSeverity}}**, starting on {{ui:findings.severityOptions.MEDIUM}}; an **{{ui:findings.create.labelAssignee}}**, chosen from the workspace's members and starting on {{ui:findings.create.placeholderUnassigned}}; a **{{ui:findings.create.labelDueDate}}**, today or later; and an **{{ui:findings.create.labelOriginatingAudit}}**, the audit the finding was raised during. The audit must still be open: a finding cannot be added to a completed or cancelled audit.
- **{{ui:findings.create.sectionControlsRisks}}**: a **{{ui:findings.create.labelLinkedControl}}**, the control the finding is raised against, and a **{{ui:findings.create.labelCompensatingControl}}**, one that mitigates it. Below them, tick the risks the finding implicates. The box above the list, **{{ui:findings.create.searchRisks}}**, narrows it by title or reference.
- **{{ui:findings.create.sectionAnalysis}}**: **{{ui:findings.create.labelAnalysis}}**, free text for investigation notes.

Click **{{ui:findings.create.submit}}**. It stays greyed out until the title and description are filled in. The finding is added at the top of the table as {{ui:findings.open}}, and it appears in a filtered register too when its status matches the filter.

### Edit a finding

Open the finding's panel and click **{{ui:findings.detail.edit}}**. The **{{ui:findings.detail.editTitle}}** form has the same fields as the create dialog, apart from the originating audit, which is shown but cannot be changed. You can clear the due date and the analysis. Click **{{ui:findings.detail.save}}**; **{{ui:findings.detail.saved}}** confirms it and the panel shows the finding as saved. Only the fields you changed are sent. The status is changed from the register, not here, and a finding cannot be deleted.

### Move a finding towards closure

Each finding that is not closed has one button in the {{ui:common.actions}} column, naming the next status:

1. An {{ui:findings.open}} finding shows **{{ui:findings.inProgress}}**.
2. An {{ui:findings.inProgress}} finding shows **{{ui:findings.readyForVerification}}**.
3. A finding that is {{ui:findings.readyForVerification}} shows **{{ui:findings.closed}}**.

Click it, and the status changes at once. If the change is refused, the status flips back and a message gives the reason. The register cannot move a finding back a step or reopen a closed one.

### Review a finding raised in an audit

A finding raised in an audit, by hand or by a failed checklist item, is also reviewed by the audit team, separately from its status. Its panel shows **{{ui:findings.review.heading}}**, with where the review stands, who prepared and who reviewed it, and the reviewer's notes.

1. The finding starts as **{{ui:findings.review.state.DRAFT}}**. Whoever raised it can still change its title, description, type and severity: an Auditor with **{{ui:findings.review.editText}}**, others with **{{ui:findings.detail.edit}}**.
2. When it is ready, click **{{ui:findings.review.prepare}}**. It becomes **{{ui:findings.review.state.PREPARED}}**, and its title, description, type and severity can no longer be changed, by anyone.
3. Another member reviews it. The person who prepared it, and the person it is assigned to, cannot. Click **{{ui:findings.review.approve}}** to mark it **{{ui:findings.review.state.REVIEWED}}**, or **{{ui:findings.review.return}}** to send it back to Draft. Returning needs notes saying what to change, and the preparer sees them.

The review never changes the finding's status, and the status never changes the review.

When the next audit cycle is created for the same framework, every **{{ui:findings.review.state.REVIEWED}}** finding is copied into it as an open finding at **{{ui:findings.review.state.DRAFT}}**, so the next audit starts from it. The copy's panel shows **{{ui:findings.review.carriedForwardFrom}}**, linking to the original, which stays in its cycle as reviewed. The copy takes the title, description, type, severity, control and risks, but not the assignee, due date, root cause or corrective action.

### Discuss the finding

Open a finding's panel: its comments are at the bottom. Each comment starts a discussion, and the **{{ui:comments.reply}}** button under it adds a reply to that discussion. Anyone who can open the finding reads the comments; Owners, Admins, Editors and Auditors write them. Commenting never lets you edit the finding itself.

You can **{{ui:comments.edit}}** your own comment, which then shows **{{ui:comments.edited}}**, and **{{ui:comments.remove}}** it. Owners and Admins can remove anybody's. A removed comment reads **{{ui:comments.removed}}**, and its replies stay. You have a few seconds to **{{ui:comments.undo}}** a removal.

A new comment tells the finding's assignee and the person who raised it in the notification bell; a reply also tells everyone who has already commented in that discussion. The notification names the item, never what was written.

## What happens next

- Creating a finding, every edit and every status change are recorded in the workspace's audit log, naming who made them. Closing a finding also records who closed it and when.
- A finding counts under **{{ui:dashboard.openFindings}}** on the dashboard until it is closed. Closed findings stay in the register.
- While open, a finding raised on a fieldwork audit that belongs to an audit cycle lowers that cycle's readiness score.
- A finding raised by a failed checklist item, or from an auditor's message on a shared audit pack, comes with a remediation task. Resolving or closing that task closes the finding. A finding created on this page comes with no task.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:findings.noFindings}}** | The workspace has no findings | Click **{{ui:findings.newFinding}}**, if your role can create findings |
| **{{ui:findings.list.emptyMatchTitle}}** | No finding has the status you filtered on | Pick another status, or click **{{ui:findings.list.clearFilters}}** |
| An error in the create dialog or the edit form | The finding was refused, for example because the assignee, a control or a risk is no longer valid. The message gives the reason | Correct your choice and try again |
| A message that the audit is completed or cancelled, in the create dialog | The {{ui:findings.create.labelOriginatingAudit}} you chose is closed, so no finding can be added to it | Choose another audit or none. To add it to a completed audit, move that audit back to in progress first |
| **Failed to create finding** or **Failed to save finding** followed by a number in brackets | Inflect answered with an error and gave no reason | Try again |
| A status that flips back after you click, with a message | The change was refused or did not go through; the message gives the reason, or reads **{{ui:findings.statusUpdateFailed}}** | Try again, or act on the reason |
| **{{ui:findings.detail.errorTitle}}** in the panel | The finding could not be loaded, for example because it no longer exists or the link is wrong | Close the panel and open the finding from the register |
| **{{ui:findings.create.risksToLinkEmpty}}** in the dialog | The workspace has no risks, or none matches the search | Clear the search, or create the finding without risks |
| A banner saying only the first 5,000 results are shown | More than 5,000 findings match | Filter by status to narrow the list |

## Related

- [{{ui:audits.title}}](audits.md), where fieldwork audits raise findings from their checklists.
- [Share an audit pack](../../how-to/audits/share-an-audit-pack.md), which turns an external auditor's message into a finding.
- [{{ui:tasks.list.srTitle}}](tasks.md), where remediation tasks are worked.
- [{{ui:controls.list.pageTitle}}](../govern/controls.md) and [{{ui:risks.title}}](../govern/risks.md), for the controls and risks a finding names.
