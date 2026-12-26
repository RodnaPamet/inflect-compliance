# Make a project private

Keep a project of {{ui:modules.names.PM}}, the project module, to the people who work on it. Nobody else finds it, its work items or its pages, apart from the module's Owners. You can open it again at any time.

## Before you start

- You need the {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} role in {{ui:modules.names.PM}} to make an open project private. A {{ui:admin.members.moduleRole.roles.MEMBER}} can make a new project private while making it.
- Decide who should see it. Everybody you choose needs a role in {{ui:modules.names.PM}}.
- Tell the people who will lose it. What is assigned to them is taken off them.

## Make a new project private

1. On the [{{ui:modules.pm.workItems.projects.title}}](../../guide/projects/projects.md) page, click **{{ui:modules.pm.settings.projects.create}}** and fill in the form.
2. Turn on **{{ui:modules.pm.settings.projects.private}}** and choose the people under **{{ui:modules.pm.settings.projects.privatePeople}}**. You are in it yourself.
3. Click **{{ui:modules.pm.settings.projects.createSubmit}}**. The project is private from its first moment.

A project made from a template is open unless you turn this on, also when the template came from a private project.

## Make an open project private

1. Open the project and click **{{ui:modules.pm.projectAccess.whoCanSee}}**.
2. Click **{{ui:modules.pm.projectAccess.make.action}}**.
3. Under **{{ui:modules.pm.projectAccess.make.people}}**, choose the people. You are put in it yourself. An Owner sees it without being in it.
4. Click **{{ui:modules.pm.projectAccess.make.next}}** and read the list. It has up to four parts:

| Part | What it tells you |
| --- | --- |
| **{{ui:modules.pm.projectAccess.ends.takenOff}}** | What the people who lose the project hold in it: work items assigned to them, reviews that wait for them, checklist sections, what they watch |
| **{{ui:modules.pm.projectAccess.ends.stops}}** | What keeps their name and does nothing for them, such as the readers of a status report |
| **{{ui:modules.pm.projectAccess.ends.workspaceLoses}}** | The rules and webhooks of the whole workspace, API keys that name no project, and shared views and dashboards that name it |
| **{{ui:modules.pm.projectAccess.ends.goesOn}}** | The project's own rules and webhooks, the Slack channels its rules post to, and webhook messages that were already waiting to go out |

5. If somebody on the list should keep their work, go back and choose them too.
6. Click **{{ui:modules.pm.projectAccess.make.submit}}**.

Every public link to the project's roadmap or to one of its pages ends at that moment. Opening the project again brings none of them back.

## What stays as it was

- **What people already read.** An email, a downloaded file, a Slack message and an answer the assistant gave stay with whoever has them.
- **The audit log.** {{ui:modules.pm.projectAccess.ends.auditStays}}
- **Slack.** The project's own rules go on posting to the channels they name, whoever reads those. Change the rule if that is not what you want.
- **Work a rule makes.** A rule of the workspace that makes work items in this project goes on making them.

## Move work into or out of a private project

What is moved takes on who sees the place it goes to. If that changes who sees a page or an intake request, you are told first who loses it and how many gain it, and it moves only once you confirm. A program that moves a work item through the API is asked in the same way. The old key of a moved work item gives people who cannot see the new place the same answer as a key that never existed.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| No **{{ui:modules.pm.projectAccess.make.action}}** button | Your role may not make an open project private | Ask an Owner or Admin of the module |
| A colleague is not in the list to choose from | They have no role in {{ui:modules.names.PM}} | Ask whoever manages members to give them one |
| Somebody still has work in the project after losing it | The project is large and the work is still being taken off them | Look again after a quarter of an hour |
| A person cannot be assigned to an item | They cannot see the project | [Add them to it](../../guide/projects/project-people.md) first |

## Related

- [{{ui:modules.pm.projectAccess.title}}](../../guide/projects/project-people.md)
- [Project settings](../../guide/projects-settings/projects.md)
