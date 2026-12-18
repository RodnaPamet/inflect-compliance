# 2026-12-18 — CRM marketing audience pages (Inflect Business P09.1b)

**Commit:** see the pull request for P09.1b.

## Design

```
CRM home ─► "Open marketing"   (only for a reader of the suppression list)

/crm/marketing                  marketer OR crm.team_manage, in person
  ?view=lists|campaigns|suppressions   (a non-marketer: suppressions only)
  ?scope=current|past                  (stops: in force | every fact)
  ?campaign=<id>                       (campaigns view: the open sheet)
    lists        new list (purpose code, language) → the list's page
    campaigns    new draft (list, optional segment), sheet: audience,
                 rename / change its segment with the version on screen,
                 archive
    suppressions record a stop (address → masked hint); Lift for a
                 crm.team_manage person, on the stop that decides only

/crm/marketing/lists/[listId]   marketer, in person
    Audience   counts by reason, eligible people a page at a time,
               narrowed by a segment; a warning if the totals do not add up
    People     add by hand / add everyone who consented; take off
               behind the Undo toast
    Segments   add / edit (only what changed + version) / archive
```

Every page reads the P09.1a usecase its API uses, and the browser then
reads the API with the same path (`marketing-ui.ts`), so a reload or a
shared link shows the same thing. Nothing on either page sends a message.

## Files

| File | Role |
| --- | --- |
| `crm/marketing/page.tsx`, `MarketingClient.tsx` | The hub: view and scope in the URL, first page read on the server |
| `crm/marketing/ListsView.tsx`, `NewListModal.tsx` | Lists and making one |
| `crm/marketing/CampaignsView.tsx`, `NewCampaignModal.tsx`, `CampaignSheet.tsx`, `ArchiveCampaignDialog.tsx` | Draft campaigns |
| `crm/marketing/SuppressionsView.tsx`, `RecordSuppressionModal.tsx`, `LiftSuppressionModal.tsx` | The suppression list |
| `crm/marketing/AudienceSummary.tsx` | Counts by reason and the eligible page, shared by the list and the campaign |
| `crm/marketing/marketing-ui.ts`, `use-marketing.ts` | Pure paths, views, segment drafts and rule phrases; picker reads |
| `crm/marketing/lists/[listId]/*` | The list page, its three tabs and their dialogs |
| `usecases/crm/policy.ts` | `isCrmSuppressionReader`, `mayLiftCrmSuppression` for the pages |
| `crm/CrmOverview.tsx`, `crm/page.tsx` | The home's link, for a reader of the suppression list |

## Decisions

- **A sales manager who is not a marketer sees the suppression list
  alone.** Lifting a stop is theirs (P09.1a), so they need the list; the
  lists and campaigns are a marketer's, and the view switch is not shown
  rather than offering views the server refuses.
- **No rail entry.** Marketing is linked from the CRM home, as finance is:
  most CRM users hold neither key, and a rail entry they cannot open is
  noise.
- **A segment's rules are sent in the server's order, and an empty choice
  is no rule.** The server refuses an empty list; a form that sent one
  would make "nothing ticked" an error instead of "everybody on the list".
  `sameSegmentRules` ignores member order, so ticking in another order does
  not count as a change.
- **An edit sends only what changed, and nothing when nothing did.** The
  save button stays disabled until a field differs, so pressing Save cannot
  bump a version and stale another marketer's page.
- **Unreadable rules offer no edit.** A segment whose stored rules no longer
  parse is refused by every audience; editing it from a blank form would
  silently widen it to everybody.
- **The consented window has one primary button.** It confirms, then turns
  into Done with the outcome (how many, and the reasons the rest were not
  added); Cancel shows only before the request.
- **Counts that do not add up are said, not hidden.** The audience panel
  warns unless eligible plus every exclusion equals the people decided, and
  the people decided plus those outside the segment equal the list, so a
  gap is visible rather than assumed away.
