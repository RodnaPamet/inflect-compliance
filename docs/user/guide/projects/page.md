---
route: /t/[tenantSlug]/pm/pages/[pageId]
---

# One page or canvas

Here you read and write a page, or draw on a canvas, alone or together with colleagues. There is no button to save: what you write is kept as you write it.

## Where to find it

Click a page in the tree of [{{ui:modules.pm.pages.workspaceTitle}}](pages.md) or of a [project's pages](project-pages.md), or find it with [{{ui:modules.pm.nav.search}}](search.md).

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read, watch, print and download it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Write, draw, comment, rename, move and delete it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Delete somebody else's comment | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Show the page to anyone with a link, and end the link | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

A canvas is read-only on a small screen.

## What it is for

Use a page for text that a team keeps up to date. Use a canvas to think with shapes, and to turn them into work.

## What you see

**The content,** with the names of the colleagues who are in it. Everybody's cursor is marked with their name.

**{{ui:modules.pm.workItems.attachments.heading}}:** files kept with the page, where your installation stores files.

**{{ui:modules.pm.pages.subpagesHeading}}:** the pages below this one.

**{{ui:modules.pm.pages.comments.heading}}:** the conversations about it.

## What you can do on a page

- **Write.** Use the toolbar, or type `/` to insert a block: a heading, a list, a table, a toggle, a callout, an image, a table of contents.
- **Name work.** `/` and **{{ui:modules.pm.pages.editor.slash.workItem}}** shows a work item as a card. **{{ui:modules.pm.pages.editor.slash.mentionWorkItem}}** names it in the text. Both show the item's title and state as they are now.
- **Name a person or a page.** Type `@` for a person, who is then told. Use `/` and **{{ui:modules.pm.pages.editor.slash.linkPage}}** for a page.
- **Comment on a passage.** Select it and click **{{ui:modules.pm.pages.comments.onSelection}}**. Answer, resolve and reopen conversations below the text.

## What you can do on a canvas

- **Draw.** Add stickies, shapes, text, connectors, images and frames, and draw freehand.
- **Place work items.** Click **{{ui:modules.pm.pages.canvas.items.add}}**, or paste an item's key.
- **Turn ideas into work.** Select stickies or shapes and click **{{ui:modules.pm.pages.canvas.items.create}}**. Each becomes a work item in its place.
- **Say what comes first.** Select a connector between two work items and click **{{ui:modules.pm.pages.canvas.items.dependency}}**. The first then blocks the second.
- **Tidy it.** Click **{{ui:modules.pm.pages.canvas.tools.tidyUp}}**, from left to right or from top to bottom.
- **Take a picture.** Click **{{ui:modules.pm.pages.canvas.tools.export}}** for a PNG or SVG file of the selection or the whole canvas. While your workspace can only read projects, the button stands over the current version, under **{{ui:modules.pm.pages.versions.heading}}**.

A canvas holds up to 2,000 shapes and 500 work items.

## What you can do with either

- **Follow it.** Click **{{ui:modules.pm.pages.watch.start}}** to be told of comments.
- **Go back in time.** Click **{{ui:modules.pm.pages.versions.heading}}** for its [earlier versions](page-versions.md).
- **Take it out.** Click **{{ui:modules.pm.pages.exportMarkdown}}** for a text file, or **{{ui:modules.pm.pages.print.print}}** for [paper or PDF](page-print.md).
- **Rename, move or delete it.** The buttons are at the top.

## Show a page to somebody outside

A page, but not a canvas, can be read by people without an account, if an Owner of the module [allows it](../projects-settings/public-links.md).

1. Click **{{ui:modules.pm.publicLinks.share.open}}** and choose the last day.
2. Click **{{ui:modules.pm.publicLinks.share.make}}** and copy the address. It is shown only once.

Anyone who has the address reads the page's title, text and pictures as they are when it is opened, so what you write later is public too. The people, work items and pages in the text are [not named](public-link.md). Subpages, attached files and comments stay here.

While there is a link, everybody who can open the page sees until when beside its title. To stop it earlier, click **{{ui:modules.pm.publicLinks.share.manage}}** and then **{{ui:modules.pm.publicLinks.share.end}}**. A page of a private project cannot have a link.

## What happens next

Colleagues see your change within a second or two. The page is stored a few seconds after the last change. If your connection drops, go on writing: the changes stay in the tab and are sent when it returns.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.pages.noContent}} | Nobody has written anything | Write, if your role allows it |
| {{ui:modules.pm.pages.editor.status.unavailable}} | The editor's server does not answer | Wait. Tell whoever runs your installation if it lasts |
| {{ui:modules.pm.pages.editor.status.moduleReadOnly}} | Your organization's plan or trial for the module has run out or is on hold | Tell an owner of your organization |
| {{ui:modules.pm.pages.canvas.status.moduleReadOnly}} | The same, for a canvas | Open **{{ui:modules.pm.pages.versions.heading}}** to look at the drawing |
| {{ui:modules.pm.pages.editor.status.newerVersion}} | Inflect was updated while the page was open | Reload the page |
| {{ui:modules.pm.pages.editor.refs.noAccess}} in place of a name | The item or page was deleted, or you may not see it | Ask whoever wrote it |
| {{ui:modules.pm.pages.editor.status.tooLarge}} | The page has reached its limit | Move a part of it to a subpage |
| {{ui:modules.pm.pages.editor.image.held}} | The malware check stopped the image | Use another file, or ask an Owner of the module |

## Related

- [Versions of a page](page-versions.md)
- [{{ui:modules.pm.pages.workspaceTitle}}](pages.md)
