---
route: /t/[tenantSlug]/admin/pm/export
---

# {{ui:modules.pm.settings.export.title}}

This page makes a copy of all the project data of the workspace, as files you can download.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.export.title}} card, click **{{ui:modules.pm.settings.sections.export.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Make an export and download it | {{ui:admin.members.moduleRole.roles.OWNER}} |

Nobody else sees the page, because an export holds every project of the workspace. It works only where whoever runs your Inflect installation has switched it on.

## What it is for

Use it to keep a copy of your own, or to take your data to another system. It is not a backup you can put back: Inflect cannot read an export in.

## What you see

**{{ui:modules.pm.settings.export.askHeading}}:** what the export holds and what it leaves out.

**{{ui:modules.pm.settings.export.listHeading}}:** each with who asked for it, its state, how many records it has, and its files.

| State | What it means |
| --- | --- |
| {{ui:modules.pm.settings.export.status.QUEUED}} and {{ui:modules.pm.settings.export.status.RUNNING}} | It is being made. The page updates by itself |
| {{ui:modules.pm.settings.export.status.READY}} | You can download it until the date shown |
| {{ui:modules.pm.settings.export.status.EXPIRED}} | Its files are gone |
| {{ui:modules.pm.settings.export.status.FAILED}} | It was stopped, for the reason shown |

## What you can do

1. Read what it holds, and click **{{ui:modules.pm.settings.export.ask}}**. You can leave the page.
2. Come back when it is **{{ui:modules.pm.settings.export.status.READY}}** and download each file.
3. Keep the files in a safe place. They hold names, email addresses and hourly rates.

{{ui:modules.pm.settings.export.fileBytes}}

## What happens next

The files are deleted after some days; the date is beside them. Each request and each download is in the audit log.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.export.closed}} | The installation has not switched exports on | Ask whoever runs it |
| {{ui:admin.forbidden.title}} | You are not an Owner of the module | Ask one |
| {{ui:modules.pm.settings.export.onceADay}} | You can ask again a day after the last one | Wait |
| {{ui:modules.pm.settings.export.failure.NOT_ALLOWED}} | The person's role changed meanwhile | An Owner asks again |
| {{ui:modules.pm.settings.export.failure.GAVE_UP}} | Something went wrong each time | Ask again. If it fails again, tell whoever runs your installation |

## Related

- [{{ui:modules.pm.import.title}}](import.md)
