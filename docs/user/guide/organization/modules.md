---
route: /org/[orgSlug]/modules
---

# {{ui:org.modules.heading}}

The {{ui:org.modules.heading}} page shows which modules the organization holds, {{ui:modules.names.CRM}}, {{ui:modules.names.ERP}} and {{ui:modules.names.PM}}, and how the plan of each stands. Here an Owner or Admin gives people a seat, and decides which workspace uses which module.

## Where to find it

Open the organization. In the sidebar, under {{ui:org.nav.manage}}, click **{{ui:org.nav.modules}}**. The item appears only for Owners and Admins. An audit firm's organization has no such page.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page | Owner, Admin |
| Give a seat, or release one | Owner, Admin |
| Switch a module off for a workspace, or on again | Owner, Admin |
| Start a trial, where one is offered | Owner |
| Pay for a plan by card, where that is offered, and change or cancel it | Owner |

A Reader who opens the page's address gets **{{ui:org.forbidden.title}}**, saying who manages the modules.

## What it is for

Three things have to be true before a person can work in a module, and this page shows all three:

1. **The organization holds the module.** Whoever runs your Inflect installation gives it to the organization. Nobody can do that here.
2. **Its plan is in full use.** A self-hosted installation needs no plan: every module the organization holds is open in full.
3. **The module is on in the workspace,** and, where the plan counts seats, the person has one.

What a person may do inside the module is another question. For {{ui:modules.names.PM}} it is set on each workspace's [{{ui:admin.members.title}}](../admin/members.md) page.

## What you see

**{{ui:org.modules.plans.title}}.** A row for each plan, with a badge that says how it stands, the modules in it, the number of seats, and the dates that matter: when a trial ends, until when full use continues, and until when the data can be exported after the plan has ended. Where no trial can be started, the row says why.

**{{ui:org.modules.terms.title}}.** One row for each module the organization holds:

| Badge | What it means |
| --- | --- |
| **{{ui:org.modules.terms.access.FULL}}** | People can read and change everything their role allows |
| **{{ui:org.modules.terms.access.READ_ONLY}}** | Everything can still be read, and nothing changed. This is what a trial or a plan that ran out becomes first |
| **{{ui:org.modules.terms.access.NONE}}** | The module's pages are closed. Its records are kept, and a workspace's Owner may be able to export them for a time |

A smaller badge beside it gives the reason, and **{{ui:org.modules.terms.exportOpen}}** appears while the export is open.

**{{ui:org.modules.seats.title}}.** {{ui:org.modules.seats.description}} For each module that is sold by the seat you see how many seats are taken, how many are held for invitations, and who has one.

**{{ui:org.modules.switches.title}}.** Each workspace of the organization, with a switch for every module the organization holds.

## What you can do

Each change here is recorded in the organization's [{{ui:org.nav.auditLog}}](audit-log.md).

### Give someone a seat

1. Under **{{ui:org.modules.seats.title}}**, click **{{ui:org.modules.seats.assign}}** beside the module.
2. Choose the **{{ui:org.modules.seats.person}}**. The list holds members who can have a seat of this module and have none yet.
3. Click **{{ui:org.modules.seats.assignConfirm}}**.

One seat is enough for all workspaces of the organization where the module is on. The button is there only while the module is in full use and a seat is free.

### Release a seat

Click **{{ui:org.modules.seats.release}}** on the person's row, then **{{ui:org.modules.seats.releaseConfirm.confirm}}**. The dialog says what the person loses. They lose the module at once and keep the rest of Inflect; what they wrote stays. In {{ui:modules.names.PM}} nobody can give them new work, and it writes to them no more; the work they have stays theirs, under their name, until somebody else takes it. Work items that repeat in their name make no copies until they have a seat again, and guests they invited cannot accept until then. You can give the seat to somebody else, or to them again.

A row marked **{{ui:org.modules.seats.reserved}}** belongs to an invitation nobody has accepted yet. Released, the invitation still works, and whoever accepts it gets no seat until you give one.

### Switch a module off for a workspace

1. Under **{{ui:org.modules.switches.title}}**, click the module's switch in the workspace's row.
2. Read what stops, and click **{{ui:org.modules.switches.confirmOff.confirm}}**.

Everybody in that workspace loses the module at once. Nothing is deleted: its records are there again when you switch it on, which is saved at once and asks nothing.

### Start a trial

Where a plan can be tried, an Owner sees **{{ui:org.modules.plans.startTrial}}** in its row. The dialog says how many days it runs and what follows. Click **{{ui:org.modules.trial.confirm}}**. {{ui:org.modules.trial.paymentNote}}

### Pay for a plan by card

Where a plan can be paid by card, an Owner sees **{{ui:org.modules.plans.buy}}** in its row. Where it cannot, the button is not there, and your provider sells you the plan.

1. Click **{{ui:org.modules.plans.buy}}**. The dialog says who will need a seat.
2. Choose how many **{{ui:org.modules.buy.seats}}** you want, and click **{{ui:org.modules.buy.confirm}}**. You leave Inflect for the payment page of Stripe, which shows the price with VAT.
3. Pay there. You come back to this page, and the plan shows in its row as soon as the payment is confirmed, usually within a minute. The payment page can be paid for an hour, and opening a new one closes the one before.

Bought while a trial runs, the plan begins at once and your free days stay yours: the dialog and the payment page say when the first charge comes. Cancel before that day and nothing is charged.

Then give people their seats, under **{{ui:org.modules.seats.title}}**: somebody without one cannot open the module. While a trial runs you can do that before you pay.

### Change the seats, the card or the plan, or cancel

Click **{{ui:org.modules.plans.managePayment}}** in the row of the plan you pay for. On Stripe's page you change the number of seats, the card or the plan, download your invoices, and cancel. A cancelled plan runs to the end of the month you paid for, or of your free days. After that the module's data can be exported for a time.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:org.modules.switches.grantsMissing}}** | There is nothing to switch on yet | Ask whoever runs your Inflect installation |
| **{{ui:org.modules.plans.checkoutOff}}** | A plan cannot be paid for on this page | Ask your provider |
| **{{ui:org.modules.plans.managePaymentFailed}}** | Stripe did not answer. Nothing was changed or paid | Try again in a few minutes |
| **{{ui:org.modules.seats.allTaken}}** | The plan's seats are used up | Release a seat, or have the plan enlarged |
| **{{ui:org.modules.seats.assignFailed}}**, **{{ui:org.modules.seats.releaseFailed}}** or **{{ui:org.modules.switches.saveFailed}}**, or the reason the server gave | Nothing has changed | Follow the reason, then try again |

## Related

- [{{ui:admin.modules.heading}}](../admin/modules.md), the page of one workspace: the process canvas, and taking a module's records and files away.
- [{{ui:org.members.title}}](members.md), the organization's people and their roles.
- [{{ui:org.tenants.title}}](workspaces.md), the workspaces of the organization.
