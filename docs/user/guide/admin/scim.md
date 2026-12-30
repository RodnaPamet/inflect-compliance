---
route: /t/[tenantSlug]/admin/scim
---

# {{ui:admin.scim.title}}

The {{ui:admin.scim.title}} page lets your identity provider, such as Okta, Microsoft Entra ID or OneLogin, create, update and deactivate this workspace's members for you. Owners and Admins create the token the identity provider signs in with, copy the address it sends to, and revoke tokens that are no longer needed.

## Where to find it

Click **{{ui:nav.admin}}**, the gear icon at the bottom of the sidebar. The {{ui:admin.title}} page opens. Click **{{ui:admin.nav.scim}}**. The breadcrumb reads **{{ui:admin.crumb.dashboard}}** › **{{ui:admin.crumb.admin}}** › **{{ui:admin.scim.crumbSelf}}**.

The strip under the title, **{{ui:admin.identityNav.label}}**, links the four identity pages: **{{ui:admin.identityNav.sso}}**, **{{ui:admin.identityNav.scim}}**, **{{ui:admin.identityNav.entra}}** and **{{ui:admin.identityNav.integrations}}**.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page and see the address and the tokens | Owner, Admin |
| Create a token | Owner, Admin |
| Revoke a token | Owner, Admin |

Editors, Readers, Auditors and AI admins see **{{ui:admin.forbidden.title}}** instead of the page.

## What it is for

SCIM is the standard way an identity provider keeps another system's users in step with its own. Once it is set up, the identity provider adds a person to the workspace when they are assigned the Inflect app, changes their details when they change, and deactivates them when they leave or are unassigned, without anyone opening the [{{ui:admin.members.title}}](members.md) page.

When the identity provider deactivates somebody, the API keys and shared links they made in the workspace stop at once and for good, also if they are activated again later. No dialog can ask first, so Owners and Admins get a notification that says how many stopped. If a system used one of those keys, create a new one for it on the [{{ui:admin.nav.apiKeys}}](api-keys.md) page.

Somebody who already has an Inflect account and no place in your organization is not added at once. They are invited, and join when they accept: see [People who already have an account](#people-who-already-have-an-account).

SCIM manages who is a member. It does not sign anyone in: that is [{{ui:admin.sso.title}}](sso.md).

## What you see

**The status pill**, at the top right: **{{ui:admin.scim.enabled}}** while at least one token is active, **{{ui:admin.scim.notConfigured}}** otherwise.

**{{ui:admin.scim.endpointHeading}}.** The address your identity provider sends to, with a copy button.

**{{ui:admin.scim.tokensHeading}}.** Each active token, with its label, the date it was created, who created it and, once the identity provider has used it, the date it was last used. Below the active tokens, a fold names how many tokens were revoked earlier and lists them, marked **{{ui:admin.scim.revoked}}**, with the date each was revoked. A token created before 29 December 2026 says **{{ui:admin.scim.makerNotRecorded}}**.

**{{ui:admin.scim.setupHeading}}.** The steps to follow in your identity provider, and how roles are given.

## What you can do

### Create a token

1. In {{ui:admin.scim.tokensHeading}}, click **{{ui:admin.scim.tokenBtn}}**.
2. Under **{{ui:admin.scim.tokenLabel}}**, say where it is used, such as Okta SCIM. Left empty, it is called SCIM Token.
3. Click **{{ui:admin.scim.create}}**.

A yellow box, **{{ui:admin.scim.newTokenTitle}}**, shows the token. Click **{{ui:admin.scim.copy}}** and paste it into your identity provider straight away: Inflect keeps only a fingerprint of it, so it is never shown again. Click **{{ui:admin.scim.dismissCopied}}** when you have it.

You can have several active tokens, for example one per identity provider, or a new one while you move off an old one.

### Set up your identity provider

In your identity provider, add a SCIM 2.0 provisioning connector for Inflect, then:

1. Set the SCIM connector base URL to the address under **{{ui:admin.scim.endpointHeading}}**.
2. Set authentication to an HTTP header with the token as a bearer token.
3. Turn on the provisioning actions: create users, update user attributes and deactivate users.
4. Test the connection from your identity provider.

### How roles are given

A person the identity provider adds becomes a **Reader**, unless the identity provider sends a role. It can send **Reader**, **Editor** or **Auditor**. It cannot make anyone an **Admin** or an **Owner**: an Owner or Admin sets those on the [{{ui:admin.members.title}}](members.md) page.

Groups the identity provider pushes can also give roles, through the group mappings on the [{{ui:admin.entra.title}}](entra.md) page.

### People who already have an account

Most people your identity provider adds are new to Inflect: their account is created and they are a member at once. A person who already has an account is treated in one of two ways.

- **They belong here already.** They are a member of another workspace of your organization, or their membership here was deactivated earlier. They are added, or added back, at once.
- **They do not.** Inflect sends them an invitation by email, and nothing else happens until they open its link and accept.

Until an invited person accepts:

- they cannot open the workspace;
- they are listed under **{{ui:admin.members.pendingInvitationsTitle}}** on the [{{ui:admin.members.title}}](members.md) page, not among the members;
- your identity provider shows them as inactive, or reports that they do not match yet. That is expected, and it corrects itself at the first sync after they accept;
- the name your identity provider sends for them is not used. Once they join, they show under the name on their own account.

The invitation carries the role your identity provider sent, or Reader. It lasts 7 days, like any other. To send a new one, or to invite somebody again whose invitation you revoked, provision the person again from your identity provider. No more than five go to the same address in a day.

Unassigning or deactivating the person in your identity provider before they accept withdraws the invitation, and its link stops working.

If you removed somebody from the workspace on the {{ui:admin.members.title}} page and your identity provider provisions them again, they are invited in the same way.

### Revoke a token

Click **{{ui:admin.scim.revoke}}** on the token, then **{{ui:admin.scim.revokeConfirm}}** to confirm. The page says **{{ui:admin.scim.revokedToast}}**, and any identity provider using it is refused from then on. A revoked token cannot be brought back; create a new one.

Creating and revoking a token are both recorded in the [{{ui:admin.auditLog}}](audit-log.md), with who did it and the token's label.

## What happens next

- A token goes on working after the person who created it leaves the workspace, so that your identity provider keeps working. The page then says they have left. Create a new token, give it to the identity provider, and revoke the old one: whoever still holds it can add people to the workspace.
- The identity provider's changes show on the [{{ui:admin.members.title}}](members.md) page. A person it deactivates is marked deactivated and loses access to the workspace; the identity provider can reactivate them later.
- When the identity provider deactivates an AI admin, the workspace's Owners are notified.
- Each invitation sent or withdrawn for your identity provider is recorded in the [{{ui:admin.auditLog}}](audit-log.md), and so is the person joining.
- When the workspace is removed, every SCIM token stops working at once, so the identity provider can no longer add or reactivate anyone in it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:admin.scim.noActive}}** | No token is active, so no identity provider can provision | Create a token |
| **{{ui:admin.scim.errNoPermission}}** | Your role cannot manage SCIM | Ask an Owner or Admin |
| **{{ui:admin.scim.errGenerate}}**, or the server's reason | The token was not created | Try again, or act on the reason |
| **{{ui:admin.scim.errRevoke}}**, or the server's reason | The token was not revoked, and still works | Try again. If the token was already revoked or no longer exists, reload the page |
| **{{ui:admin.scim.errLoad}}** | The page could not read the tokens | Reload the page |
| Your identity provider shows a person as inactive after adding them | They already have an Inflect account and have not accepted their invitation | Ask them to open the link in the invitation email. If it has expired, provision them again |
| Your identity provider reports that a person was invited too many times today | Five invitations went to that address within a day | Wait until the next day, or invite them from the [{{ui:admin.members.title}}](members.md) page |
| **{{ui:admin.forbidden.title}}** | Your role cannot use the admin pages | Ask an Owner or Admin |

## Related

- [{{ui:admin.sso.title}}](sso.md), which signs people in through the same identity provider.
- [{{ui:admin.entra.title}}](entra.md), which maps directory groups to roles.
- [{{ui:admin.members.title}}](members.md), where provisioned members appear.
