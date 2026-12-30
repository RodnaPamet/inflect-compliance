---
route: /t/[tenantSlug]/admin/members
---

# {{ui:admin.members.title}}

The {{ui:admin.members.title}} page lists everyone who belongs to this workspace, with their role and status. Owners and Admins use it to invite people, change what each person can do, sign people out of their devices and end their access.

## Where to find it

Click **{{ui:nav.admin}}**, the gear icon at the bottom of the sidebar. The {{ui:admin.title}} page opens. Under {{ui:admin.section.people}}, click **{{ui:admin.nav.members}}**. The gear appears only for roles that can use the admin pages.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page and see its members, invites and sessions | Owner, Admin |
| Invite someone as an Admin, Editor, Auditor or Reader, and revoke a pending invite | Owner, Admin |
| Change the role of an Admin, Editor, Auditor or Reader, and give or remove a custom role | Owner, Admin |
| Make a member an AI admin, or change an AI admin's role | Owner |
| Change an Owner's role | Owner |
| Deactivate or remove a member who is not an Owner or an AI admin | Owner, Admin |
| Deactivate or remove an Owner or an AI admin | Owner |
| See a member's sessions and sign them out of a device | Owner, Admin |
| Sign an Owner or an AI admin out of a device | Owner |
| Reset another member's MFA | Owner, Admin |
| Reset an Owner's or an AI admin's MFA | Owner |
| Set a member's line of defence | Owner, on every row except their own |
| Set a member's role in {{ui:modules.names.PM}} | Owner, Admin |
| Make a member {{ui:admin.members.moduleRole.roles.OWNER}} of {{ui:modules.names.PM}}, or change the role of one who is | Owner |

Editors, Readers, Auditors and AI admins see **{{ui:admin.forbidden.title}}** instead of the page. An Admin whose membership carries a custom role can do only what that custom role allows, which may not include this page.

A few rules hold whatever your role:

- A workspace always keeps at least one active Owner. The last one cannot be moved to another role, deactivated or removed.
- You cannot change your own role, with one exception: an Owner can move to Admin while another active Owner remains. You cannot deactivate or remove yourself.
- The workspace's only Admin cannot be moved to another role, deactivated or removed.
- This page never makes anyone an Owner. Owner is not offered in either list of roles.
- An Owner or an AI admin never carries a custom role.
- You can give a member a custom role only if you hold every permission it grants.
- Only an Admin member can carry a custom role built on Admin, or one that grants one of the admin permissions kept for Admins. See [{{ui:admin.roles.title}}](roles.md). A member who carries one cannot be moved from Admin to another role until the custom role is changed or taken away.

## What it is for

Use the page to decide who can reach this workspace and what each person can do in it: bring a colleague in, change their role when their job changes, and end their access when they leave. Owners also record each member's line of defence here, which Inflect's auditor-agent features rely on.

## What you see

**The header.** The page title, a count of active members and pending invites, and the **{{ui:admin.members.inviteMember}}** button.

**Messages.** A green message confirms each change. A red message says why a change did not go through. Close either with its cross.

**{{ui:leaverAccess.left.heading}}.** Shown only when there are some: API keys, shared links, tokens and invitations that work, made by people who are no longer members. Each row says who made it, when, and when it was last used, if Inflect knows. What normally goes on without its maker, such as device tokens and questionnaire links sent to suppliers, is folded below the rest.

**The members table.** One row per member, active or deactivated. Removed members are not listed, and the page has no search box.

| Column | What it shows |
| --- | --- |
| {{ui:admin.members.colMember}} | The member's picture or initials, and their name. A dash means their account has no name |
| {{ui:admin.members.colEmail}} | The address they sign in with |
| {{ui:admin.members.colRole}} | Their built-in role. A role you can change shows a small arrow, and its hint reads {{ui:admin.members.clickToChangeRole}}. A role you cannot change has no arrow, and its hint says why. Beside {{ui:roles.PROJECT_GUEST}}, a person of another company, stands how many projects they are in: they are invited, and given another project role, [on a project's own page](../projects/project-people.md). Below somebody's name stands the [firm](../projects-settings/firms.md) they are from, if it was said. A custom role shows as a tag beside the role |
| {{ui:admin.members.colLineOfDefence}} | {{ui:admin.members.lineOfDefence.UNDECLARED}}, {{ui:admin.members.lineOfDefence.FIRST}}, {{ui:admin.members.lineOfDefence.SECOND}} or {{ui:admin.members.lineOfDefence.THIRD}}. For an Owner it is a list on every row except their own |
| {{ui:modules.names.PM}} role | Only in a workspace that has {{ui:modules.names.PM}}: what the member may do in it, {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} or {{ui:admin.members.moduleRole.roles.VIEWER}}. **Default** before a role means that nobody set one, and it follows from the member's role in the workspace |
| {{ui:admin.members.colStatus}} | **ACTIVE** or **DEACTIVATED** |
| {{ui:admin.members.colSessions}} | How many live sessions the member has: devices where they are signed in and the session has neither expired nor been revoked. Click the number to see them |
| {{ui:admin.members.colJoined}} | The date their membership began |

The three-dot menu at the end of a row lists only the actions you can apply to that member:

- **{{ui:admin.members.changeRole}}** opens the role editor in the row, the same as clicking the role. Active members only.
- **{{ui:admin.members.viewSessions}}** opens the member's sessions. Active members only.
- **{{ui:admin.members.resetMfa}}** removes the member's authenticator app and passkeys in this workspace, so they set one up again at their next sign-in. Active members only, never your own row, and on an Owner's or an AI admin's row only for an Owner.
- **{{ui:admin.members.deactivate}}** ends the member's access and keeps their row. Active members only.
- **{{ui:admin.members.remove}}** takes the member out of the workspace. Active and deactivated members.

Your own row never offers {{ui:admin.members.deactivate}} or {{ui:admin.members.remove}}. A row with nothing you can apply to it has no three-dot menu, such as a deactivated Owner's row when you are an Admin.

Tick rows to act on several members at once. The selection bar offers **{{ui:admin.members.deactivate}}** and **{{ui:admin.members.remove}}**.

**{{ui:admin.members.pendingInvitationsTitle}}.** This table appears below the members table while any invite is waiting to be accepted. It shows each invite's {{ui:admin.members.colEmail}}, {{ui:admin.members.colRole}}, {{ui:admin.members.colInvitedBy}} and {{ui:admin.members.colExpires}} date. An invite leaves the list once it is accepted, revoked or expired. The list also holds the people your identity provider asked for who already have an Inflect account of their own: see [{{ui:admin.scim.title}}](scim.md#people-who-already-have-an-account).

**The sessions dialog.** It lists one entry per signed-in device: the browser and system the device reported, or {{ui:admin.members.unknownDevice}}, then its IP address, the date it was last active and a **{{ui:admin.members.revoke}}** button.

## What you can do

### Invite a colleague

Click **{{ui:admin.members.inviteMember}}**. The {{ui:admin.members.inviteFormTitle}} form asks for an {{ui:admin.members.emailLabel}} and a {{ui:admin.members.roleLabel}}: {{ui:roles.ADMIN}}, {{ui:roles.EDITOR}}, {{ui:roles.AUDITOR}} or {{ui:roles.READER}}, starting on {{ui:roles.READER}}. Click **{{ui:admin.members.sendInvite}}**.

The confirmation names the role and says when your colleague gets access: the next time they sign in with Google or Microsoft using the invited address, or, if they sign in any other way, once they open the invite link and accept the invite. It also says whether Inflect emailed the invite, and shows the invite link either way. Click the link to copy it. The page does not show the link again after you close the message. Inviting the same address again replaces the earlier invite, and the old link stops working.

The form does not offer Owner or AI admin. An Owner can make a member an AI admin once they have joined.

### Revoke an invite

Under {{ui:admin.members.pendingInvitationsTitle}}, tick the invites. Choose **{{ui:admin.members.revokeInviteAction}}** from **{{ui:common.table.chooseAction}}**, click **{{ui:common.table.apply}}** beside it, then confirm. The link stops working at once.

### Change a member's role

Click the member's role, or **{{ui:admin.members.changeRole}}** in the row's menu. Choose the new role. An Admin is offered {{ui:roles.ADMIN}}, {{ui:roles.EDITOR}}, {{ui:roles.AUDITOR}} and {{ui:roles.READER}}; an Owner is also offered {{ui:roles.AI_ADMIN}}. Click **{{ui:admin.members.save}}**, or the cross beside it to close without saving. Only active members' roles can be changed.

If your workspace has custom roles, a second list appears below the first. A custom role gives the member its own permissions in place of the built-in role's. To take one away, click the selected custom role again; the list then reads {{ui:admin.members.customRolePlaceholder}}. The second list does not appear when the role is Owner or AI admin.

A custom role that only an Admin member can carry is greyed out in the second list unless the role you chose is {{ui:roles.ADMIN}}; point at it to see why. If the member carries such a custom role and you choose another role than {{ui:roles.ADMIN}}, a note names the custom role and **{{ui:admin.members.save}}** is greyed out until you choose another custom role, or none. Both changes are then saved together.

When you change both the role and the custom role, they are saved together. If either is refused, neither changes: the red message gives the reason, and the row shows what the member holds.

If the member carries a custom role and you choose {{ui:roles.AI_ADMIN}}, a note says that role cannot carry a custom role and **{{ui:admin.members.save}}** is greyed out. Remove the custom role and save first, then change the role. An Owner or AI admin who was given a custom role before that rule applied shows a note and a **{{ui:admin.members.removeCustomRole}}** button. Click it to restore the full built-in role.

### Set a member's line of defence

Owners only. In the {{ui:admin.members.colLineOfDefence}} column, choose the line the member works in. Broadly, the first line runs the business and its controls, the second line oversees risk and compliance, and the third line is internal audit. The change saves at once, and a message confirms it. Choose {{ui:admin.members.lineOfDefence.UNDECLARED}} to clear it.

Inflect's auditor-agent features read this value. The person who owns an auditor agent must be on the second line, and the auditor's workpapers are reviewed by third-line members. {{ui:admin.members.lineOfDefence.UNDECLARED}} counts as no line at all.

You cannot set your own line; another Owner sets it. If the member owns an auditor agent and the change leaves that agent without an independent owner, the change still goes through, and the confirmation says how many findings were raised. Deactivating or removing a member who owns an auditor agent raises the same finding.

### Set a member's role in {{ui:modules.names.PM}}

{{ui:modules.names.PM}} has roles of its own, apart from the workspace's. In the **{{ui:modules.names.PM}} role** column, choose what an active member may do in it. The change saves at once, and a message confirms it.

Until somebody chooses, the role follows from the one in the workspace:

| Role in the workspace | Role in {{ui:modules.names.PM}} |
| --- | --- |
| {{ui:roles.OWNER}} | {{ui:admin.members.moduleRole.roles.OWNER}} |
| {{ui:roles.ADMIN}} | {{ui:admin.members.moduleRole.roles.ADMIN}} |
| {{ui:roles.EDITOR}} | {{ui:admin.members.moduleRole.roles.MEMBER}} |
| {{ui:roles.READER}}, {{ui:roles.AUDITOR}} | {{ui:admin.members.moduleRole.roles.VIEWER}} |
| {{ui:roles.AI_ADMIN}} | {{ui:admin.members.moduleRole.none}} |

An Owner of the workspace is always {{ui:admin.members.moduleRole.roles.OWNER}} of {{ui:modules.names.PM}}, so their row offers no choice. Only an Owner can make somebody else {{ui:admin.members.moduleRole.roles.OWNER}} of it. To go back to the role that follows from the workspace, choose the first entry, which begins with **Default**. A group of your company directory can [give the role](entra.md) too.

### Sign a member out of a device

Click the number in the member's {{ui:admin.members.colSessions}} column, or **{{ui:admin.members.viewSessions}}** in the row's menu. Click **{{ui:admin.members.revoke}}** beside the device. The **{{ui:admin.members.revokeSessionConfirmTitle}}** dialog opens: click **{{ui:admin.members.revokeSessionConfirmLabel}}**. The device is signed out on its next request, and the entry leaves the list.

Only an Owner can revoke an Owner's or an AI admin's sessions. Anyone else sees their sessions without a **{{ui:admin.members.revoke}}** button, and the dialog reads {{ui:admin.members.sessionsOwnerOnly}}

Revoking a session does not stop the member signing in again. To end their access, deactivate them.

### Reset a member's MFA

When a member has lost their authenticator app or passkey and has no other second step, choose **{{ui:admin.members.resetMfa}}** in their row's menu and confirm **{{ui:admin.members.resetMfaTitle}}** The member gets an email saying you reset it, and the next time they sign in to the workspace they set up an authenticator app or a passkey again. If they had not set one up, the page says there was nothing to reset. You reset your own MFA on your [{{ui:mfa.pageTitle}}](../account/mfa.md) page, not here.

### Deactivate or remove members

Choose **{{ui:admin.members.deactivate}}** or **{{ui:admin.members.remove}}** in the row's menu. A dialog names the member and says what the action does: click **{{ui:admin.members.deactivate}}** or **{{ui:admin.members.remove}}** in it to go ahead, or **{{ui:common.cancel}}** to leave the member as they are. For several members, tick their rows, choose the action from **{{ui:common.table.chooseAction}}**, click **{{ui:common.table.apply}}**, then confirm. Members that cannot be changed are listed in the red message with the reason, and the others go ahead.

Deactivating keeps the member's row, marked **DEACTIVATED**. Removing takes the row off the page. An Admin is not offered either action on an Owner's or an AI admin's row, and nobody is offered them on their own row. Removing a {{ui:roles.PROJECT_GUEST}} ends their access to every project they are in, and the dialog says so. When you deactivate several members at once, the confirmation says they lose access and keep their records.

The dialog also lists what the person made here. An API key is shown with its first characters and when it was last used, so that you can tell which system uses it. If you may not open something, you see how many there are and not their names:

- **What stops at once, for good:** their API keys, the audit pack links they shared, the invitations they sent that nobody has accepted, links to quotes, public links to projects and pages, and import connections. Inviting the person back does not bring any of it back.
- **What goes on working:** the directory sync (SCIM) token, device tokens, questionnaire links sent to suppliers, and keys of connected agents and scanners. The workspace, a supplier or another system needs these. After the person has left, you find them under **{{ui:leaverAccess.left.heading}}** on this page. If the person may still hold a copy of a token, replace it.

If a system still uses one of the keys, cancel, create a new key for it and switch it over first. When you ticked several people, the dialog also says how many of them are skipped, because you cannot end their membership here.

If the dialog cannot read the list, it says so. The keys and links still stop when you continue. Changing a member's role stops nothing.

### Stop what people who left still have

Keys and links made by people who left before 29 December 2026 did not stop by themselves. Under **{{ui:leaverAccess.left.heading}}**:

- For an API key a system still uses, create a new key and switch the system to it first. Then click **{{ui:leaverAccess.left.revoke}}** beside the old one and confirm. Do the same for a link somebody still needs.
- **{{ui:leaverAccess.left.replace}}**, beside a directory sync (SCIM) token, takes you to the [{{ui:admin.scim.title}}](scim.md) page. Create a new token there, give it to your identity provider, and only then revoke the old one: revoking it first stops the sync for the whole company.
- **{{ui:leaverAccess.left.open}}** takes you to the page where the others are stopped.
- What is folded needs nothing from you. Stopping a device token stops every device that reports with it.

## What happens next

- Every invite, revoked invite, role change, custom-role change, line-of-defence change, deactivation, removal and revoked session is recorded in the workspace's audit log, naming who made it. Open it from **{{ui:admin.auditLog}}** on the {{ui:admin.title}} page.
- An invite lasts 7 days and works once. When your colleague accepts it, they appear in the members table as **ACTIVE** with the invite's role.
- A deactivated member loses access the next time they open a page or take an action. To let them back in, invite them again. They return with the role you choose in the invite, and with any custom role they carried before. That custom role, not the invite's role, then decides what they can do, so the invite is refused if it grants permissions you do not have. If they were an Admin carrying a custom role only an Admin member can carry, invite them as an Admin, or the invite is refused.
- What an Owner or Admin gave the member beyond their role does not come back with them: their line of defence, their payroll and bank access, and any role in a module, such as a project management role. All three are cleared when the member is deactivated, and also when your company directory or an access review ends their access. The audit log entry says what was cleared. Give the member what they still need once they are back.
- A removed member's Inflect account is not deleted, only their place in this workspace. To bring them back, invite them again.
- The member's API keys and shared links stop however their membership ends: on this page, through your company directory, when an access review closes, or when they leave the organization. The audit log entry **Keys and links of a leaver stopped** says how many of each kind. When your directory ended the membership, Owners and Admins also get a notification, because nobody saw a dialog first.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:admin.forbidden.title}}** | Your role cannot use the admin pages | Ask an Owner or Admin |
| **{{ui:admin.members.failedLoadMembers}}** in place of the members table, with the reason below it | The member list did not load | Click **{{ui:common.error.tryAgain}}**, or reload the page |
| **Cannot demote the last OWNER. Promote another OWNER first.**, **Cannot deactivate the last OWNER.** or **Cannot remove the last OWNER. Promote another OWNER first.** | This member is the workspace's only active Owner | Keep them as an active Owner |
| **Cannot remove the last admin. Promote another member first.** or **Cannot deactivate the last admin.** | This member is the workspace's only Admin | Make another member an Admin first |
| **Cannot demote yourself. Ask another admin to change your role.**, **Cannot deactivate your own membership. Ask another admin.** or **Cannot remove your own membership. Ask another admin.** | You changed your own role, or ticked your own row among several members | Ask another Owner or Admin |
| **Only OWNERs can deactivate an OWNER membership.**, **Only OWNERs can remove an OWNER membership.**, **Only an OWNER can deactivate an AI_ADMIN membership.** or **Only an OWNER can remove an AI_ADMIN membership.** | You ticked an Owner or an AI admin among several members | Ask an Owner |
| A message that starts **Cannot grant permissions you do not hold** | The change would give the member permissions you do not have: through the role, the custom role, or the built-in role that comes back when a custom role is taken away. The message names them | Ask someone who holds those permissions to make the change |
| A message that the custom role can only be carried by an Admin membership | The custom role is built on Admin, or grants a permission only an Admin member can use, and the member is not, or would no longer be, an Admin | Choose another custom role, or keep the member an Admin. To move them off Admin, change or remove the custom role first |
| **User is already a member of this tenant** | That address belongs to an active member | Change their role in the members table instead |
| A message starting **Too many requests** after an invite | You tried to send more than 20 invites for this workspace from your network within an hour | Wait for the time the message gives |
| **{{ui:admin.members.roleChangeFailed}}**, **{{ui:admin.members.deactivationFailed}}**, **{{ui:admin.members.removalFailed}}** or **{{ui:admin.members.inviteFailed}}** | The change did not go through | Reload the page and try again |
| **{{ui:admin.members.lineOfDefenceFailed}}** | The line of defence was not saved | Reload the page and try again |
| A message that the {{ui:modules.names.PM}} role could not be changed, or that it changed meanwhile | The role was not saved, or somebody else set it at the same moment | Reload the page and try again |
| **{{ui:admin.members.noActiveSessionsTitle}}** in the sessions dialog | The member is not signed in on any device | Nothing to revoke |
| **{{ui:admin.members.failedLoadSessions}}** | The sessions dialog could not load | Close it and open it again |

The how-to [Change a member's role](../../how-to/set-up/change-a-members-role.md) lists more of the messages the role editor can show.

## Related

- [Invite a colleague](../../how-to/set-up/invite-a-colleague.md), step by step, including what your colleague sees.
- [Change a member's role](../../how-to/set-up/change-a-members-role.md), which also covers deactivating and removing members.
- [{{ui:admin.apiKeys.pageTitle}}](api-keys.md), for the keys members have created.
- Custom roles are created on the **{{ui:admin.nav.roles}}** page, under {{ui:admin.section.people}} on the {{ui:admin.title}} page.
