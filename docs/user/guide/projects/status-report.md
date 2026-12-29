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

**{{ui:modules.pm.statusReports.draft.ai.action}}** is there for whoever may write the report, where AI drafts are open. They need a release in which the AI model has passed its test, the consent of whoever runs your Inflect installation, and the workspace's [assistant switch](../admin/ai-features.md). If you do not see the button, one of these is missing.

## What it is for

Use it to say in words what the figures do not, and to have a record of what was reported on a date.

## What you see

**{{ui:modules.pm.statusReports.report.about}}:** the project, the period, when the figures were read, who drafted and who filed it, its revision, and whom it was sent to. The times, like the days, are those of the time zone of the project's [working calendar](../projects-settings/working-calendar.md), which stands beside them here and in the PDF. A filed report also shows a content hash, a fingerprint that changes if a single letter does.

**The sections** chosen when the report was set up. Each has its figures or items and the text somebody wrote. In a draft, each has a box to write in, up to 5,000 characters. Under a text that an AI model drafted it says so, and whether a person changed it. **{{ui:modules.pm.statusReports.report.aiText}}** at the top names those sections and the model. The PDF says the same, and the message to the readers names the sections.

## What you can do

**While it is a draft:**

- **Write.** Fill in the boxes and click **{{ui:modules.pm.statusReports.draft.save}}**.
- **Have a text drafted.** Click **{{ui:modules.pm.statusReports.draft.ai.action}}**. An AI model writes a text for the sections from this report's figures and the items they list. That takes up to two minutes. It fills only the boxes that are empty. Where you had written something, its text stands below yours, and **{{ui:modules.pm.statusReports.draft.ai.use}}** puts it into the box. **{{ui:modules.pm.statusReports.draft.ai.putBack}}** brings your words back, and **{{ui:modules.pm.statusReports.draft.ai.takeBack}}** removes everything it wrote that you did not change. Nothing is saved until you click **{{ui:modules.pm.statusReports.draft.save}}**.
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
| {{ui:modules.pm.statusReports.draft.ai.figuresFirst}} | The figures are from an earlier day | Click **{{ui:modules.pm.statusReports.draft.refresh}}** |
| {{ui:modules.pm.modelQuestion.usedUp}} | A workspace has a number of AI drafts a day | Wait until tomorrow, or write it yourself |
| {{ui:modules.pm.modelQuestion.notSupported}} | Every number, date and item in a draft is compared with the report. One was wrong | Try once more |
| A sentence that names items whose title reads like an instruction | A title could steer the AI, so it was not asked | Change the title of those items, or write the text yourself |
| {{ui:modules.pm.modelQuestion.stopped}} | Somebody stopped the AI in this workspace, or for everybody | Write the text yourself |

## Related

- [{{ui:modules.pm.statusReports.title}}](status-reports.md)
- [A project's {{ui:modules.pm.projectStatus.title}}](project-status.md)
- [{{ui:admin.aiFeatures.heading}}](../admin/ai-features.md), where a workspace's Owner turns the assistant and its drafts on or off
