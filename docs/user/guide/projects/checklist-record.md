---
route: /t/[tenantSlug]/pm/checklists/records/[recordId]
---

# One checklist record

Here somebody goes through a checklist. The page is made for a phone as well as for a desk: one column, with large buttons for the results.

## Where to find it

On the [{{ui:modules.pm.checklists.records.title}}](checklist-records.md) page, click a record. A record tied to a work item is also on that item's {{ui:modules.pm.workItems.detail.tabs.overview}} tab.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read it, and download the PDF once it is completed | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Record results, add evidence, complete it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Name another signer, cancel it, move it to a newer version | Whoever started it, {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Sign a section | The person named for it, and nobody else |

Results and signatures are given by signed-in people only.

## What you see

**At the top:** the project, the checklist's version, who started it, and how many checks have a result.

**The sections,** in order. A section that follows an unsigned one is closed until its signature is given. Each check shows its guidance, its rules, its result and who recorded it.

**What is missing.** Until the record can be completed, a list says what it lacks.

## What you can do

- **Record a result.** Click **{{ui:modules.pm.checklists.record.value.PASSED}}**, **{{ui:modules.pm.checklists.record.value.FAILED}}** or, where it is allowed, **{{ui:modules.pm.checklists.record.value.NOT_APPLICABLE}}**. It is saved at once.
- **Say more.** Click **{{ui:modules.pm.checklists.record.addRemark}}**.
- **Add evidence.** Click **{{ui:modules.pm.checklists.record.evidence.add}}** and choose a photo or a file, up to 20 for a check. Record the result first. Whoever runs your Inflect installation switches files on.
- **Deal with a failure.** **{{ui:modules.pm.checklists.record.openOrLinkItem}}** makes a work item for it, or names one that already covers it.
- **Sign a section.** When every check in it has a result, the named person gives the signature. After that its results cannot change.
- **Complete it.** Click **{{ui:modules.pm.checklists.record.complete}}**. {{ui:modules.pm.checklists.record.completeBody}}
- **Cancel it.** Click **{{ui:modules.pm.checklists.record.cancelChecklistRecord}}**. {{ui:modules.pm.checklists.record.cancelBody}}
- **Move it to a newer version.** The page first shows which results carry over and which signatures would be lost.

## What happens next

The person who signs a section is told when it is ready for them. When the record is completed, a PDF of it is made and kept, where files are switched on. The checklist's recipient list gets a message about it, and so do the people who started, completed and signed it.

A completed record is never changed. To correct one, start a new record.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.checklists.record.retrying}} | The connection dropped | Go on. The results are sent when it returns. Keep the page open until then |
| {{ui:modules.pm.checklists.record.gap.EVIDENCE_CHECKING}} | The malware check is still running | Wait a moment |
| {{ui:modules.pm.checklists.record.gap.EVIDENCE_HELD}} | The malware check stopped the file | Remove it or add another |
| {{ui:modules.pm.checklists.record.gap.WORK_ITEM_REQUIRED}} | The checklist asks for one | Click **{{ui:modules.pm.checklists.record.openOrLinkItem}}** |
| {{ui:modules.pm.checklists.record.noSigner}} | The signer left the workspace | Whoever started the record names another |
| {{ui:modules.pm.checklists.record.projectArchived}} | Nothing can be recorded | Unarchive the project first |

## Related

- [{{ui:modules.pm.checklists.records.title}}](checklist-records.md)
- [One checklist](checklist.md)
