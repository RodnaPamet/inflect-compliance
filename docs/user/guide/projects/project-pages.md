---
route: /t/[tenantSlug]/pm/projects/[projectKey]/pages
---

# A project's pages

This page holds the pages and canvases of one project, nested under each other and ordered by hand.

## Where to find it

Open a [project](project-detail.md) and click **{{ui:modules.pm.pages.open}}** at the top.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read the pages | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make, rename, move, order, delete and restore pages | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

The pages of an archived project can be read and not changed.

## What it is for

Use it for what belongs to one project: its brief, its decisions, its drawings, its meeting notes.

## What you see

The same tree as on [{{ui:modules.pm.pages.workspaceTitle}}](pages.md), with this project's pages only.

## What you can do

Everything the [{{ui:modules.pm.pages.workspaceTitle}}](pages.md) guide describes. To move a page out of the project, click **{{ui:modules.pm.pages.tree.move}}** and choose another project or the workspace under **{{ui:modules.pm.pages.move.tree}}**. From then on the page is read by those who see its new place.

## What happens next

A work item named on one of these pages lists the page under **{{ui:modules.pm.workItems.detail.mentionedInPages}}**, in its {{ui:modules.pm.workItems.detail.tabs.links}} tab.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.pages.empty}} | The project has no page | {{ui:modules.pm.pages.emptyHint}} |
| {{ui:modules.pm.pages.archived}} | Nothing can be changed | Unarchive the project first |

## Related

- [{{ui:modules.pm.pages.workspaceTitle}}](pages.md)
- [One page or canvas](page.md)
- [One project](project-detail.md)
