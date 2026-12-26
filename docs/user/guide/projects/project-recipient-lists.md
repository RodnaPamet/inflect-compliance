---
route: /t/[tenantSlug]/pm/projects/[projectKey]/recipient-lists
---

# A project's recipient lists

A recipient list is a named group of colleagues to notify. This page holds the lists of one project.

## Where to find it

Open a [project](project-detail.md) and click **{{ui:modules.pm.recipientLists.open}}** at the top.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the lists | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make and change them | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

The lists of the whole workspace are in the module's settings, under {{ui:modules.pm.settings.nav.recipientLists}}. You can use those in this project too.

## What it is for

Use it so that you do not have to name the same people every time. A list can be:

- added to the watchers of a work item;
- named as the reviewers of a review step;
- told of new requests to the project;
- sent the project's [status reports](status-reports.md);
- told of a completed checklist record, or named by an automation rule.

## What you see

Each list with its name, its description and the people on it. Archived lists are folded away at the bottom.

## What you can do

- **Make one.** Click **{{ui:modules.pm.recipientLists.create}}**, give it a name and, if you like, a description. Then use **{{ui:modules.pm.recipientLists.addPerson}}**.
- **Take somebody off.** Click **{{ui:modules.pm.recipientLists.remove}}** beside their name. You can undo this for a few seconds.
- **Rename one.** Click **{{ui:modules.pm.recipientLists.edit}}**.
- **Archive one.** Click **{{ui:modules.pm.recipientLists.archive}}**. It notifies nobody until you click **{{ui:modules.pm.recipientLists.restore}}**. Lists are never deleted.

A list holds up to 500 people.

## What happens next

{{ui:modules.pm.recipientLists.hint}} Everywhere else the list is read when it is used, so a change counts from then on.

Being on a list gives nobody access. People who may not see an item are left out when the list is used.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.recipientLists.empty}} | The project has no list of its own | Make one, or use a workspace list |
| {{ui:modules.pm.recipientLists.projectArchived}} | Nothing can be changed | Unarchive the project first |
| {{ui:modules.pm.recipientLists.nameRequired}} | The name is empty | Type one |

## Related

- [One project](project-detail.md)
- [One work item](work-item-detail.md)
