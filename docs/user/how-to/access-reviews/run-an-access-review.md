# Run an access review

An access review is a campaign in which a reviewer looks at each member's access to this workspace and decides, person by person, to keep it, take it away or change the role. When you close the campaign, Inflect carries out those decisions and produces a PDF you can keep as audit evidence.

## Before you start

- You need the Owner or Admin role to create and close a campaign. With a custom role, what you can do depends on the permissions your role was given.
- Choose the reviewer. Any member of the workspace can be one. Owners and Admins can also record decisions on any campaign, as a backup.
- Nobody records a decision on their own access: not the reviewer, not an Admin, not an Owner. If the reviewer is in the campaign, an Owner or Admin decides the reviewer's row. If you are in it, the reviewer or another Owner or Admin decides yours.
- Choose the scope. This guide covers the two scopes that review members:

| Scope | Who is in the campaign |
| --- | --- |
| {{ui:accessReviews.scopeAllUsers}} | Every member of the workspace who is active or invited |
| {{ui:accessReviews.scopeAdminOnly}} | The Owners and Admins only |

- The other three scopes review accounts outside the workspace's membership: {{ui:accessReviews.scopeConnectedApp}} reviews a connected directory, {{ui:accessReviews.scopeLegacyApp}} one legacy application, and {{ui:accessReviews.scopeAgent}} the workspace's registered agents. A legacy application is covered in [Recertify a legacy application](#recertify-a-legacy-application). The other two have flows of their own, which this guide does not cover.
- The campaign reviews the people who are in scope when you create it, with the role each one has at that moment. Anyone who joins later is not in it.
- A campaign must cover at least one person. Inflect does not create a campaign whose scope matches nobody.
- Until the campaign closes, an Owner or Admin can change its reviewer and its due date. See [Change the reviewer or the due date](#change-the-reviewer-or-the-due-date). The name, scope and period cannot change, and a campaign cannot be deleted.
- Nobody's access changes until you close the campaign.

## Steps

1. In the sidebar, under {{ui:nav.comply}}, click **{{ui:nav.tests}}**. The {{ui:controlTests.list.title}} page opens.
2. With **{{ui:controlTests.unified.tabPlans}}** selected, click **{{ui:controlTests.nav.accessReviews}}** in the toolbar above the table. Its icon is a person with a tick. The {{ui:accessReviews.title}} page opens.
3. Click **{{ui:accessReviews.newCampaign}}**. The {{ui:accessReviews.createTitle}} form opens. Only Owners and Admins see this button.
4. In **{{ui:accessReviews.fieldName}}**, type a name, for example the quarter it covers.
5. In **{{ui:accessReviews.fieldDescription}}**, you can note the campaign's focus and why you are running it.
6. Under **{{ui:accessReviews.fieldScope}}**, choose **{{ui:accessReviews.scopeAllUsers}}** or **{{ui:accessReviews.scopeAdminOnly}}**.
7. In **{{ui:accessReviews.fieldReviewer}}**, choose the reviewer from the workspace's members. Type to search.
8. In **{{ui:accessReviews.fieldPeriod}}**, you can pick the period the review covers, for example the quarter. It shows in the {{ui:accessReviews.colPeriod}} column and is printed on the evidence PDF.
9. In **{{ui:accessReviews.fieldDue}}**, you can pick the date the reviewer should finish by. A due date is what sends the reviewer reminder emails.
10. Click **{{ui:accessReviews.createCampaign}}**.

## What happens next

- The campaign's page opens, with the status **{{ui:accessReviews.statusLabels.OPEN}}**. It lists one row per person in scope, and shows the reviewer's email address under **{{ui:accessReviews.dlReviewer}}**.
- Inflect does not tell the reviewer about the new campaign. Let them know yourself and send them the page. Their part is in [Record access review decisions](record-access-review-decisions.md).
- If you set a due date, the reviewer gets a reminder email each day while decisions are pending. The reminders run from 7 days before the due date to 3 days after it. A reviewer who is no longer an active member of the workspace gets no reminder; change the campaign's reviewer. Once the campaign is more than 7 days overdue, every active Owner and Admin also gets an email each day. These emails go out only if your workspace sends email notifications.
- The first decision recorded moves the campaign to **{{ui:accessReviews.statusLabels.IN_REVIEW}}**. The bar at the top of the campaign's page, and the {{ui:accessReviews.colProgress}} column on the {{ui:accessReviews.title}} page, show how many people have a decision, out of the total.
- Creating the campaign, every change to its reviewer or due date, and every decision recorded or discarded in it, is written to the workspace's audit log.

## Recertify a legacy application

A {{ui:accessReviews.scopeLegacyApp}} campaign reviews the accounts in one older application that Inflect reads through an integration, instead of the members of this workspace. Nobody decides an account known to be their own, so another Owner or Admin decides the reviewer's own account.

You need the Owner or Admin role. Before you start, the application must be connected under **{{ui:nav.admin}}** → **{{ui:admin.nav.integrations}}**. Its accounts must also have been read in full within the last 2 days, and the accounts from that read matched to people. You do both on the application's own page, as described in [Read the accounts and match them](#read-the-accounts-and-match-them).

1. Follow steps 1 to 5 of [Steps](#steps).
2. Under **{{ui:accessReviews.fieldScope}}**, choose **{{ui:accessReviews.scopeLegacyApp}}**.
3. In **{{ui:accessReviews.fieldLegacyConnection}}**, choose the application. Only legacy applications are listed.
4. Choose the reviewer, and if you want, the period and the due date, as in steps 7 to 9 of [Steps](#steps).
5. Click **{{ui:accessReviews.createCampaign}}**.

The campaign reviews every account in the application's latest complete read, as it was when you created the campaign. A later read does not change it. Inflect has no way to confirm that a read holds every account the application has, so the campaign's page and its evidence say its coverage is unverified.

If Inflect refuses to create the campaign, the form shows why:

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:accessReviews.legacyConnectionsNone}} | No legacy application is connected | Connect one under **{{ui:admin.nav.integrations}}** |
| A message that begins **NO_SNAPSHOT** | The application's accounts have never been read | Click **{{ui:admin.integrations.legacyRuns.readButton}}**, then **{{ui:admin.integrations.legacyRuns.matchButton}}**, then try again |
| A message that begins **SNAPSHOT_INCOMPLETE** | The latest read did not finish, or is still running | Read the reason under **{{ui:admin.integrations.legacyRuns.lastRead}}**, put it right, read the accounts again and match them, then try again |
| A message that begins **SNAPSHOT_STALE** | The latest complete read is more than 2 days old | Read the accounts again and match them, then try again |
| A message that begins **NOT_RECONCILED** | The accounts were read but not matched to people | Click **{{ui:admin.integrations.legacyRuns.matchButton}}**, then try again |
| A message that begins **NO_SUBJECTS** | The latest read holds no accounts | Check the application's connection, read the accounts again, then try again |
| A message that begins **REVIEWER_NOT_A_MEMBER** | The reviewer is not an active member of the workspace | Choose an active member |

### Read the accounts and match them

You need the Owner or Admin role.

1. Go to **{{ui:nav.admin}}** → **{{ui:admin.nav.integrations}}**.
2. In the application's row, click **{{ui:admin.integrations.viewOutcomes}}**. The application's page opens.
3. Under **{{ui:admin.integrations.legacyRuns.title}}**, click **{{ui:admin.integrations.legacyRuns.readButton}}**. The read runs in the background, and the page says it has started.
4. Click **{{ui:admin.integrations.legacyRuns.refresh}}** until **{{ui:admin.integrations.legacyRuns.lastRead}}** shows **{{ui:admin.integrations.legacyRuns.pullRun.PASSED}}**. **{{ui:admin.integrations.legacyRuns.standingTitle}}** then shows when the accounts were read and how many there are.
5. Click **{{ui:admin.integrations.legacyRuns.matchButton}}**. The matching also runs in the background.
6. Click **{{ui:admin.integrations.legacyRuns.refresh}}** until **{{ui:admin.integrations.legacyRuns.lastMatch}}** shows **{{ui:admin.integrations.legacyRuns.matchRun.PASSED}}**. **{{ui:admin.integrations.legacyRuns.standingTitle}}** then shows how many accounts were linked to a person, suggested, ambiguous, unmatched, or not a person.
7. To decide, one by one, the accounts that were not linked to a person, click **{{ui:admin.integrations.legacyRuns.openQueue}}**.

**{{ui:admin.integrations.legacyRuns.matchButton}}** cannot be clicked until the latest read is complete and holds at least one account; the page says which of the two is missing.

If a read or a match is refused, **{{ui:admin.integrations.legacyRuns.lastRead}}** or **{{ui:admin.integrations.legacyRuns.lastMatch}}** shows **{{ui:admin.integrations.legacyRuns.pullRun.PARTIAL}}** with the reason and what to do about it. A match is refused when your HR system has not synced successfully in the last 2 days, because matching against an out-of-date list of people reports the wrong people as leavers. Sync your HR system under **{{ui:admin.nav.integrations}}**, then click **{{ui:admin.integrations.legacyRuns.matchButton}}** again.

## Change the reviewer or the due date

You need the Owner or Admin role. The campaign must still be open: **{{ui:accessReviews.statusLabels.OPEN}}** or **{{ui:accessReviews.statusLabels.IN_REVIEW}}**. A campaign that reviews {{ui:accessReviews.scopeAgent}} keeps the reviewer and due date it was created with.

1. On the {{ui:accessReviews.title}} page, click the campaign's name.
2. Click **{{ui:accessReviews.changeReviewer}}** beside the reviewer's email address, or **{{ui:accessReviews.changeDueDate}}** beside the due date. The {{ui:accessReviews.settingsTitle}} dialog opens with both.
3. In **{{ui:accessReviews.fieldReviewer}}**, choose the new reviewer. They must be an active member of the workspace.
4. In **{{ui:accessReviews.fieldDue}}**, pick the new date, or clear it to remove the due date.
5. Click **{{ui:accessReviews.saveSettings}}**.

Decisions already recorded stay as they are. The new reviewer records the rest and gets the reminder emails from then on. Inflect does not tell them about the change, so let them know yourself.

## Close the campaign

When every person has a decision, close the campaign to carry the decisions out.

1. On the {{ui:accessReviews.title}} page, click the campaign's name.
2. Click **{{ui:accessReviews.closeCampaign}}**. It stays greyed out until every row has a decision.
3. Read the {{ui:accessReviews.closeTitle}} dialog, then click **{{ui:accessReviews.closeGenerate}}**.

Closing does this to each person:

| Decision | What closing does |
| --- | --- |
| **{{ui:accessReviews.verdictLabels.CONFIRM}}** | Nothing. Their access stays as it is |
| **{{ui:accessReviews.verdictLabels.REVOKE}}** | Deactivates their membership. Their record stays in the members list, and they lose access to the workspace, with their line of defence, payroll and bank access and any module role. The API keys, shared links and open invitations they made stop for good: the dialog before the close lists them. To let them back in, invite them again |
| **{{ui:accessReviews.verdictLabels.MODIFY}}** | Gives them the built-in role the reviewer chose. Any custom role they had is removed |

A person whose membership has been removed since the campaign started is skipped.

These rules protect the workspace. If any of them applies, the whole close is refused and no decision is carried out:

- A campaign never makes anyone an Owner, and never gives anyone a custom role. The reviewer can only choose Admin, Editor, Auditor or Reader.
- If a decision would revoke or change the role of someone who is an Owner when the campaign closes, only an Owner can close it.
- If a decision would revoke or change the role of someone who is an AI admin when the campaign closes, only an Owner can close it.
- If a decision would give someone permissions you do not have yourself, which can happen when you have a custom role, someone who holds them closes the campaign.
- The campaign cannot close if it would leave the workspace without an active Owner.
- A decision recorded by the person it is about is never carried out. Inflect refuses such a decision when it is recorded; this rule catches any recorded before that.

## The evidence it files

Once closed, the campaign's status is **{{ui:accessReviews.statusLabels.CLOSED}}** and the page shows when, under **{{ui:accessReviews.dlClosed}}**. Its decisions can no longer change.

Click **{{ui:accessReviews.downloadEvidence}}** on the campaign's page for the evidence. Every role can download it. The PDF is titled **Access Review Evidence** and is marked FINAL. It holds:

- the campaign's name and description, its period, its scope, the reviewer, who created it, who closed it, and when, in UTC;
- a summary that counts the people in the campaign, the confirmed, revoked and modified decisions, and the decisions executed at close, confirmations included;
- a table with one row per person: their role when the campaign started, the decision, the new role for a modify, the outcome, and the reviewer's justification under **Notes**;
- a SHA-256 hash of its contents. The PDF is not digitally signed.

The outcome column reads:

| Outcome | Meaning |
| --- | --- |
| **EXECUTED** | The revoke or role change was carried out |
| **NO_CHANGE** | The access was confirmed, so nothing changed |
| **SKIPPED_STALE** | The person's membership no longer existed, so nothing was done |
| **SKIPPED_LAST_OWNER** | Carrying it out would have left the workspace without an active Owner, so it was held back |
| **UNRECORDED** | Only in a PDF produced again after a failure: the close left no record of the outcome for that person. Check the audit log |

The PDF stays with the campaign. It is not added to **{{ui:nav.evidence}}**. To use it as evidence for a control, download it and upload it there.

Each decision carried out, and the close itself, is also written to the workspace's audit log. Open it from **{{ui:admin.auditLog}}** on the {{ui:admin.title}} page.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:accessReviews.nameReviewerRequired}} | The form has no name or no reviewer | Fill in both, then click **{{ui:accessReviews.createCampaign}}** again |
| No **{{ui:accessReviews.newCampaign}}** button | Your role cannot create campaigns | Ask an Owner or Admin |
| **No memberships matched the requested scope — the campaign would have zero subjects.** | Nobody in the workspace is in that scope | Choose **{{ui:accessReviews.scopeAllUsers}}** |
| **{{ui:accessReviews.closeCampaign}}** is greyed out | At least one person has no decision yet | Ask the reviewer to finish, or record the remaining decisions yourself |
| No **{{ui:accessReviews.closeCampaign}}** button | Your role cannot close campaigns, or the campaign is already closed | Ask an Owner or Admin |
| A message that includes **only an OWNER can close this campaign** | A decision revokes or changes the role of an Owner or an AI admin, and you are not an Owner | Ask an Owner to close it. Or ask the reviewer to discard those decisions and record them again |
| A message that includes **Nobody records, changes or discards the decision on their own access** when you close | A decision was recorded by the person it is about, before Inflect refused that | Ask the reviewer, or another Owner or Admin, to discard it and record it again. Then close |
| {{ui:accessReviews.refused.CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER}} | A decision gives someone a role with permissions you do not have | Ask an Owner or Admin who holds them to close it |
| A message that includes **would leave the tenant with zero ACTIVE OWNERs** | The decisions would remove the last active Owner | Make another member an Owner first, or have the reviewer discard and re-record the decisions on Owners |
| A message that includes **The membership holds a role that carries no custom role but still carries one** | A revoke targets an Owner or AI admin who still has a custom role from before that rule applied | Ask an Owner to click **{{ui:admin.members.removeCustomRole}}** for that member on the {{ui:admin.nav.members}} page, then close again |
| The campaign is closed, and the page says the evidence PDF could not be produced | The decisions were carried out, but the PDF failed when the campaign closed | An Owner or Admin clicks **{{ui:accessReviews.regenerateEvidence}}** at the top of the page. It produces the PDF from the recorded decisions and changes no one's access |
| A message that includes **REVIEWER_NOT_A_MEMBER** when you create a campaign or change its reviewer | The person you chose is not an active member of the workspace, for example because they were deactivated after you opened the form | Choose an active member |
