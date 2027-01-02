---
route: /t/[tenantSlug]/admin/modules
---

# {{ui:admin.modules.heading}}

On the {{ui:admin.modules.heading}} page an Owner turns the process canvas on or off for this workspace, and takes away the records of the modules the workspace uses.

The other modules, {{ui:modules.names.CRM}}, {{ui:modules.names.ERP}} and {{ui:modules.names.PM}}, are not switched on here. Whoever runs your Inflect installation gives them to your organization and its workspaces. An organization Owner or Admin can switch one off for a workspace, on the organization's [{{ui:org.nav.modules}}](../organization/modules.md) page.

## Where to find it

Click **{{ui:nav.admin}}** at the bottom of the sidebar. Under {{ui:admin.section.organization}}, click **{{ui:admin.nav.modules}}**.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page, turn the process canvas on or off, and export a module's records | Owner |
| Switch {{ui:modules.names.CRM}}, {{ui:modules.names.ERP}} or {{ui:modules.names.PM}} off for a workspace, or on again | Owner or Admin of the organization, on the organization's **{{ui:org.nav.modules}}** page |

The {{ui:admin.nav.modules}} button on the {{ui:admin.title}} page is shown to Owners only. An Admin who opens the page's address sees **{{ui:admin.modules.forbidden}}** Editors, Readers, Auditors and AI admins see **{{ui:admin.forbidden.title}}**.

## What it is for

{{ui:admin.modules.intro}}

## What you see

**{{ui:admin.modules.processCanvas.name}}.** A card with an **{{ui:admin.modules.on}}** or **{{ui:admin.modules.off}}** badge and a **{{ui:admin.modules.turnOn}}** or **{{ui:admin.modules.turnOff}}** button. {{ui:admin.modules.processCanvas.description}} It is off until an Owner turns it on.

**{{ui:admin.modules.records.title}}.** {{ui:admin.modules.records.description}} The section is there only while a module of this workspace has records to take away, or had them until its exit window closed. After a module's plan has ended, a line says until which day you can take the records away.

## What you can do

**Turn the process canvas on or off.** Click **{{ui:admin.modules.turnOn}}** or **{{ui:admin.modules.turnOff}}**. The change is saved at once and applies to everyone in the workspace.

- **On.** **{{ui:nav.processes}}** appears under **{{ui:nav.manage}}** in the sidebar, for everyone in the workspace.
- **Off.** The sidebar entry goes, and the process page reports that it was not found. Nothing is deleted: the processes, their steps and the controls placed on them are kept, and reappear unchanged when the module is turned back on.

If the change fails, **{{ui:admin.modules.saveFailedHeading}}** appears with the reason the server gave, and the module stays as it was.

**Take a module's records away.** Under **{{ui:admin.modules.records.title}}**, click the kind of record you want. A module with many kinds, such as {{ui:modules.names.PM}} or {{ui:modules.names.ERP}}, has a list instead: choose a kind, or **{{ui:admin.modules.records.everything}}**, and click **{{ui:admin.modules.records.download}}**. Many records take a while: about an hour for a million of one kind, and longer for everything together. Keep the page open until it says that everything is in the file, then look in your browser's downloads that the file was saved. If the connection breaks off, the page asks again, for up to five minutes. The records are read one page after the other: while people still work in the module, a change made meanwhile may be in the file or not. The file says when it was begun (`exportedAt`) and when the last records were read (`readUntil`).

**Take payroll, bank, treasury and medical records away.** No role shows these records of {{ui:modules.names.ERP}}, an Owner's included. The kinds you cannot take away yet are named under **{{ui:admin.modules.records.withheldTitle}}**, each with the access it needs. The entries on the accounts of pay come with {{ui:admin.modules.records.kind.payroll}} and not with {{ui:admin.modules.records.kind.books}}, and so does the monthly SAF-T file, which holds every entry. Click **{{ui:admin.modules.records.withheldChange}}**, tick what you need and click **{{ui:admin.members.save}}**. This works until the exit window closes, also when {{ui:modules.names.ERP}} itself is closed. Each change is recorded in the audit log. Click the same button afterwards to take the access back. It stays there for as long as you hold such access, also once the exit window has closed or the module was taken from the organization.

**Take a module's files away.** The records name the files attached to them and do not hold them. For {{ui:modules.names.PM}}, and for the suppliers' bills and the approved audit exports of {{ui:modules.names.ERP}}, click **{{ui:admin.modules.records.filesShow}}** and then **{{ui:admin.modules.records.download}}** beside each file you want to keep. **{{ui:admin.modules.records.filesMore}}** adds the next files to the list. This works for as long as the records can be taken away, also when the module's own pages are closed. A file that is still being checked for malware, or was held after the check, has no download.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:admin.modules.forbidden}}** | You are not an Owner | Ask an Owner |
| **{{ui:admin.modules.loadFailed}}** | The module settings did not load | Click **{{ui:common.error.tryAgain}}** |
| **{{ui:admin.modules.saveFailedHeading}}** | The change did not save | Try again; do not assume it applied |
| **{{ui:admin.modules.records.filesFailedHeading}}** | The list of a module's files did not load, or its records can no longer be taken away | Read the reason shown, and click **{{ui:admin.modules.records.retry}}** |

## Related

- [{{ui:admin.nav.aiFeatures}}](ai-features.md), the other switches for what the workspace has.
- [{{ui:nav.processes}}](../manage/processes.md), the pages the process canvas shows and hides.
- [{{ui:admin.members.title}}](members.md), where each person's role in {{ui:modules.names.PM}} is set.
- [{{ui:org.modules.heading}}](../organization/modules.md), where the organization gives seats and decides which workspace uses which module.
