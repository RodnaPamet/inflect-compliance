---
route: /t/[tenantSlug]/pm/checklists/records
---

# {{ui:modules.pm.checklists.records.title}}

A checklist record is one time that somebody goes through a checklist: a result for each check, with the evidence and the signatures. This page lists the records of every project you can see.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.checklists}}**, then the **{{ui:modules.pm.checklists.tabs.records}}** tab.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read the records | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Start one | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

A record is started by a signed-in person, never by an API key or an agent.

## What it is for

Use it to start a checklist, to go on with one, and to find a finished one when somebody asks for it.

## What you see

| Column | What it is |
| --- | --- |
| {{ui:modules.pm.checklists.records.col.record}} | Its name. Click it to [open it](checklist-record.md) |
| {{ui:modules.pm.checklists.records.col.project}} | The project it was done in |
| {{ui:modules.pm.checklists.records.col.status}} | {{ui:modules.pm.checklists.record.status.STARTED}}, {{ui:modules.pm.checklists.record.status.COMPLETED}} or {{ui:modules.pm.checklists.record.status.CANCELLED}} |
| {{ui:modules.pm.checklists.records.col.progress}} | How many checks have a result, and how many failed |
| {{ui:modules.pm.checklists.records.col.startedBy}} and {{ui:modules.pm.checklists.records.col.startedAt}} | Who began, and when |

## What you can do

**Start a record.** Click **{{ui:modules.pm.checklists.records.new}}** and fill in the form:

1. Choose the **{{ui:modules.pm.checklists.record.start.project}}** and the **{{ui:modules.pm.checklists.record.start.checklist}}**.
2. Give it a name if you like. {{ui:modules.pm.checklists.record.start.nameHint}}
3. Choose who signs each section that needs a signature.
4. Click **{{ui:modules.pm.checklists.record.start.submit}}**.

To tie a record to a work item, start it from the item: **{{ui:modules.pm.checklists.item.start}}** is on its {{ui:modules.pm.workItems.detail.tabs.overview}} tab.

**Filter** the list by status.

## What happens next

The record opens, ready for the first check. It keeps the checklist's version of that moment.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.checklists.records.empty}} | Nobody has started one | {{ui:modules.pm.checklists.records.new}} starts the first |
| {{ui:modules.pm.checklists.record.start.failed}} | A signer is missing or can no longer sign | Read the message, choose another |

## Related

- [One checklist record](checklist-record.md)
- [{{ui:modules.pm.checklists.title}}](checklists.md)
