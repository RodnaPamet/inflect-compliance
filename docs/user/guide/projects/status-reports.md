---
route: /t/[tenantSlug]/pm/projects/[projectKey]/status/reports
---

# {{ui:modules.pm.statusReports.title}}

A status report puts a period's figures together with what people write about them, and keeps both as they were. This page lists a project's reports, and sets up which ones the project has.

## Where to find it

Open a [project](project-detail.md), click **{{ui:modules.pm.projectStatus.open}}**, then **{{ui:modules.pm.statusReports.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read the reports | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Set a report up, draft, write, file and correct one | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

A report is filed by a person. No agent and no schedule files one.

## What it is for

Use it to tell a customer, a manager or the team where the project stands, at regular times and in the same form.

## What you see

**{{ui:modules.pm.statusReports.definitions.heading}}.** Each report the project keeps: its name, how often it is due, who writes it, whom it is sent to and the next period.

**{{ui:modules.pm.statusReports.list.heading}}.** What was drafted and filed, the newest first. Each is a {{ui:modules.pm.statusReports.state.DRAFT}}, {{ui:modules.pm.statusReports.state.FILED}}, or {{ui:modules.pm.statusReports.state.REPLACED}} by a corrected one.

## What you can do

**Set a report up.** Click **{{ui:modules.pm.statusReports.definitions.create}}** and fill in the form:

| Field | What it is |
| --- | --- |
| {{ui:modules.pm.statusReports.form.name}} | For example "Weekly status" |
| {{ui:modules.pm.statusReports.form.frequency}} | {{ui:modules.pm.statusReports.frequency.WEEKLY}}, {{ui:modules.pm.statusReports.frequency.EVERY_TWO_WEEKS}} or {{ui:modules.pm.statusReports.frequency.MONTHLY}}. It proposes the dates of the next report, and you can choose others |
| {{ui:modules.pm.statusReports.form.sections}} | What goes into it: {{ui:modules.pm.statusReports.sections.SUMMARY}}, {{ui:modules.pm.statusReports.sections.FIGURES}}, {{ui:modules.pm.statusReports.sections.DONE}}, {{ui:modules.pm.statusReports.sections.ADDED}}, {{ui:modules.pm.statusReports.sections.LEFT}}, {{ui:modules.pm.statusReports.sections.SLIPPED}}, {{ui:modules.pm.statusReports.sections.BLOCKED}}, {{ui:modules.pm.statusReports.sections.RISKS}} and {{ui:modules.pm.statusReports.sections.NEXT}} |
| {{ui:modules.pm.statusReports.form.writer}} | Whose job it is. {{ui:modules.pm.statusReports.form.writerHint}} |
| {{ui:modules.pm.statusReports.form.recipients}} | A recipient list. {{ui:modules.pm.statusReports.form.recipientsHint}} |
| {{ui:modules.pm.statusReports.form.autoDraft}} | {{ui:modules.pm.statusReports.form.autoDraftHint}} |

**Start a draft.** Click **{{ui:modules.pm.statusReports.definitions.start}}** and choose the period. The figures are read, and the [draft](status-report.md) opens.

**Change or archive a report.** Click **{{ui:modules.pm.statusReports.definitions.edit}}** or **{{ui:modules.pm.statusReports.definitions.archive}}**. Reports already filed stay.

## What happens next

Drafts wait here until somebody files or discards them. Sending filed reports to a list, and drafts that start by themselves, work only where whoever runs your Inflect installation has switched them on. The page says so if they are off.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.statusReports.definitions.empty.title}} | Nobody has set one up | Click **{{ui:modules.pm.statusReports.definitions.create}}** |
| {{ui:modules.pm.statusReports.definitions.sendingOff}} | The installation's switch is off | Start drafts by hand and share the PDF, or ask whoever runs the installation |
| {{ui:modules.pm.statusReports.definitions.held.NO_WRITER}} | The report has no writer | Edit it and choose one |
| {{ui:modules.pm.statusReports.archivedProject}} | Nothing can be added | Unarchive the project first |

## Related

- [One status report](status-report.md)
- [A project's {{ui:modules.pm.projectStatus.title}}](project-status.md)
- [{{ui:modules.names.PM}} recipient lists](project-recipient-lists.md)
