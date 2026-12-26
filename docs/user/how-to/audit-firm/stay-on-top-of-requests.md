# Stay on top of requests

Keep track of what each client still owes you and what is waiting for your decision. The request list shows every request you can see, grouped by audit. {{ui:myDay.title}} picks out your own requests that need you soon, the dashboards count them per audit and across clients, and the bell tells you when something moves.

## Before you start

- You need to do fieldwork on the client: be a {{ui:roles.audit.OWNER}}, a {{ui:roles.audit.ADMIN}}, or an {{ui:roles.audit.AUDITOR}} a partner or manager has put on it.
- Drafts appear only for the people doing fieldwork on the client. Everything below counts the requests you can see.

## Steps

1. Open the client's workspace. In the sidebar, under {{ui:nav.comply}}, click **{{ui:nav.audits}}**.
2. Open the **{{ui:common.ui.viewsMenu}}** menu and click **{{ui:audits.hub.evidenceRequests}}**. The {{ui:audits.evidenceRequests.title}} list opens.
3. Choose whose requests to see:
   - **{{ui:requestGroups.mine}}**: the requests you ask or are asked.
   - **{{ui:requestGroups.team}}**: every request you can see in this workspace.
4. Each audit is a section of its own, and every section starts open. Click an audit's name to fold its section away, or to open it again.
5. Each row reads the request's number and title, with its description beneath. Turn off **{{ui:requestGroups.showDetails}}** to hide the descriptions and fit more on the screen.
6. Accepted and cancelled requests are hidden. Turn on **{{ui:audits.evidenceRequests.showFinished}}** to show them.
7. To narrow the list, open the filter menu. Type in its search box to find a request by its words, or filter by **{{ui:audits.evidenceRequests.filterAudit}}**, **{{ui:audits.evidenceRequests.filterStatus}}**, **{{ui:audits.evidenceRequests.filterOverdue}}**, **{{ui:audits.evidenceRequests.tags.filter}}**, **{{ui:audits.evidenceRequests.primary.ownerFilter}}**, **{{ui:audits.evidenceRequests.primary.requesteeFilter}}**, or one of your firm's request fields.
8. Click a request to open its page.

## What happens next

- The list shows each request's status, due date (marked {{ui:audits.evidenceRequests.overdue}} when it has passed), its {{ui:audits.evidenceRequests.primary.ownerColumn}}, who it is asked of, its tags and how many notes it has.
- When the list is longer than one read, it says so. Choose an audit or a status to see the rest.

## Use My day

{{ui:myDay.title}} lists your own requests that need you soon: the ones you ask or are asked, in audits that are planned or in progress.

- On a wide screen it is a column beside the list, which you can fold away; it stays folded the next time. On a narrower screen it is a line of counts above the list. Click it to open it in full.
- {{ui:myDay.group.overdue}}, {{ui:myDay.group.dueToday}} and the requests due in the next seven days are those still with the client, open or returned. Each one says how many working days are left, or how many it is late. Working days are Monday to Friday, less Bulgarian public holidays.
- {{ui:myDay.group.toDecide}} lists the submitted requests you ask, so that you can accept or return them. See [Review the client's answers](review-client-answers.md).
- "Today" is your own day, in the time zone {{ui:myDay.title}} names at its foot. To change it, open the **{{ui:notifications.title}}** page and choose another under **{{ui:notifications.taskReminders.timeZone}}**.

## Read the dashboards

- **A client's dashboard.** In the client's workspace, click **{{ui:nav.dashboard}}** at the top of the sidebar. The {{ui:auditDashboard.title}} shows the newest audit that is planned or in progress. To see another, choose it in **{{ui:auditDashboard.pickAudit}}**. It counts the audit's requests ({{ui:auditDashboard.kpi.total}}, {{ui:auditDashboard.kpi.awaitingReview}}, {{ui:auditDashboard.kpi.overdue}}, and those due in the next 30 days), its {{ui:auditDashboard.byStatusTitle}}, and its {{ui:auditDashboard.findingsTitle}}. Click a figure to open the request list filtered to what it counted.
- **The firm dashboard.** In your firm's console, under {{ui:org.nav.firm}}, click **{{ui:org.nav.firmDashboard}}**. The {{ui:firmDashboard.title}} adds up each client's current audit: overdue requests, those awaiting your review, those due in the next 30 days, and open critical and high findings. Below the totals is one row per client, most overdue first. Click a row to open that client's audit dashboard. Drafts are never counted, so the figures are what clients have been asked. A partner or manager sees every client; a staff member sees the clients they are on.

## Choose what the bell tells you

You are never emailed about requests: your bell is your notice. A new comment on a request you are on always rings it.

**Status changes.** By default the bell does not tell you when a client submits or takes back a request, adds a colleague, or when another auditor accepts or cancels one. To be told, for the requests you raised:

1. Click the bell at the top of the page, then **{{ui:panels.bell.viewAll}}**. The {{ui:notifications.title}} page opens.
2. Under {{ui:notifications.requestStatusBells.title}}, turn the switch on. It reads {{ui:notifications.requestStatusBells.on}}.

**One request.** To hear more, or less, about a single request, open it and click the bell button in its header:

- **{{ui:audits.evidenceRequests.bell.option.ON}}**: every step and every comment of this request, even when you are not on it.
- **{{ui:audits.evidenceRequests.bell.option.OFF}}**: nothing about this request, not even its due-date reminders or a release that failed.
- **{{ui:audits.evidenceRequests.bell.option.DEFAULT}}**: back to your usual settings.

The choice is yours alone, and it is not copied forward to next year's request.

## Export the list to Excel

1. Set the list up as you want it: whose requests, the filters, the search and **{{ui:audits.evidenceRequests.showFinished}}**.
2. Click **{{ui:evidenceRequestExport.label}}**.

The file holds exactly the requests on screen, in the same order. It has a sheet of the requests, one row each with its details, and a sheet of the documents on them. Your firm's notes go in as a count per request; their text stays on the request's page.

To export one audit's requests as CSV instead, choose that audit in the **{{ui:audits.evidenceRequests.filterAudit}}** filter, then click **{{ui:audits.evidenceRequests.exportCsv}}**.

## If something goes wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:audits.evidenceRequests.accessTitle}} | Your role in this workspace cannot see audits | Ask a partner or manager |
| {{ui:evidenceRequestExport.tooLarge}} | The list is too long for one export, so nothing was exported | Narrow the list by audit or status, then export again |
| {{ui:evidenceRequestExport.nothing}} | The filters leave no request on the list | Change the filters |
| {{ui:evidenceRequestExport.failed}} | The file was not made | Try again |
| {{ui:auditDashboard.noAuditTitle}} on a client's dashboard | The client has no audit yet | Create the audit. Its requests and findings then appear |
| {{ui:firmDashboard.gap.NOT_A_MEMBER}} in a row of the firm dashboard | You are not on that client, so its figures are not counted | Ask a partner or manager to put you on it |
| {{ui:firmDashboard.gap.NO_OPEN_AUDIT}} in a row of the firm dashboard | None of the client's audits is planned or in progress, so it counts in no total | Nothing, unless an audit should be open |
| {{ui:audits.evidenceRequests.bell.failed}} | The request's bell did not change | Try again |
| {{ui:notifications.requestStatusBells.saveFailed}} | The setting did not change | Try again |
