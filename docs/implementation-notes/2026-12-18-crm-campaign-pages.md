# 2026-12-18 — CRM campaign pages (Inflect Business P09.2b)

**Commit:** see the pull request for P09.2b.

## Design

```
/crm/marketing ?view=campaigns     a marketer OR a campaign approver, in person
    the campaign list; a row opens the campaign's own page
    above every view: the workspace's campaign hold, when there is one

/crm/marketing/campaigns/[campaignId]   campaign reader (marketer or approver)
  header   the next step the reader may take, as the read's `can` says:
           approve / submit / freeze / start / resume is the ONE primary
           (the first the person may take); return, withdraw, pause and
           cancel beside it; rename / change segment and archive for a
           marketer
  Message  the current revision rendered for the example person in either
           language (the server's preview), its links, the test sends;
           "Write message" opens the editor (both languages, an
           optional published form and its page, an optional review page)
  Audience before the freeze: who would be reached now (marketer only);
           after it: the frozen counts by reason and the recipients, a
           page at a time
  Sending  the frozen eligible count against what the sink took, refused
           or skipped, what is being handed over and who is not reached
           yet; why a paused campaign is paused
  History  every decision with its step, who (or Inflect) and its code;
           every revision with its hash
```

Every read is the P09.2a / P09.2a2 API: `…/detail`, `…/preview`,
`…/recipients`, `…/audience` and `/crm/marketing/dispatch-hold`. Every write
is one of its commands: `…/revisions`, `…/test-sends`, `…/freeze`,
`…/decisions`, the campaign's PATCH and `dispatch-hold/release`. Nothing on
the page sends a message to anybody: a test send and sending both reach the
simulated mail sink inside Inflect, and the page says so beside each.

## Files

| File | Role |
| --- | --- |
| `crm/marketing/campaigns/[campaignId]/page.tsx`, `loading.tsx` | The page: the campaign reader's gate, the detail read on the server |
| `…/CampaignClient.tsx` | The detail layout, its four tabs, notices and the dialogs |
| `…/CampaignActions.tsx` | The header's steps, from `headerStepsOf` |
| `…/CampaignStepModal.tsx` | Freeze, start, return and cancel, each asking first |
| `…/EditCampaignModal.tsx` | Rename, or change the segment before the freeze |
| `…/CampaignMessagePanel.tsx`, `CampaignMessageModal.tsx` | The message, its preview and test sends; the editor |
| `…/CampaignAudiencePanel.tsx`, `CampaignSendingPanel.tsx`, `CampaignHistoryPanel.tsx` | The other three tabs |
| `crm/marketing/DispatchHoldBanner.tsx`, `ReleaseHoldModal.tsx` | The workspace's hold, and its release by a sales manager |
| `crm/marketing/marketing-ui.ts` | Access-based views, campaign paths, step order, counts that reconcile |
| `crm/marketing/CampaignSheet.tsx` | Removed: the campaign has its own page |

## Decisions

- **A campaign has a page, not a sheet.** Four tabs of content, a history
  and an editor do not fit a side sheet over the list, and an approver
  needs a link to a campaign. The list row opens the page; the old
  `?campaign=` parameter is dropped from the hub's URL.
- **The hub's views follow what the server lets the reader read**
  (`MarketingAccess`). An approver who is not a marketer sees the
  campaigns alone; a sales manager who is neither sees the suppression
  list alone. A URL naming a view the reader may not open falls back to
  the first view they may.
- **One primary step, chosen by order.** The steps that move a campaign
  forward are ranked approve, submit, freeze, start, resume; the first the
  read allows is the primary, the rest are secondary. A person who could
  approve never sees "Submit" as the main action.
- **Every step names the version on screen and mints its command id on
  the click**, so a lost answer is clicked again against the version then
  on screen. A window that may be sent again (the editor, a step that asks
  first) keeps one id while it is open; the editor keeps its id only while
  the message is the same, so a changed message is a new revision, not a
  replay refused as reuse.
- **The editor checks a message as the server does** (`checkCampaignTexts`,
  `campaignPageUrlOf`) after the first save attempt, and shows the server's
  own problems by part when it refuses. A form is chosen from the published
  forms; a marketer who may not list forms keeps the revision's form and is
  told the list could not be read.
- **Counts are the server's, and the page checks they add up.** The frozen
  audience is shown only as counted at the freeze; a total that does not
  reconcile is said, not hidden. Still to send is never negative, and more
  deliveries than eligible people is reported as a fault to pause on.
- **The hold is shown on every marketing page**, with its release offered
  only to the person the server says may release it. Releasing sends
  nothing: a paused campaign waits for somebody to resume it.
