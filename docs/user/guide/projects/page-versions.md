---
route: /t/[tenantSlug]/pm/pages/[pageId]/versions
---

# {{ui:modules.pm.pages.versions.heading}} of a page

This page lists the earlier versions of a page or a canvas. You can read one, compare two, and bring one back.

## Where to find it

Open a [page](page.md) and click **{{ui:modules.pm.pages.versions.heading}}** at the top.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read and compare versions | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Save a version, restore one | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it to see what changed, to undo a mistake somebody made days ago, or to mark a state you want to keep, such as "as agreed on Monday".

## What you see

**{{ui:modules.pm.pages.versions.current}}** stands first: the page as it is now. Below it are its versions, the newest first, each with its number, when it was made, and who edited since the one before.

| Kind | When it is made |
| --- | --- |
| {{ui:modules.pm.pages.versions.origin.automatic}} | After ten quiet minutes, and every hour while people go on writing |
| {{ui:modules.pm.pages.versions.origin.saved}} | When somebody clicks **{{ui:modules.pm.pages.versions.save}}** |
| {{ui:modules.pm.pages.versions.origin.beforeRestore}} | Before a version is brought back, so that nothing is lost |

## What you can do

- **Read one.** Click it.
- **Compare two.** Click **{{ui:modules.pm.pages.versions.compareAction}}** and choose **{{ui:modules.pm.pages.versions.compare.from}}** and **{{ui:modules.pm.pages.versions.compare.to}}**. On a canvas, what was added, moved, changed and removed is outlined and listed.
- **Save the page as it is now.** Click **{{ui:modules.pm.pages.versions.save}}** and, if you like, give it a name.
- **Bring one back.** Open it and click **{{ui:modules.pm.pages.versions.restore}}**. You can undo this for a few seconds.

## What happens next

A restore is a new change to the page. Everybody who has it open sees it at once, and what the page held before becomes a version too.

Saved versions are kept as long as the page. Automatic ones thin out: all of them for 7 days, then one a day up to 90 days, then one a week.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.pages.versions.none}} | The page is new | {{ui:modules.pm.pages.versions.noneHint}} |
| {{ui:modules.pm.pages.versions.compare.pickTwo}} | The same version stands on both sides | Choose another |
| {{ui:modules.pm.pages.versions.restoreFailed}} | The editor's server does not answer | Try again later. Nothing was changed |

## Related

- [One page or canvas](page.md)
