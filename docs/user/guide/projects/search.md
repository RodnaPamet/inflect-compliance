---
route: /t/[tenantSlug]/pm/search
---

# {{ui:modules.pm.search.title}}

This page finds work items, projects and pages by the words in them.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.search}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Search | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |

You find only what you may see.

## What it is for

Use it when you remember a word but not where it stood: in a title, a description, a comment, a page, or the name of an attached file.

## What you see

The results in groups: **{{ui:modules.pm.search.group.workItem}}**, **{{ui:modules.pm.search.group.project}}** and **{{ui:modules.pm.search.group.page}}**. Under a result, a few words around the match say where it was found, for example **{{ui:modules.pm.search.matchedIn.comment}}**.

**{{ui:modules.pm.search.related.title}}** can follow below. It shows items and pages that say something similar in other words. You see it only if whoever runs your Inflect installation has switched it on.

## What you can do

1. Type what you look for and click **{{ui:modules.pm.search.submit}}**.
2. Click a result to open it.

| Type | To find |
| --- | --- |
| `pump` | Every text with the word. English and Bulgarian words are found in their other forms too, so `pumps` also matches |
| `"cold water pump"` | The words together, in this order |
| `pump or valve` | Texts with either word |
| `pump -valve` | Texts with the first word and without the second |
| `WEB-12` | The work item with this key, also when it had the key before it moved |

## What happens next

The words you searched for become part of the page's address, so you can bookmark the search or send it to a colleague. They see what they may see. Inflect does not keep what you searched for.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.search.emptyTitle}} | Nothing you may see holds these words | Try one word less, or another word. Archived projects and deleted items are not searched |
| {{ui:modules.pm.search.recentPages}} | The word is very common | Add a second word |
| {{ui:modules.pm.search.related.unanswered}} | Only the part below the results failed | Click **{{ui:modules.pm.search.related.retry}}** |

## Related

- [{{ui:modules.pm.workItems.list.title}}](work-items.md)
- [{{ui:modules.pm.pages.workspaceTitle}}](pages.md)
