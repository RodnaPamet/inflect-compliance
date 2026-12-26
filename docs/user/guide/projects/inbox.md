---
route: /t/[tenantSlug]/pm/inbox
---

# {{ui:modules.pm.nav.inbox}}

The {{ui:modules.pm.nav.inbox}} holds what happened to you in the projects: work assigned to you, people who mentioned you, reviews asked of you, changes to items you watch.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.inbox}}**. The number beside it counts your unread notifications.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read your own inbox and tidy it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |

Nobody can read somebody else's inbox.

## What it is for

Use it to catch up without opening each project, and to be sure that nothing asked of you is lost.

## What you see

**Three views:**

| View | What is in it |
| --- | --- |
| {{ui:modules.pm.inbox.views.unread}} | What you have not read yet |
| {{ui:modules.pm.inbox.views.all}} | Everything you have not marked done |
| {{ui:modules.pm.inbox.views.done}} | What you cleared away |

**{{ui:modules.pm.inbox.kindFilter.label}}** narrows the list to one kind, such as {{ui:modules.pm.inbox.types.PM_WORK_ITEM_MENTIONED}} or {{ui:modules.pm.inbox.types.PM_WORK_ITEM_REVIEW_REQUESTED}}.

**The notifications,** the newest first. Each names the item, the page or the week it is about, and what happened. It never quotes a description or a comment.

## What you can do

- **Open one.** Click it. You land on what it is about.
- **Clear one away.** Click **{{ui:modules.pm.inbox.done}}**. It moves to {{ui:modules.pm.inbox.views.done}} and counts as read. **{{ui:modules.pm.inbox.restore}}** there brings it back.
- **Mark one read or unread.** Click **{{ui:modules.pm.inbox.markRead}}** or **{{ui:modules.pm.inbox.markUnread}}**.
- **Mark everything read.** Click **{{ui:modules.pm.inbox.markAllRead}}**.
- **Use the keyboard.** {{ui:modules.pm.inbox.keyboardHint}}
- **Choose what reaches you.** Click **{{ui:modules.pm.inbox.preferencesLink}}** to open the [preferences](notification-preferences.md).

## What happens next

A notification you marked done is deleted after 90 days, and one you read after 180 days. An unread one is kept. If you lose access to an item, its notifications leave the list, and come back if you get access again.

You are not told of what you do yourself. You start to watch an item when somebody mentions you in it, and you can stop on the [item's own page](work-item-detail.md).

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.inbox.empty.unread}} | You are up to date | Nothing |
| {{ui:modules.pm.inbox.empty.all}} | Nothing has concerned you yet | Watch the items you want to follow |
| {{ui:modules.pm.inbox.loadFailed}} | The list could not be read | Reload the page |

## Related

- [{{ui:modules.pm.inbox.preferences.title}}](notification-preferences.md)
- [{{ui:modules.names.PM}} home](my-work.md)
