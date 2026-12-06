---
route: /t/[tenantSlug]/audits/workpapers
---

# {{ui:audits.workpapers.title}}

The workspace's auditor agent writes a workpaper each time it runs an audit procedure: the population it looked at, the sample it drew, what it found in each sampled unit, the exceptions and its conclusion. This page lists every workpaper it has written, so you can read the work it did. Nothing here changes a workpaper: each is written once.

## Where to find it

On the [{{ui:nav.audits}}](audits.md) page, click **{{ui:audits.hub.workpapers}}**. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.crumb.audits}}** › **{{ui:audits.workpapers.crumb}}**.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the list and read a workpaper | Owner, Admin, Auditor |

Editors and Readers see **{{ui:audits.workpapers.accessTitle}}**. A custom role can open the page if it can read audit workpapers.

## What it is for

Read what the auditor agent did and on what basis, before you rely on it. An Auditor reads the workpapers to review them; internal audit's own check, where a person re-performs a sample of them, is on [{{ui:audits.workpaperReviews.title}}](workpaper-reviews.md).

## What you see

A table, newest first, one row per workpaper:

| Column | What it shows |
| --- | --- |
| {{ui:audits.workpaperReviews.colProcedure}} | The audit procedure the agent ran, by name |
| {{ui:audits.workpaperReviews.colPeriod}} | The period it covered, a month or a quarter |
| {{ui:audits.workpaperReviews.colConclusion}} | What it concluded, and on what basis |
| {{ui:audits.workpapers.colExceptions}} | How many exceptions it found |
| {{ui:audits.workpapers.colPopulation}} | How many units it sampled out of how many |
| {{ui:audits.workpapers.colFindings}} | How many findings are linked to it |
| {{ui:audits.workpapers.colWritten}} | When the agent wrote it |
| {{ui:audits.workpapers.colReviewed}} | When it was reviewed, or **{{ui:audits.workpapers.notReviewed}}** |

The list shows the newest 200 workpapers. When there are more, a notice says so.

## What you can do

Search by procedure, period or conclusion. Click a row to open the workpaper and read its whole record: see [A workpaper](audit-workpaper.md).
