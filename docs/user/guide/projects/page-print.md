---
route: /t/[tenantSlug]/pm/pages/[pageId]/print
---

# A page, ready to print

This view shows a page or the text of a canvas without menus, on a white ground, so that you can print it or keep it as a PDF.

## Where to find it

Open a [page](page.md) and click **{{ui:modules.pm.pages.print.print}}** at the top. The view opens in a new tab.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Open and print it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |

## What you see

The page's title, when it was last saved, and its content. Every toggle is open, so nothing is hidden on paper. Work items and pages you may not see are not named.

## What you can do

Click **{{ui:modules.pm.pages.print.print}}**. Your browser's own window opens, where you choose a printer or "Save as PDF".

An electrical design prints its drawing and its tables. For a picture of another canvas, use **{{ui:modules.pm.pages.canvas.tools.export}}** on the canvas itself.

## What happens next

That somebody printed the page is recorded in the workspace's audit log, without its title or text.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.pages.print.empty}} | Nothing has been written in it | Nothing |
| Something you just wrote is missing | The view shows the page as last saved | Wait a few seconds and open it again |

## Related

- [One page or canvas](page.md)
