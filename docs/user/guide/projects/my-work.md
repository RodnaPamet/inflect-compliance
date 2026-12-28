---
route: /t/[tenantSlug]/pm
---

# {{ui:modules.names.PM}} home: your work

{{ui:modules.names.PM}} is the module for projects and the work in them. Its home page collects the work items that concern you, from every project you can see: what you must review, what you are to do, what waits on you, and what is due soon.

## Where to find it

At the top of the sidebar, open **{{ui:modules.switcherTitle}}** and choose **{{ui:modules.names.PM}}**. The sidebar then shows the module's own pages, and **{{ui:modules.pm.nav.home}}** is the first.

You see the module only when your organization has it, your workspace has not switched it off, and you have a role in it.

## Who can use it

What you may do in {{ui:modules.names.PM}} comes from your role in the module, not from your workspace role. An Owner or Admin of the workspace sets it on the [{{ui:admin.members.title}}](../admin/members.md) page, in the **{{ui:modules.names.PM}} role** column. Where nobody set one, it follows your workspace role.

| Role in {{ui:modules.names.PM}} | Who has it unless somebody changed it | What it may do |
| --- | --- | --- |
| {{ui:admin.members.moduleRole.roles.OWNER}} | The workspace's Owners, always | Everything in the module |
| {{ui:admin.members.moduleRole.roles.ADMIN}} | Admins | Everything but exporting all project data and releasing a file the malware check holds |
| {{ui:admin.members.moduleRole.roles.MEMBER}} | Editors | Creates, changes, assigns and comments on work. Cannot delete work items, archive a project or change the module's settings |
| {{ui:admin.members.moduleRole.roles.VIEWER}} | Readers and Auditors | Reads projects, work items, pages and figures. Changes nothing but its own views and time off |

An AI admin has no role in the module unless somebody gives one. The other guides of this section name the roles for each page.

## What it is for

Use it to start the day. It answers what to do next without your having to open each project.

## What you see

**Your load.** If your role may see workload, one line says how much of your time this week and next week already holds work, and links to **{{ui:modules.pm.nav.workload}}**.

**Search and filters.** They narrow every list on the page at once. {{ui:modules.pm.workItems.myWork.closedHidden}}

**Your lists**, from top to bottom:

| List | What is in it |
| --- | --- |
| {{ui:modules.pm.workItems.myWork.sections.agentAsks.title}} | Shown only while an agent waits for your answer. The oldest question comes first |
| {{ui:modules.pm.workItems.myWork.sections.toReview.title}} | Items with an open review step that asks you to sign off or return the work |
| {{ui:modules.pm.workItems.myWork.sections.assigned.title}} | Items you are to do |
| {{ui:modules.pm.workItems.myWork.sections.waitingOn.title}} | Items somebody marked as waiting on you, whoever they are assigned to |
| {{ui:modules.pm.workItems.myWork.sections.created.title}} | Items you made |
| {{ui:modules.pm.workItems.myWork.sections.watching.title}} | Items whose changes you follow |
| {{ui:modules.pm.workItems.myWork.sections.dueSoon.title}} | Your items that are overdue or due within 7 days |

An item can stand in several lists. The number beside a list's name counts the items loaded so far. A plus sign after it means there are more.

## What you can do

- **Open an item.** Click its row. It opens in a panel at the side, and you can change it there. **{{ui:modules.pm.workItems.detail.openFullPage}}** opens the [work item's own page](work-item-detail.md).
- **Make an item.** Click **{{ui:modules.pm.workItems.list.create}}** at the top right.
- **See more of a list.** Click **{{ui:modules.pm.workItems.list.loadMore}}** below it. Each list loads 25 items at a time.
- **See closed work.** Choose {{ui:modules.pm.workItems.category.DONE}} or {{ui:modules.pm.workItems.category.CANCELLED}} in the {{ui:modules.pm.workItems.filters.category}} filter.
- **Open the module's settings.** Click **{{ui:modules.pm.workItems.myWork.settings}}**. Only Owners and Admins of the module see it.

## On your phone

Put the app on your phone's home screen, and it opens like any other app, without the browser's address bar. Do it from any page you are signed in to:

- **Android, in Chrome.** Open the browser's menu and choose the entry that adds the page to the home screen.
- **iPhone, in Safari.** Tap the share button, then **Add to Home Screen**. The app may ask you to sign in once more when you first open it from there.

On Android, press and hold the app's icon and choose **{{ui:modules.pm.workItems.new.title}}**. This page opens with the form for a new item. If several of your workspaces have {{ui:modules.names.PM}}, you [choose one](../account/workspaces.md) first. An iPhone shows no such entry.

The app keeps nothing of your work on the phone. Without a network it opens no page.

## What happens next

The page follows changes by itself. When a colleague assigns an item to you or closes one, your lists change without a reload.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.workItems.myWork.sections.assigned.empty}} | No open item is assigned to you, or a filter hides it | Clear the filters. If the list stays empty, you have nothing assigned |
| {{ui:modules.pm.workItems.list.loadFailed}} | The list could not be read | Reload the page |
| A line above every page that the module can be read but not changed for now | The plan or trial of your organization has run out or is on hold. Nothing is lost: everybody reads what they read before, and the buttons that change something are gone, whatever your role | Tell an owner of your organization. They see the plan under **{{ui:org.modules.heading}}**. Everything can be changed again once the plan is in order |
| Only the module's name and a sentence | Your role does not let you see work items | Ask an Owner or Admin of the workspace for a role in the module |

## Related

- [{{ui:modules.pm.workItems.list.title}}](work-items.md)
- [One work item](work-item-detail.md)
- [{{ui:modules.pm.workItems.projects.title}}](projects.md)
