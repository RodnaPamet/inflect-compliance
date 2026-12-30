# Invite the client's people

The people at the client company who answer your requests are client users. Invite each one from the {{ui:admin.clientPeople.title}} section of the client workspace's members page, and choose their level. They join by signing in with the email address you invited.

## Before you start

- You need to be a {{ui:roles.audit.OWNER}} or a {{ui:roles.audit.ADMIN}}. The {{ui:admin.clientPeople.title}} section appears for those roles only, and only in a client's workspace under an audit firm.
- Have the person's email address ready, the one they will sign in with. The invitation works only for that address.
- Decide on their level:
  - A **{{ui:admin.clientPeople.level.MANAGER}}** sees every request sent to the company, and can add colleagues to a request. Adding a colleague never takes anybody off it.
  - A **{{ui:admin.clientPeople.level.CONTRIBUTOR}}** sees and answers only the requests sent to them.
  - Either level can upload files and add web links, submit, and comment, on a request sent to them.
- A person who already belongs to this workspace in another role, for example one of your firm's staff, cannot be invited as a client user. One person is never both the firm's and the client's in one workspace.

## Steps

1. Open the client's workspace. For example, click its name on the {{ui:org.clients.title}} page of your firm's console.
2. Click **{{ui:nav.admin}}**, the gear icon at the bottom of the sidebar. The {{ui:admin.title}} page opens.
3. Under {{ui:admin.section.people}}, click **{{ui:admin.nav.members}}**.
4. Scroll to the {{ui:admin.clientPeople.title}} section and click **{{ui:admin.clientPeople.inviteButton}}**. The {{ui:admin.clientPeople.invite.title}} dialog opens.
5. In **{{ui:admin.clientPeople.invite.email}}**, type the person's email address.
6. Under **{{ui:admin.clientPeople.invite.level}}**, choose **{{ui:admin.clientPeople.level.MANAGER}}** or **{{ui:admin.clientPeople.level.CONTRIBUTOR}}**. The dialog starts on {{ui:admin.clientPeople.level.CONTRIBUTOR}}.
7. Click **{{ui:admin.clientPeople.invite.submit}}**.
8. The dialog says {{ui:admin.clientPeople.invite.emailed}} and shows the {{ui:admin.clientPeople.invite.link}}. If it says the invitation was not emailed, copy the link and send it to the person yourself. Copy it before you click **{{ui:admin.clientPeople.invite.done}}**, because the page does not show it again.

## What happens next

- The invitation email is written in your language, the language you are using Inflect in, not the workspace's.
- The invitation appears under {{ui:admin.clientPeople.pendingTitle}}, with its level and its {{ui:admin.clientPeople.columns.expires}} date. An invitation lasts 7 days.
- The person opens the link and signs in with the invited address. They become a client user at the level you chose, and appear in the {{ui:admin.clientPeople.title}} list as {{ui:admin.clientPeople.status.active}}.
- A client user always signs in with a second step, a code from an authenticator app or a passkey, whatever the workspace's own multi-factor setting says, and whichever way they sign in. On their first sign-in they set one up before they reach anything.
- Inviting the same address again, while the invitation is waiting, sends a new invitation with the level you choose now.
- Every other email a client user gets about your requests is in the workspace's language, which a partner or manager sets under {{ui:workspaceLanguage.title}} on the client's {{ui:admin.title}} page. When you send a request, you choose whether the people asked are emailed. See [Send evidence requests](send-evidence-requests.md).

## Change a client user's level

1. In the {{ui:admin.clientPeople.title}} list, open the **{{ui:admin.clientPeople.columns.level}}** list in the person's row.
2. Choose the new level.

A message confirms the change, and it takes effect straight away. The change is recorded in the workspace's audit log.

## Reset a client user's sign-in code

If a client user has lost the phone or app that gives them their code, reset it.

1. In the {{ui:admin.clientPeople.title}} list, click **{{ui:admin.members.resetMfa}}** in the person's row. The dialog {{ui:admin.clientPeople.resetMfaTitle}} opens.
2. Click **{{ui:admin.members.resetMfa}}** to confirm.

The person sets up an authenticator app or a passkey again the next time they sign in, and gets an email saying you did this. If they had not set one up yet, the message says there was nothing to reset.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| **This person already belongs to this workspace in another role, so they cannot be invited as a client.** | The address belongs to somebody in this workspace who is not a client user, such as one of your firm's staff | Invite them with another address, if they are really the client's |
| **User is already a member of this tenant** | The address belongs to an active client user here | There is nothing to invite. To change what they can see, change their level |
| **A pending invitation for this address is for another role. Revoke it on the Members page first.** | An invitation to this address is waiting, for one of your firm's roles | Revoke that invitation under {{ui:admin.members.pendingInvitationsTitle}} on the same page, then invite the person as a client user |
| **Too many requests. Retry after … seconds.** | The workspace has sent its 20 invitations for this hour | Wait for the time the message gives, then try again |
| {{ui:admin.clientPeople.invite.failed}} | The invitation was not sent | Try again |
| {{ui:admin.clientPeople.levelFailed}} | The level did not change | Try again |
| {{ui:admin.members.mfaResetFailed}} | The code was not reset | Try again |
| The person opens the link and sees {{ui:invite.notAvailableTitle}} | The invitation expired or was already used, a newer one to the same address replaced it, or the person who sent it no longer works on this client | Invite them again and send the new link |
