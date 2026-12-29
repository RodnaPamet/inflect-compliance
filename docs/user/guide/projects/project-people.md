---
route: /t/[tenantSlug]/pm/projects/[projectKey]/people
---

# {{ui:modules.pm.projectAccess.title}}

A project is open or private. Everybody with a role in {{ui:modules.names.PM}} can see an open one. A private one is seen only by the people in it and by the Owners. A guest, who is a person of another company, sees only the projects they were invited to. This page says which it is, lists its people and its guests, and is where both are changed.

## Where to find it

Open a [project](project-detail.md) and click **{{ui:modules.pm.projectAccess.whoCanSee}}** at the top. The same link stands on every work item of the project, and in the row's menu in the [project settings](../projects-settings/projects.md).

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read the page | Whoever sees the project |
| Make an open project private | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Change who sees a private project, or open it | {{ui:admin.members.moduleRole.roles.OWNER}}. An {{ui:admin.members.moduleRole.roles.ADMIN}} who is in the project. The {{ui:admin.members.moduleRole.roles.MEMBER}} who made it private, while they are in it |
| Leave a private project | Whoever is in it |
| Invite a guest, change what they may do, end their access | {{ui:admin.members.moduleRole.roles.OWNER}}. An {{ui:admin.members.moduleRole.roles.ADMIN}} who sees the project |

An Owner sees every private project, in it or not, so that somebody can help when its people leave. An Admin who is not in a private project does not see it.

Being in a project gives nobody a new role. A {{ui:admin.members.moduleRole.roles.VIEWER}} who is in it still only reads.

## What it is for

Use it for work that not everybody should read: a reorganisation, a negotiation, a complaint, a client who asked for it.

## What you see

For an open project, one sentence. For a private one, the word **{{ui:modules.pm.projectAccess.private}}** with a lock, and the list of who sees it: its people first, then the Owners who are not in it.

A deactivated person stays in the list, marked **{{ui:modules.pm.projectAccess.away}}**, and sees the project again once they are reactivated. Where your organization's plan counts seats, somebody without one is marked **{{ui:modules.pm.projectAccess.noSeat}}** in the same way. Somebody removed from the workspace leaves the list for good.

Below stand the project's **{{ui:modules.pm.guests.list.heading}}**, if it has any or you may invite one: each with what they may do, since when, and who let them in. Whoever may invite also sees the guests' addresses and the invitations that wait.

The firm somebody is from stands beside their name, if [it was said](../projects-settings/firms.md).

The word **{{ui:modules.pm.projectAccess.private}}** stands beside the project's name on its pages, in lists, and wherever you choose a project.

## What you can do

**Make it private.** Click **{{ui:modules.pm.projectAccess.make.action}}**, choose who will see it, and click **{{ui:modules.pm.projectAccess.make.next}}**. The next step says, by number, what this ends and what goes on. Nothing changes until you confirm there. [Make a project private](../../how-to/projects/make-a-project-private.md) goes through it.

**Add people.** Click **{{ui:modules.pm.projectAccess.add.action}}**. They see the project with everything written in it so far.

**Take somebody out.** Click **{{ui:modules.pm.projectAccess.takeOut.action}}** beside their name. You are told first what they hold in the project: the open work items assigned to them, the reviews that wait for them, what they watch. Those are taken off them.

**Leave.** Click **{{ui:modules.pm.projectAccess.leave.action}}** beside your own name. An Owner, or an Admin who is in the project, has to put you back.

**Open it to everybody.** Click **{{ui:modules.pm.projectAccess.openIt.action}}**. Everybody with a role in {{ui:modules.names.PM}} then sees it, with everything written in it while it was private. Its list of people is cleared. Its guests stay as they are.

**Let in somebody from another company.** Click **{{ui:modules.pm.guests.invite.action}}**. [Invite a guest to a project](../../how-to/projects/invite-a-guest-to-a-project.md) goes through it, and through changing and ending their access. An Owner of the module has to [allow guests](../projects-settings/guests.md) first.

A project can hold 500 people and 50 guests, and a workspace 2,000 private projects.

## What happens next

Whoever lost the project no longer finds it, its work items, its pages or anything that came from them. A page of it that they have open closes within seconds. Their notifications about it are gone.

Taking their work off them begins at once and can take some minutes in a large project. Each change stands in the work item's history. Closed work items keep the names of who did them. A review that loses its last reviewer stays open and says so.

Everybody who has no access gets the same answer as for a project that does not exist.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| No button to change anything | You may read who sees the project and not change it | Ask an Owner of the module |
| {{ui:modules.pm.projectAccess.previewFailed}} | The numbers could not be read, so nothing was asked of you | Close the window and try again |
| A message that somebody cannot be put in | They left the workspace, or have no role in {{ui:modules.names.PM}} | Give them a role first |
| Page not found | No project has this prefix, or you are no longer in it | Ask whoever runs the project, or an Owner of the module |

## Related

- [Make a project private](../../how-to/projects/make-a-project-private.md)
- [Invite a guest to a project](../../how-to/projects/invite-a-guest-to-a-project.md)
- [One project](project-detail.md)
- [Project settings](../projects-settings/projects.md)
