---
route: /t/[tenantSlug]/audits/workpapers/[workpaperId]
---

# {{ui:audits.workpapers.detailTitle}}

One workpaper the auditor agent wrote, as it wrote it. Nothing here changes it: a workpaper is written once.

## Where to find it

On [{{ui:audits.workpapers.title}}](audit-workpapers.md), click a row. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.crumb.audits}}** › **{{ui:audits.workpapers.crumb}}** › the workpaper's period.

## Who can use it

| Action | Roles |
| --- | --- |
| Read the workpaper | Owner, Admin, Auditor |

## What you see

**The header.** The procedure's name and version, its conclusion and the period.

**{{ui:audits.workpaperReviews.sectionRecord}}.** The procedure, the period, the population and how it was defined, the population's digest, the sample and how it was drawn, the attributes tested, the parameters, the conclusion, the evidence it cited, the auditor agent that wrote it (a link to the agent) and when.

**{{ui:audits.workpaperReviews.sectionNarrative}}.** The auditor agent's summary of the workpaper, held to its record before it was stored, or a note that none has been drafted.

**The outcomes.** Each sampled unit and what the agent found in it. A workpaper with more than 200 units shows the first 200 and says how many more there are.

**The exceptions.** Each exception, against a unit or the whole population, and whether it was proposed as a finding.

**The findings linked.** Each finding linked to the workpaper, which opens it on the findings page, or a note that none is linked.
