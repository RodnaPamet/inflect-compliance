# Set up a client

Each company your firm audits has a workspace of its own, a client, under your firm. Open one from your firm's console, then put the staff who will work on the audit on it.

## Before you start

- You need to be a {{ui:roles.audit.OWNER}} or a {{ui:roles.audit.ADMIN}} of the firm. The **{{ui:org.clients.newClient}}** button and the **{{ui:org.clients.team}}** buttons appear for those roles only.
- Decide on the client's name, and on the short name used in its web address. The short name can be lowercase letters, numbers and dashes.
- If you know it, have the client's financial year end ready. You can also set it later.
- To put a staff member on the client, they must already belong to your firm as an {{ui:orgRoles.audit.ORG_READER}}. Invite them from {{ui:org.nav.members}} in the firm's console first.

## Steps

1. Open your firm's console: open the workspace switcher at the top of the page and choose your firm under {{ui:common.ui.switcherOrganizations}}.
2. In the sidebar, under {{ui:org.nav.firm}}, click **{{ui:org.nav.clients}}**. The {{ui:org.clients.title}} page lists your firm's clients, with each one's financial year end.
3. Click **{{ui:org.clients.newClient}}**. The {{ui:org.newClient.title}} form opens.
4. In **{{ui:org.newTenant.nameLabel}}**, type the client's name, up to 120 characters.
5. Check **{{ui:org.newTenant.slugLabel}}**. It is filled in from the name; change it if you want a different web address.
6. Optionally, under **{{ui:financialYearEnd.title}}**, choose the month and then the day. Choose both or neither.
7. Click **{{ui:org.newClient.create}}**.

The client's workspace opens on its dashboard. It starts with no framework: install what the engagement needs, if anything.

## Put your staff on the client

Partners and managers reach every client already. A staff member reaches a client only once you put them on it.

1. On the {{ui:org.clients.title}} page, find the client and click **{{ui:org.clients.team}}** in its row. A panel opens listing the {{ui:org.clientTeam.assignedHeading}}.
2. In **{{ui:org.clientTeam.addLabel}}**, choose the staff member. You can search by name or email address.
3. Click **{{ui:org.clientTeam.assign}}**. They join the list, and become an {{ui:roles.audit.AUDITOR}} in the client's workspace.

To take a staff member off the client, click **{{ui:org.clientTeam.remove}}** beside their name. A message lets you click **{{ui:org.clientTeam.undo}}** for a few seconds. After that, they lose access to the client at once. If they made keys or links there that work, a dialog lists them first and says which stop.

## Choose how long the client's files are kept

Without a period, the files the client uploads are kept. If your firm deletes them after a number of years, set that for each client. You need to be a {{ui:roles.audit.OWNER}} or a {{ui:roles.audit.ADMIN}}.

1. Open the client's workspace and click **{{ui:nav.admin}}**, the gear icon at the bottom of the sidebar.
2. Under {{ui:admin.section.people}}, click **{{ui:admin.nav.members}}**, and scroll to **{{ui:admin.clientPeople.retention.title}}**.
3. In **{{ui:admin.clientPeople.retention.label}}**, choose from 1 to 15 years after the upload, or {{ui:admin.clientPeople.retention.none}}.
4. Click **{{ui:admin.clientPeople.retention.save}}**. If some files are already older than that, a message says how many would go. Click **{{ui:admin.clientPeople.retention.confirmLabel}}** to go ahead, or close the message to change nothing.

What the period does:

- A file on a request is deleted once it is past the period and the request is cancelled, or its audit is completed or cancelled. A file on an open request of a live audit is never deleted. The request keeps the file's name and the day it was deleted. Your template files are deleted the same way.
- Data already imported from a file stays with its audit until somebody deletes it.
- A file you accepted into the evidence register is archived when it passes the period, and deleted 365 days later. The file itself is kept until its audit is over too. If somebody set or cleared the date on that record by hand, their choice is kept. If somebody replaces the file on that record, the years are counted from the day the new file was uploaded.
- Web links the client added are not files, and stay.
- The client is not shown the period or any deletion date. After a file is deleted, they see its name and that it is no longer kept.

You can change or remove the period later. Files that were already deleted do not come back.

## What happens next

- You are the client's owner. The firm's other partners and managers can work in it too.
- The client appears on the {{ui:org.clients.title}} page and on the {{ui:firmDashboard.title}}. A staff member sees only the clients they are on.
- To set or change the financial year end later, open the client's workspace and click **{{ui:nav.admin}}**, the gear icon at the bottom of the sidebar. The setting is on the {{ui:admin.title}} page.
- A staff member also loses access to a client when they leave the firm. If they become a partner or a manager, they reach every client through the firm instead.
- When a partner or manager leaves the firm, the keys they made in each client stop, and so do the links to audit packs they shared. The dialog lists them before you confirm. A token on the {{ui:admin.nav.scim}} page goes on: replace it in each client they worked on, because whoever holds it can add people to the client.
- Keys and links of people who left before 29 December 2026 still work. The {{ui:admin.members.title}} page of each client lists them, for you to stop.
- Next, invite the people at the client who will answer your requests. See [Invite the client's people](invite-client-people.md).

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| No **{{ui:org.clients.newClient}}** button on the {{ui:org.clients.title}} page | You are not a partner or manager of the firm | Ask a partner or manager to open the client |
| {{ui:org.newClient.yearEndIncomplete}} | You chose a month for the year end but no day | Choose the day, or clear the month by choosing {{ui:financialYearEnd.notSet}} |
| **A tenant with slug '…' already exists** | Another workspace already uses that web address | Change the {{ui:org.newTenant.slugLabel}} and click **{{ui:org.newClient.create}}** again |
| {{ui:org.newTenant.tenantCreationFailed}} | The client was not created | Try again |
| {{ui:org.clientTeam.noStaff}} in the team panel | Every staff member is on this client already, or the firm has no staff yet | Invite staff from {{ui:org.nav.members}} in the firm's console |
| **That person is already a member of this client’s workspace.** | The person already belongs to the client's workspace in another way | There is nothing to assign. To see how they belong, open the client's workspace and check its {{ui:admin.nav.members}} page |
| {{ui:org.clientTeam.removeFailed}} | The staff member is still on the client | Try again |
