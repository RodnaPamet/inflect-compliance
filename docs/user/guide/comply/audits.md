---
route: /t/[tenantSlug]/audits
---

# {{ui:audits.title}}

The {{ui:audits.title}} page is where audits start. It lists the workspace's fieldwork audits in a table, opens each one with its checklist and the findings raised against it, and its **{{ui:common.ui.viewsMenu}}** menu leads to every other page of the audit lifecycle: cycles, readiness, evidence requests, auditors and the related registers.

## Where to find it

Open **{{ui:nav.audits}}** under **{{ui:nav.comply}}** in the sidebar. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.title}}**. A cycle's page opens it filtered to that cycle from **{{ui:audits.cycleDetail.viewInHub}}**. A finding's source in the [{{ui:findings.title}}](findings.md), and an audit's entry in the [{{ui:calendar.title}}](calendar.md), open this page with that audit already open over the list.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page, the table of audits, and an audit's checklist and findings | Every role: Owner, Admin, Editor, Reader, Auditor and AI admin |
| Create an audit | Owner, Admin, Editor |
| Edit an audit, while it is {{ui:audits.planned}} or {{ui:audits.inProgress}} | Owner, Admin, Editor |
| Move an audit forward or back a step, or cancel it | Owner, Admin, Editor |
| Record a checklist result, or raise a finding on the audit, while it is {{ui:audits.planned}} or {{ui:audits.inProgress}} | Owner, Admin, Editor, Auditor |
| Open the pages the **{{ui:common.ui.viewsMenu}}** menu lists | Every role, for the pages it shows them. Each page has its own rules for what you can change there |
| Comment, and reply in a discussion | Owner, Admin, Editor, Auditor |
| Edit or remove your own comment | Owner, Admin, Editor, Auditor |
| Remove anybody's comment | Owner, Admin |

The **{{ui:audits.newAudit}}** button, the status buttons, **{{ui:audits.detail.cancelAudit}}** and **{{ui:audits.editModal.trigger}}** appear only for Owners, Admins and Editors. The checklist result lists and **{{ui:audits.findingModal.trigger}}** also appear for Auditors, who record results and raise findings without changing the audit itself. Readers and AI admins see each audit read-only, with each checklist item's result shown as a badge. A {{ui:audits.completed}} or {{ui:audits.cancelled}} audit is read-only for everyone; see [Move an audit on](#move-an-audit-on).

If your workspace uses custom roles, creating, editing and moving an audit follow the built-in role your custom role is based on. Recording checklist results also follows the custom role's **{{ui:admin.roles.actions.fieldwork}}** permission, and raising a finding needs that permission and its permission to create findings.

## What it is for

Use the page to run internal audits: plan one against a framework, work through its checklist marking each item passed, failed or not applicable, and record what you find. A failed checklist item becomes a finding with a remediation task. From here you also reach the cycles and packs you prepare for an external auditor.

## What you see

**The header.** The page title and its description.

**The cards.** Four counts above the table: **{{ui:audits.list.kpi.total}}**, **{{ui:audits.planned}}**, **{{ui:audits.inProgress}}** and **{{ui:audits.completed}}**. Click a status card to list only the audits with that status, and click it again, or **{{ui:audits.list.kpi.total}}**, to list them all. The cards count the audits the other filters leave in the table, so with a cycle chosen they count that cycle's audits.

**The toolbar.** From left to right:

- **{{ui:audits.newAudit}}**, the button with a plus sign, opens the new-audit form. Shown only to Owners, Admins and Editors.
- The filter. Type in its search box to list the audits whose title contains what you type. Below it, filter by **{{ui:audits.list.filters.status}}**, **{{ui:audits.list.filters.framework}}** or **{{ui:audits.list.filters.cycle}}**. The framework filter lists the frameworks the workspace's audits are run against, and **{{ui:audits.list.filters.noFramework}}**; the cycle filter lists the workspace's audit cycles, and **{{ui:audits.list.filters.noCycle}}**. Each filter you set shows as a pill you can remove.
- **{{ui:common.ui.viewsMenu}}**, the menu of the other audit pages, in three groups:

| Group | Entry | Opens |
| --- | --- | --- |
| {{ui:audits.hub.lifecycleTitle}} | {{ui:audits.hub.cycles}} | The audit cycles: one per external audit against a framework, each with its evidence packs and a readiness score. See [Set up an audit cycle](../../how-to/audits/set-up-an-audit-cycle.md) and [Build an audit pack](../../how-to/audits/build-an-audit-pack.md) |
| | {{ui:audits.hub.readiness}} | The readiness overview: control coverage for each cycle, NIS2 self-assessment maturity and test readiness, side by side |
| | {{ui:audits.hub.evidenceRequests}} | Every evidence request you can see, across audits. See [{{ui:audits.evidenceRequests.title}}](audit-evidence-requests.md) |
| | {{ui:audits.hub.clientData}} | The client's files imported into an audit as data. Shown only in an audit firm's client workspaces. See [{{ui:auditDatasets.title}}](client-data.md) |
| | {{ui:audits.hub.workpaperReviews}} | The auditor agent's workpapers drawn for internal audit to review. It lists the reviews assigned to you; internal audit sees them all |
| | {{ui:audits.hub.workpapers}} | The auditor agent's workpapers. Shown only to Owners, Admins and Auditors |
| | {{ui:audits.hub.externalAuditors}} | Admin → External auditors, where External auditors are invited and their access is set. Shown only to people who can open it. See [External auditors](../admin/external-auditors.md) |
| | {{ui:audits.hub.dsarRegister}} | The register of data subject requests. Shown only to Auditors whose role can read it; Owners and Admins reach it from the admin console |
| {{ui:audits.hub.assessments}} | {{ui:audits.nav.nis2Gap}} | The NIS2 gap self-assessment. Shown only while NIS2 is in use: a NIS2 gap assessment has been run, or a control is mapped to a NIS2 requirement |
| | {{ui:audits.nav.businessContinuity}} | The business impact analyses |
| {{ui:audits.hub.related}} | {{ui:audits.nav.frameworks}} | The [{{ui:frameworks.list.heading}}](../govern/frameworks.md) page |
| | {{ui:audits.nav.scans}} | The {{ui:nav.securityTesting}} page |
| | {{ui:audits.findingsTab}} | The [{{ui:findings.title}}](findings.md) |
| | {{ui:audits.nav.incidents}} | The incidents register |

The entries under **{{ui:audits.hub.related}}** are separate pages, listed here because their records feed the audit.

- The column picker, which shows, hides and reorders the table's columns. **{{ui:audits.list.col.created}}** is hidden until you show it.

**The table.** Newest first. Each row shows the audit's **{{ui:audits.list.col.title}}**, its **{{ui:audits.list.col.status}}**, {{ui:audits.planned}}, {{ui:audits.inProgress}}, {{ui:audits.completed}} or {{ui:audits.cancelled}}, its **{{ui:audits.list.col.framework}}**, its **{{ui:audits.list.col.cycle}}**, which opens the cycle's page, the date it is **{{ui:audits.list.col.schedule}}**, and how many **{{ui:audits.list.col.checklist}}** items and **{{ui:audits.list.col.findings}}** it has. Click a row to open the audit.

**The audit.** It opens in a panel over the table; close it to go back to the list, with your filters as you left them. An open audit shows:

- Its title, its status and, for Owners, Admins and Editors, the buttons that change its status and **{{ui:audits.editModal.trigger}}**.
- Its scope, when one was written.
- Its **{{ui:audits.auditors}}**, when any were entered.
- **{{ui:audits.checklist}}**, with the number of items. Each item shows its text and a badge with its result, {{ui:audits.notTested}}, {{ui:audits.pass}}, {{ui:audits.fail}} or {{ui:audits.notApplicable}}. Owners, Admins, Editors and Auditors also get a result list beside each item. An item's note, when it has one, is shown under its text.
- **{{ui:audits.hub.evidenceRequests}}**, with the number still open and the first few requests, each opening its own page. **{{ui:audits.evidenceRequests.panel.viewAll}}** lists all of the audit's requests, and people doing audit fieldwork get **{{ui:audits.evidenceRequests.panel.new}}** to ask for evidence while the audit is not completed or cancelled. See [{{ui:audits.evidenceRequests.title}}](audit-evidence-requests.md).
- **{{ui:audits.findingsTab}}**, with the number of findings and, for Owners, Admins, Editors and Auditors, the **{{ui:audits.findingModal.trigger}}** button. A finding raised here is also reviewed by the audit team, one member preparing it and another reviewing it, from its panel in the [{{ui:findings.title}}](findings.md#review-a-finding-raised-in-an-audit). Each finding shows its title, which opens it in the [{{ui:findings.title}}](findings.md), and its severity, such as **{{ui:audits.findingModal.severityOptions.HIGH}}**, in the register's colours.

Under its scope, the panel names the audit's **{{ui:audits.newModal.framework}}**, its **{{ui:audits.newModal.cycle}}** and its **{{ui:audits.editModal.labelSchedule}}**, when it has them. Its departments and criteria are in the **{{ui:audits.editModal.trigger}}** form.

## What you can do

### Create an audit

Click the **{{ui:audits.newAudit}}** button. The form asks for an **{{ui:audits.auditTitle}}**, which is required, and optionally a **{{ui:audits.newModal.framework}}**, the **{{ui:audits.auditors}}**, an **{{ui:audits.newModal.cycle}}** and the **{{ui:audits.scope}}**. The framework list offers every framework Inflect carries, whether or not the workspace uses it, and starts on **{{ui:audits.newModal.noFramework}}**. The cycle list starts on **{{ui:audits.newModal.noCycle}}**, or on the cycle you filtered the list to, and names each cycle's framework. Click **{{ui:audits.createAudit}}**.

The audit starts as {{ui:audits.planned}} and opens over the list, with its checklist already written:

- With a framework, one item per requirement of the framework, up to 100, each asking you to verify that requirement's implementation and evidence.
- Without one, or for a framework with no requirements, one item for each of up to 15 of the workspace's controls.

The page cannot add, reword or remove checklist items. If you close the form after typing, it asks **{{ui:audits.newModal.discardTitle}}** Click **{{ui:audits.newModal.discardConfirmLabel}}** to close it, or **{{ui:audits.newModal.discardCancelLabel}}** to go back to what you typed.

### Record checklist results

Choose a result in the list beside each item, {{ui:audits.notTested}}, {{ui:audits.pass}}, {{ui:audits.fail}} or {{ui:audits.notApplicable}}, and the message **{{ui:audits.detail.checklistSaved}}** confirms it. Changing the result keeps the item's note. Choose {{ui:audits.notApplicable}} for an item that does not apply to this audit; it raises nothing.

When an item moves to {{ui:audits.fail}} from any other result, Inflect also raises a finding on the audit, a {{ui:findings.nonconformity}} of {{ui:findings.medium}} severity titled with the item's text, and a remediation task for it. The task is not assigned to anyone, whoever recorded the result, so the workspace decides who remediates. Setting the item back and failing it again does not raise a second one.

### Move an audit on

The buttons under the audit's title depend on its status:

| Status | Buttons |
| --- | --- |
| {{ui:audits.planned}} | **{{ui:audits.inProgress}}** and **{{ui:audits.detail.cancelAudit}}** |
| {{ui:audits.inProgress}} | **{{ui:audits.completed}}**, **{{ui:audits.detail.backToPlanned}}** and **{{ui:audits.detail.cancelAudit}}** |
| {{ui:audits.completed}} | **{{ui:audits.detail.backToInProgress}}** |
| {{ui:audits.cancelled}} | None |

Click one, and a message confirms the new status. Use a back button to correct an audit that was moved on by mistake.

**{{ui:audits.detail.cancelAudit}}** first asks **{{ui:audits.detail.cancelConfirm.title}}** Click **{{ui:audits.detail.cancelConfirm.confirm}}** to mark the audit {{ui:audits.cancelled}}, or **{{ui:audits.detail.cancelConfirm.keep}}** to leave it as it is. Its checklist results and findings are kept. The page cannot reopen a cancelled audit. If the change is refused, the question stays open and a message says why.

A {{ui:audits.completed}} or {{ui:audits.cancelled}} audit is read-only. It offers no **{{ui:audits.editModal.trigger}}**, no result lists and no **{{ui:audits.findingModal.trigger}}**, and a notice says why. To change a completed audit, click **{{ui:audits.detail.backToInProgress}}** first. A cancelled audit cannot be changed at all.

### Edit an audit

Click **{{ui:audits.editModal.trigger}}**. The **{{ui:audits.editModal.title}}** form holds the {{ui:audits.editModal.labelTitle}}, {{ui:audits.newModal.framework}}, {{ui:audits.editModal.labelSchedule}}, {{ui:audits.newModal.cycle}}, {{ui:audits.auditors}}, {{ui:audits.editModal.labelDepartments}}, {{ui:audits.editModal.labelScope}} and {{ui:audits.editModal.labelCriteria}}. Click **{{ui:audits.editModal.save}}**. Emptying {{ui:audits.auditors}} removes the auditors. A new framework does not change the checklist.

### Raise a finding

Click **{{ui:audits.findingModal.trigger}}** in the audit's findings. The **{{ui:audits.findingModal.title}}** form asks for a {{ui:audits.findingModal.labelTitle}} and a {{ui:audits.findingModal.labelDescription}}, both required, a {{ui:audits.findingModal.labelType}}, starting on {{ui:audits.findingModal.typeOptions.NONCONFORMITY}}, and a {{ui:audits.findingModal.labelSeverity}}, starting on {{ui:audits.findingModal.severityOptions.MEDIUM}}. Click **{{ui:audits.findingModal.submit}}**. The finding joins the audit's list.

### Discuss the checklist item

Click the **{{ui:comments.heading}}** button on a checklist item to open its comments over the audit; the button counts its discussions. Each comment starts a discussion, and the **{{ui:comments.reply}}** button under it adds a reply to that discussion. Anyone who can open the checklist item reads the comments; Owners, Admins, Editors and Auditors write them. Commenting never lets you edit the checklist item itself.

You can **{{ui:comments.edit}}** your own comment, which then shows **{{ui:comments.edited}}**, and **{{ui:comments.remove}}** it. Owners and Admins can remove anybody's. A removed comment reads **{{ui:comments.removed}}**, and its replies stay. You have a few seconds to **{{ui:comments.undo}}** a removal.

A checklist item has no owner, so a new comment tells nobody; a reply tells everyone who has already commented in that discussion, in the notification bell. The notification names the item, never what was written.

## What happens next

- Creating and editing an audit, its status changes and checklist results are recorded in the workspace's audit log, naming who made them.
- A finding raised here, by hand or by a failed item, appears in the {{ui:findings.title}} with this audit as its source, or the audit's cycle when it has one. It counts under **{{ui:dashboard.openFindings}}** on the dashboard until it is closed.
- While open, the findings of a fieldwork audit attached to a cycle lower that cycle's readiness score.
- A failed item's remediation task appears in {{ui:nav.tasks}}. Resolving or closing that task closes the finding.
- Cancelling an audit does not close its findings or their remediation tasks. They go on counting as above until they are closed.
- The page cannot delete an audit.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:audits.hub.emptyTitle}}** | The workspace has no audits. For Readers, Auditors and AI admins the message adds **{{ui:audits.hub.emptyDescReadOnly}}**. Below it, **{{ui:audits.hub.startTitle}}** sets out six numbered steps: steps 1 to 4, **{{ui:audits.hub.step1Title}}**, **{{ui:audits.hub.step2Title}}**, **{{ui:audits.hub.step3Title}}** and **{{ui:audits.hub.step4Title}}**, open the cycles; step 5, **{{ui:audits.hub.step5Title}}**, opens the {{ui:findings.title}}, and step 6, **{{ui:audits.hub.step6Title}}**, opens {{ui:nav.tasks}} | Owners, Admins and Editors click **{{ui:audits.newAudit}}** in the message. Others ask one of them |
| **{{ui:audits.list.emptyFilteredTitle}}** | No audit matches the search, the cards or the filters | Click **{{ui:audits.list.clearFilters}}** |
| **{{ui:audits.detail.loadError}}** | The audit did not open | Click its row again |
| **{{ui:audits.newModal.cycleNotFound}}** | The chosen cycle no longer exists | Choose another cycle, or {{ui:audits.newModal.noCycle}} |
| **{{ui:audits.newModal.createFailed}}** | The audit was not created | Try again |
| **{{ui:audits.detail.statusError}}**, or the reason the server gave | The status did not change, and the old one is shown again | Follow the reason given, then try again |
| **{{ui:audits.detail.checklistError}}**, or the reason the server gave | The result was not saved | Follow the reason given, or reload the page and try again |
| **{{ui:audits.editModal.saveFailed}}**, or the reason the server gave | The changes were not saved, and the form stays open | Follow the reason given, then try again |
| **{{ui:audits.findingModal.createFailed}}**, or the reason the server gave | The finding was not created | Follow the reason given, then try again |
| **{{ui:audits.detail.readOnlyCompleted}}** | The audit is completed, so it is read-only. As a message after a change, somebody completed it while you had it open | Click **{{ui:audits.detail.backToInProgress}}**, then make the change |
| **{{ui:audits.detail.readOnlyCancelled}}** | The audit is cancelled, so it is read-only. As a message after a change, somebody cancelled it while you had it open | Nothing; a cancelled audit cannot be changed |
| A banner saying only the first 5,000 results are shown | The workspace has more than 5,000 audits. While the workspace has cycles and none is chosen in the filter, the banner adds **{{ui:audits.hub.truncatedHint}}** | Filter by cycle to narrow the list |

## Related

- [Set up an audit cycle](../../how-to/audits/set-up-an-audit-cycle.md), which also adds a fieldwork audit to a cycle.
- [Build an audit pack](../../how-to/audits/build-an-audit-pack.md) and [Share an audit pack](../../how-to/audits/share-an-audit-pack.md).
- [{{ui:audits.evidenceRequests.title}}](audit-evidence-requests.md), what the auditors have asked for.
- [{{ui:findings.title}}](findings.md), the register of every finding.
- [{{ui:frameworks.list.heading}}](../govern/frameworks.md), the standards an audit is run against.
- [{{ui:tasks.list.srTitle}}](tasks.md), where remediation tasks are worked.
