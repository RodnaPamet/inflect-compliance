# 2026-12-18 — Infleqt Audit 4Ud: My Day

**Commit:** see PR for #6447 (Infleqt Audit 4Ud)

## Design

Both request lists, the auditor's (`/t/:slug/audits/requests`) and the client
home (`/t/:slug/client`), carry My Day: the person's requests that are
overdue, due today and due in the next seven days, each with the working days
left, and for an auditor a fourth group of the submitted requests they asked,
waiting for their decision (owner decisions 112-115).

```
page.tsx (server)  ── getMyDay(ctx) / getClientMyDay(ctx) ──► MyDay
   │                     reads the person's zone (UserNotificationPreference),
   │                     today = that day; 4 groups, each count + first 25
   ▼
RequestsClient / ClientRequestsClient
   kpis:   MyDaySummary  (below xl: one line of counts → Sheet)
   aside:  MyDayRail     (xl and wider: AsidePanel, foldable, remembered)
             └─ MyDayContent (the groups; the same in both)
```

- The data is read on the server, in the page, and handed down as a prop: no
  route of its own, and nothing in the browser works out a date.
- `src/lib/working-days.ts` is pure: Monday to Friday less the Labour Code's
  public holidays (Art. 154), Orthodox Easter by Meeus's Julian computation
  plus 13 days, a fixed holiday on a weekend carried to the next working day
  (Christmas one day per weekend day), Easter not carried.
- `workingDaysBetween(today, due)` counts the working days after today up to
  and including the due day; negative when late; 0 when only non-working days
  lie between, which the panel shows as "No working day left" or, late, as
  "Late" without a count.

## Files

| File | Role |
| --- | --- |
| `src/lib/working-days.ts` | Working days in Bulgaria; Orthodox Easter; the count between two days |
| `src/app-layer/usecases/evidence-request-my-day.ts` | `getMyDay` (auditor, behind `audits.view`) and `getClientMyDay` (through the Client scope) |
| `src/components/evidence-requests/MyDayPanel.tsx` | `MyDayContent`, `MyDayRail`, `MyDaySummary` |
| `src/components/ui/aside-panel.tsx` | `belowXlFallback: 'none'` turns off the aside's own small-screen trigger |
| `src/app/t/[tenantSlug]/(app)/audits/requests/page.tsx`, `RequestsClient.tsx` | The auditor's list reads and shows it |
| `src/app/t/[tenantSlug]/client/page.tsx`, `src/components/client/ClientRequestsClient.tsx` | The client home reads and shows it |

## Decisions

- **The shared `AsidePanel`, with its small-screen trigger off.** It is the
  platform's docked, foldable column and remembers the fold per surface. Below
  `xl` the aside stacks under the list, so its own trigger would sit at the
  foot of a long list; the page puts a line of counts above the list instead
  (`MyDaySummary`), opening the same content in a sheet. The new prop defaults
  to the old behaviour, so the other pages are untouched.
- **"Today" is the person's own day** (decision 115), read with the reminder
  preference (`ownReminderTimeZone`). Due dates are stored as the day's UTC
  midnight, so a due day is compared as a calendar day, never as an instant.
  A Client has no page on which to choose a zone (the notifications page is
  outside their namespace), so a client user's day is Sofia's; an auditor's
  follows their setting.
- **An auditor's requests are "I ask or am asked"**, the list's "My requests"
  (decision 104), so a member asked in Inflect Compliance sees their own. The
  submitted ones they ask are a separate group, ordered by when they were
  submitted, not by due day: they are the auditor's to act on, not the
  client's.
- **Only planned and in-progress audits count**, as on the client dashboard.
- **A client manager's My Day is their own**, whatever the company view the
  list shows: My Day is what needs the person.
- **Each group reads its count and its first 25**, so a long backlog is a
  count and "and N more", not a long column.
- **The holiday table knows the law, not the decrees.** A working Saturday
  the government swaps for a bridge day is announced a year at a time and is
  not in the table.
