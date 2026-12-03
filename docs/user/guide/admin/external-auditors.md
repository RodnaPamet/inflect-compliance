---
route: /t/[tenantSlug]/admin/external-auditors
---

# {{ui:admin.externalAuditors.title}}

The {{ui:admin.externalAuditors.title}} page is where you give an auditor from outside your organisation read-only access to chosen parts of the workspace, for a set time. You invite them, choose what they see, change it while the audit runs, and revoke it when it ends.

An External auditor signs in to a separate workspace of their own. They see only the areas you share, until the day you choose. They never see the rest of the product, and nothing they see names your people.

## Where to find it

Click **{{ui:nav.admin}}** at the bottom of the sidebar. Under {{ui:admin.section.people}}, click **{{ui:admin.nav.externalAuditors}}**. The breadcrumb reads **{{ui:admin.crumb.dashboard}}** › **{{ui:admin.title}}** › **{{ui:admin.externalAuditors.title}}**.

The old auditor list's address under {{ui:nav.audits}} brings you here too, and the page then says: {{ui:admin.externalAuditors.movedNotice}}

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page, invite, change and revoke | Owner, Admin |

Editors, Readers, Auditors and AI admins see **{{ui:admin.forbidden.title}}**.

## What you see

A table with one row for each External auditor, invitations included:

| Column | What it shows |
| --- | --- |
| {{ui:admin.externalAuditors.col.auditor}} | Their name, or their email until they accept |
| {{ui:admin.externalAuditors.col.state}} | Where their access stands |
| {{ui:admin.externalAuditors.col.areas}} | The areas they can read, and whether they can download evidence files |
| {{ui:admin.externalAuditors.col.scope}} | {{ui:admin.externalAuditors.scope.WORKSPACE}}, or the number of audit cycles |
| {{ui:admin.externalAuditors.col.expires}} | The last day of access |

| State | Meaning |
| --- | --- |
| {{ui:admin.externalAuditors.state.INVITED}} | The invitation is waiting to be accepted |
| {{ui:admin.externalAuditors.state.INVITE_EXPIRED}} | The invitation was not accepted within 7 days |
| {{ui:admin.externalAuditors.state.ACTIVE}} | They can sign in and read what you shared |
| {{ui:admin.externalAuditors.state.INACTIVE}} | Their membership was deactivated |
| {{ui:admin.externalAuditors.state.EXPIRED}} | The last day of access has passed |
| {{ui:admin.externalAuditors.state.REVOKED}} | You revoked the access |
| {{ui:admin.externalAuditors.state.CLOSED}} | The invitation ended without being accepted |

Above the table, **{{ui:admin.externalAuditors.template.heading}}** shows what a new invitation starts from.

## What you can do

**Invite an External auditor.** Click **{{ui:admin.externalAuditors.invite.button}}**. Enter their email address, then choose:

- **{{ui:admin.externalAuditors.form.areas}}**: tick each area they may read. Evidence also offers **{{ui:admin.externalAuditors.form.download}}**; no other area does.
- **{{ui:admin.externalAuditors.form.scope}}**: **{{ui:admin.externalAuditors.scope.WORKSPACE}}**, or **{{ui:admin.externalAuditors.scope.CYCLES}}**. With audit cycles, they see only the controls in those cycles' frameworks and what links to them.
- **{{ui:admin.externalAuditors.form.expiry}}**: access ends at the end of that day, at most a year from today.

Click **{{ui:admin.externalAuditors.invite.submit}}**. They get an email with a link; the page also shows the link, so you can send it yourself. Only the invited email address can accept it.

**Change what someone sees.** Click their row, change the areas, scope or last day, and click **{{ui:admin.externalAuditors.sheet.save}}**. The change applies the next time they open a page.

**Revoke access.** Click their row, then **{{ui:admin.externalAuditors.revoke.button}}**, and confirm. They keep their membership but see nothing from this workspace from then on. Revoked access cannot be restored: to give access again, remove them on [{{ui:admin.nav.members}}](members.md) and invite them again.

**Change the default.** Click **{{ui:admin.externalAuditors.template.button}}** and choose the areas, scope and number of days a new invitation starts from. It does not change anyone's existing access.
