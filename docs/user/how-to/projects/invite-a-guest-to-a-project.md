# Invite a guest to a project

Let a person of another company work in one project of {{ui:modules.names.PM}}, the project module. They see that project, with everything written in it so far, and nothing else of your workspace.

## Before you start

- You need the {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} role in {{ui:modules.names.PM}}, and you have to see the project.
- An Owner of the module has to [allow guests](../../guide/projects-settings/guests.md) first.
- Read the project as the guest will. Comments, descriptions, pages, files and filed status reports are all open to them. If something is not for them, move it to another project first.
- The person must not be a member of the workspace. Colleagues need no invitation: [add them to the project](../../guide/projects/project-people.md) instead.

## Invite

1. Open the project and click **{{ui:modules.pm.projectAccess.whoCanSee}}**.
2. Under **{{ui:modules.pm.guests.list.heading}}**, click **{{ui:modules.pm.guests.invite.action}}**.
3. Write the person's address. The invitation opens only for whoever signs in with exactly this address.
4. Choose the project role. Begin with the least they need. You can change it at any time.
5. Under **{{ui:modules.pm.guests.invite.firm}}**, choose the company they are from, or type its name to add it. It stands beside their name in every project, and other guests of a shared project read it too. You can leave it out, and [say it later](../../guide/projects-settings/firms.md).
6. Click **{{ui:modules.pm.guests.invite.submit}}**.

They get an email with a link that can be used once, within seven days. It is written in the language you use. If no email could be sent, you see the link instead, this one time. Copy it and send it yourself.

Somebody who is a guest of another project of yours needs no new invitation. They can open this project at once, and an email tells them.

When they accept, they sign in and set up an authenticator app. Every guest signs in with a code from it.

## Change what they may do

On the same page, click **{{ui:modules.pm.guests.change.action}}** beside their name, choose another project role and save it. It counts from their next click, and they get an email about it.

## Take an invitation back

Under **{{ui:modules.pm.guests.list.waitingHeading}}**, click **{{ui:modules.pm.guests.withdraw.action}}**. If it opens another project too, it goes on opening that one.

## End their access

1. Click **{{ui:modules.pm.guests.end.action}}** beside their name.
2. Read what they hold in the project: work items assigned to them and reviews that wait for them. These are taken off them.
3. Click **{{ui:modules.pm.guests.end.submit}}**.

They stop seeing the project at once. What they wrote stays, with their name. If it was their last project, they leave the workspace too, and the dialog says so before you confirm.

To end all their projects together, somebody who manages members can remove them on the [Members page](../../guide/admin/members.md). It shows how many projects each guest is in.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| No **{{ui:modules.pm.guests.invite.action}}** button | Guests are turned off, the project is archived, or your role may not invite | Ask an Owner of the module. If the page says that this deployment has no guests, ask whoever runs it |
| {{ui:modules.pm.guests.list.dead}} | The invitation waits and opens nothing. Often whoever sent it may no longer invite, or has no seat in {{ui:modules.names.PM}} now | Invite the person again. If the sender gets their seat back in time, the invitation works again |
| They say the invitation was sent to another address | They signed in with an address you did not invite, and the invitation is used up | Invite them again, at the address they sign in with |
| There are as many guests as there may be | The number of guests is limited | End somebody's access, take back an invitation, or ask an Owner about more seats |

## Related

- [Work in a project as a guest](work-in-a-project-as-a-guest.md), which you can send them
- [{{ui:modules.pm.projectAccess.title}}](../../guide/projects/project-people.md)
