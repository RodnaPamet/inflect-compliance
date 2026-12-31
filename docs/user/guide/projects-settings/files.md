---
route: /t/[tenantSlug]/admin/pm/files
---

# File settings

This page shows how much space the module's files take and sets their limits.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.files.title}} card, click **{{ui:modules.pm.settings.sections.files.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Change the limits, stop new files | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

The page works only where whoever runs your Inflect installation has switched files on for the module.

## What it is for

Use it to keep one project from filling the space of all, or to stop new files for a while.

## What you see

**{{ui:modules.pm.settings.files.usage}}:** what is stored, out of what is allowed.

**{{ui:modules.pm.settings.files.limits}}:** the largest file and the workspace's total, in megabytes, with the most that your installation allows.

**{{ui:modules.pm.settings.files.switch}}:** whether people can attach new files.

## What you can do

- **Set a limit.** Type whole megabytes and click **{{ui:modules.pm.settings.files.saveLimits}}**. Leave a field empty to use the installation's own.
- **Stop new files.** Turn off **{{ui:modules.pm.settings.files.attachmentsOn}}**.

## What happens next

A lower limit, or the switch, refuses new files only. Everything that is stored can still be read. Every new file is checked for malware and dangerous types before anybody can open it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.files.closed}} | The installation has not switched files on | Ask whoever runs it |
| {{ui:modules.pm.settings.files.scannerMissing}} | Files cannot be checked, so none are taken | Ask whoever runs your installation |
| {{ui:modules.pm.settings.files.limitInvalid}} | The limit is not a whole number | Type one, such as 50 |

## Related

- [One work item](../projects/work-item-detail.md)
