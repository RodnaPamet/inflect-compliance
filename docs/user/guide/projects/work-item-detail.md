---
route: /t/[tenantSlug]/pm/work-items/[workItemKey]
---

# One work item

This page holds everything about one piece of work: what it is, who does it, when it is due, what it depends on, and what people said about it.

## Where to find it

Click an item in any list, board, timeline or calendar. It opens in a panel at the side. **{{ui:modules.pm.workItems.detail.openFullPage}}** in that panel opens the page. You can also type the item's key, such as `WEB-12`, into the search of [{{ui:modules.pm.workItems.list.title}}](work-items.md).

The panel and the page hold the same things. The page has the properties in a column at the side.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read the item, watch it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Change it, comment, assign it, hand it to an agent | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Change a comment | Its author |
| Delete a comment | Its author, or an {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Delete the item | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Allow a file the malware check holds | {{ui:admin.members.moduleRole.roles.OWNER}} |

An item of an archived project can be read and not changed.

## What it is for

Use it to agree on a piece of work, to follow it, and to find out later why something was done.

## What you see

**At the top:** the goal or initiative the item serves, if it has one, then its key, state, priority, type and project. A private project says **{{ui:modules.pm.projectAccess.private}}** beside its name, and **{{ui:modules.pm.projectAccess.whoCanSee}}** opens [the list of its people](project-people.md). **{{ui:modules.pm.hereNow.label}}** names the colleagues who have the same item open.

**{{ui:modules.pm.workItems.detail.properties}}:**

| Property | What it is |
| --- | --- |
| {{ui:modules.pm.workItems.fields.state}} | Where the work stands, in the team's own workflow |
| {{ui:modules.pm.workItems.fields.assignee}} | The one person who answers for it. You choose from the people who see the project |
| {{ui:modules.pm.workItems.fields.delegate}} | An agent that works on it for the assignee, where your workspace has agents |
| {{ui:modules.pm.workItems.fields.waitingOn}} | The person or the [firm](../projects-settings/firms.md) whose answer the work needs. While a review is open, its reviewers stand here |
| {{ui:modules.pm.workItems.fields.priority}}, {{ui:modules.pm.workItems.fields.type}}, {{ui:modules.pm.workItems.fields.labels}} | How urgent it is, what kind it is, and any labels |
| {{ui:modules.pm.workItems.fields.cycle}}, {{ui:modules.pm.workItems.fields.milestone}}, {{ui:modules.pm.workItems.fields.goal}} | What it is planned for. Each is shown once your team, project or workspace has one |
| {{ui:modules.pm.workItems.fields.estimate}} | Points or hours, where the team estimates |
| {{ui:modules.pm.workItems.fields.dueDate}}, {{ui:modules.pm.workItems.fields.startDate}} | Its dates |
| {{ui:modules.pm.workItems.fields.repeat}} | Whether copies of it are made on a schedule |

A project's own fields follow. A field the item's type requires is marked **{{ui:modules.pm.workItems.fieldSet.required}}**.

**The tabs:**

| Tab | What it holds |
| --- | --- |
| {{ui:modules.pm.workItems.detail.tabs.overview}} | The description, why the item is late if it is, its files, its {{ui:modules.pm.workItems.review.title}}, its checklists, the time spent on it and its watchers |
| {{ui:modules.pm.workItems.detail.tabs.sub-items}} | The smaller items it is split into, and how many are done |
| {{ui:modules.pm.workItems.detail.tabs.links}} | Its relations to other items, links to web pages, and the pages that mention it |
| {{ui:modules.pm.workItems.detail.tabs.comments}} | The conversation |
| {{ui:modules.pm.workItems.detail.tabs.activity}} | Every change, with who made it and when. For an imported item, what happened in the old tracker too |

## What you can do

**Change a property.** Choose the new value. It is saved at once.

**Write the description.** Click **{{ui:modules.pm.workItems.detail.editDescription}}**, then **{{ui:modules.pm.workItems.detail.saveDescription}}**. It takes headings, lists, quotes, code and links. Type `@` to mention somebody, who is then told. The key of another item becomes a link to it.

**Comment.** Write in the {{ui:modules.pm.workItems.detail.tabs.comments}} tab and click **{{ui:modules.pm.workItems.detail.postComment}}**. If the item asks a question, **{{ui:modules.pm.workItems.answer.mark}}** on a comment shows it under the description and moves the item to a done state.

**Split it up.** In the {{ui:modules.pm.workItems.detail.tabs.sub-items}} tab, click **{{ui:modules.pm.workItems.subItems.add}}**. A sub-item can have sub-items of its own, up to five levels.

**Say what it depends on.** In the {{ui:modules.pm.workItems.detail.tabs.links}} tab, choose a relation, such as {{ui:modules.pm.workItems.relation.blockedBy}}, pick the other item and click **{{ui:modules.pm.workItems.detail.addRelation}}**. The timeline plans with these. An item marked as a duplicate of another is cancelled.

**Say that it waits on a firm.** In **{{ui:modules.pm.workItems.fields.waitingOn}}**, choose the firm when it does not matter who there answers. The item keeps its state. Nobody at the firm is told, so write to them yourself. When they have answered, choose {{ui:modules.pm.workItems.detail.waitingOnNobody}}. Closing the item, and asking for a review, end the wait too. The {{ui:modules.pm.workItems.detail.tabs.activity}} tab says who set it and when it ended. A guest reads it and cannot change it.

**Ask for a review.** Under {{ui:modules.pm.workItems.review.title}}, click **{{ui:modules.pm.workItems.review.addStep}}**, name the reviewers and say whether all or any one must sign off. Then click **{{ui:modules.pm.workItems.review.send}}**. The steps open one after another. A reviewer clicks **{{ui:modules.pm.workItems.review.signOff}}** or **{{ui:modules.pm.workItems.review.return}}** with a reason.

**Attach files.** Click **{{ui:modules.pm.workItems.attachments.attach}}**, or drop files on the page. Each is checked for malware before anybody can open it. Whoever runs your Inflect installation switches attachments on.

**Record time.** Start the timer on the item, or add an entry by hand. Your week is under [{{ui:modules.pm.time.myTime.title}}](my-time.md).

**Make it repeat.** Give the item a due date, then click **{{ui:modules.pm.workItems.repeat.set}}**. A copy is made for each date, a number of days before it is due. It is made in the name of whoever set the repeat.

**Hand it to an agent.** Choose an agent beside {{ui:modules.pm.workItems.fields.delegate}} and say what it should do. A person stays assigned and answers for the work. The agent writes back on the item, and what it wants to change waits for a person to approve, unless your workspace lets that agent make its changes at once. **{{ui:modules.pm.workItems.delegate.stop}}** ends its work at any time.

**Follow it.** Click **{{ui:modules.pm.workItems.detail.watch}}** to be told of changes. You can add colleagues, or a whole recipient list.

**Find out why it is late.** When the plan says the item ends after its due date, **{{ui:modules.pm.whyLate.title.late}}** names what holds it, the first cause first. **{{ui:modules.pm.whyLate.whatIf.open}}** shows what another date or length would change, and saves nothing.

**Delete it.** Click **{{ui:modules.pm.workItems.detail.deleteItem}}**. You can undo this for a few seconds, and restore the item for 30 days from the {{ui:modules.pm.workItems.list.title}} page.

## What happens next

The assignee, the people you mention and the watchers are told in their [{{ui:modules.pm.nav.inbox}}](inbox.md). Each person [chooses](notification-preferences.md) which of these also come by email.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.workItems.detail.notFound}} | The item was deleted, the address is wrong, or the item is in a private project you are not in | Check the key. Ask an Owner of the module |
| {{ui:modules.pm.workItems.detail.archivedProject}} | Its project is archived | Ask an Admin of the module to unarchive the project |
| {{ui:modules.pm.workItems.toast.conflict}} | A colleague saved a change before you | Look at the item, then make your change again |
| A line that begins "Required fields not filled yet" | The item's type requires them | Fill them in, or choose another type |
| {{ui:modules.pm.workItems.repeat.held.SOURCE_TYPE_ARCHIVED}} | An archived type takes no new items, so no copy is made | Do what the line says. **{{ui:modules.pm.workItems.repeat.resume}}** is under it. You become the person the copies are made as |
| {{ui:modules.pm.workItems.repeat.ownerWithoutSeat}} | Whoever set the repeat has no seat in {{ui:modules.names.PM}} now | Nothing, if they get one again: the copies go on by themselves. Or set the repeat yourself |
| {{ui:modules.pm.workItems.answer.locked}} | The comment is the item's answer | Click **{{ui:modules.pm.workItems.answer.clear}}** first |
| {{ui:modules.pm.workItems.delegate.run.HELD_BY_GUARD}} | The workspace's check on AI found something in what the agent read or wrote, such as a text that reads like an order to an AI, or a password | Look through the item and what it links to, stop the agent, then hand the item over again. An administrator can open the run. Whoever handed the item over and its assignee get a notification, within a quarter of an hour |
| A line under an agent's words that begins "Not the key of any work item here" | The agent named an item that was deleted, was moved to a project you cannot see, or never was | Read what it wrote with care, because it may have made the item up. Ask the agent which item it means |
| {{ui:modules.pm.workItems.delegate.notThisMonth}} | The AI that your plan includes is used up for this month | Hand the item over next month, or do it yourself |
| {{ui:modules.pm.workItems.attachments.heldQuarantined}} | The malware check stopped the file | Ask an Owner of the module. They can allow it with a reason |

## Related

- [{{ui:modules.pm.workItems.list.title}}](work-items.md)
- [{{ui:modules.names.PM}} home](my-work.md)
- [One project](project-detail.md)
