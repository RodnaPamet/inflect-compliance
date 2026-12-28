---
route: /t/[tenantSlug]/pm/pages
---

# {{ui:modules.pm.pages.workspaceTitle}}

Pages are documents that several people can write at the same time, and canvases are pages you draw on. This page holds the ones that belong to the whole workspace. Each project has its [own](project-pages.md).

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.pages}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read the pages | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make, rename, move, order, delete and restore pages | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

Everybody in the module can read every workspace page. A project's pages are read by those who see the project.

## What it is for

Use it for what concerns more than one project: ways of working, decisions, meeting notes, a map of how things hang together.

## What you see

A tree. A page can have subpages, up to ten levels deep, and the pages of a level stand in the order you give them. Click a page's name to [open it](page.md).

## What you can do

- **Write a new page.** Click **{{ui:modules.pm.pages.new}}** and give it a title. An empty title becomes "Untitled", and you can rename it any time.
- **Draw a new canvas.** Click **{{ui:modules.pm.pages.newCanvas}}**. Choose **{{ui:modules.pm.pages.form.canvasKinds.whiteboard.label}}**: {{ui:modules.pm.pages.form.canvasKinds.whiteboard.hint}} Where your workspace makes electrical designs, you can also choose **{{ui:modules.pm.pages.form.canvasKinds.electricalDesign.label}}** or **{{ui:modules.pm.pages.form.canvasKinds.solar.label}}**. The kind cannot be changed later.
- **Make a subpage.** Click **{{ui:modules.pm.pages.tree.newSubpage}}** in the page's row.
- **Order pages.** Use **{{ui:modules.pm.pages.tree.moveUp}}** and **{{ui:modules.pm.pages.tree.moveDown}}**.
- **Move a page.** Click **{{ui:modules.pm.pages.tree.move}}** and choose another place, or another project's pages. The pages below it go with it, and links to it still work. If the move changes who sees the page, because one of the places is a private project, you are told who loses it and confirm once more.
- **Delete a page.** Click **{{ui:modules.pm.pages.tree.delete}}**. The pages below it are deleted with it. You can undo this for a few seconds.
- **Bring one back.** Open **{{ui:modules.pm.pages.deleted.show}}** and click **{{ui:modules.pm.pages.deleted.restore}}**. Deleted pages are kept for 30 days.

## What happens next

A new page opens at once, ready to write in. You watch the pages you make, so you are told of comments on them.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.pages.empty}} | Nobody has made one | {{ui:modules.pm.pages.emptyHint}} |
| {{ui:modules.pm.pages.deleted.empty}} | Nothing was deleted in the last 30 days | Nothing |
| A page that will not go where you move it | It would lie under itself, or deeper than ten levels | Choose another place |

## Related

- [One page or canvas](page.md)
- [A project's pages](project-pages.md)
