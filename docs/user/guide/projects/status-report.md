---
route: /t/[tenantSlug]/pm/projects/[projectKey]/status/reports/[reportId]
---

# One status report

This page is a status report of a project: first a draft that you write in, then a filed document that nobody changes.

## Where to find it

On a project's [{{ui:modules.pm.statusReports.title}}](status-reports.md) page, click a report.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read it and download the PDF | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Write, file, discard or correct it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it to say in words what the figures do not, and to have a record of what was reported on a date.

## What you see

**{{ui:modules.pm.statusReports.report.about}}:** the project, the period, when the figures were read, who drafted and who filed it, its revision, and whom it was sent to. A filed report also shows a content hash, a fingerprint that changes if a single letter does.

**The sections** chosen when the report was set up. Each has its figures or items and the text somebody wrote. In a draft, each has a box to write in, up to 5,000 characters.

## What you can do

**While it is a draft:**

- **Write.** Fill in the boxes and click **{{ui:modules.pm.statusReports.draft.save}}**.
- **Read the figures again.** Click **{{ui:modules.pm.statusReports.draft.refresh}}** if work changed since the draft was started. Your text stays.
- **File it.** Click **{{ui:modules.pm.statusReports.draft.file}}**. The dialog says who gets a message about it. {{ui:modules.pm.statusReports.draft.fileDescription}}
- **Give it up.** Click **{{ui:modules.pm.statusReports.draft.discard}}**. {{ui:modules.pm.statusReports.draft.discardDescription}}

**Once it is filed:**

- **Download it.** Click **{{ui:modules.pm.statusReports.report.pdf}}**.
- **Correct a mistake.** Click **{{ui:modules.pm.statusReports.report.correct}}**. {{ui:modules.pm.statusReports.report.correctDescription}}

## What happens next

The people on the report's list get a message with a link, where sending is switched on. A replaced report stays readable and points to the one that corrects it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.statusReports.report.missing}} | The draft was discarded, or the address is wrong | Go back to the list |
| {{ui:modules.pm.statusReports.draft.conflict}} | Two people write at once | Choose, then agree who writes |
| {{ui:modules.pm.statusReports.report.nothingWritten}} | A section was filed without text | Correct the report if it matters |
| A line that says something is not known | The figures were read long after the period ended | Start the next draft soon after its period ends |

## Related

- [{{ui:modules.pm.statusReports.title}}](status-reports.md)
- [A project's {{ui:modules.pm.projectStatus.title}}](project-status.md)
