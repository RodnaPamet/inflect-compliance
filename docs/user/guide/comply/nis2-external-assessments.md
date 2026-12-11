---
route: /t/[tenantSlug]/audits/nis2-gap/external
---

# {{ui:audits.nis2External.title}}

An external assessment measures a **client's** NIS2 position from the documents the client gives you, instead of from your own answers to the questionnaire. This page lists the external assessments in the workspace and opens new ones.

{{ui:audits.nis2External.about}}

## Where to find it

On the [{{ui:audits.nav.nis2Gap}}](nis2-gap.md) page, click **{{ui:audits.nis2Gap.externalAssessment}}** in the header. On a phone it is in the **⋯** menu. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.crumb.audits}}** › **{{ui:audits.nav.nis2Gap}}** › **{{ui:audits.nis2External.crumb}}**.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page and the assessments | Every role: Owner, Admin, Editor, Reader, Auditor and AI admin |
| Open a new external assessment | Owner, Admin |

## What it is for

Use it when you assess another organisation: a client, a supplier or a group company. Each assessment keeps that organisation's documents, the verdicts drafted from them and your review, apart from your own workspace's evidence and score.

## What you see

A table of the assessments, newest first:

| Column | What it shows |
| --- | --- |
| {{ui:audits.nis2External.colTitle}} | The name you gave the assessment |
| {{ui:audits.nis2External.colStatus}} | Where it stands, such as **{{ui:audits.nis2External.statusDraft}}** |
| {{ui:audits.nis2External.colFiles}} | How many documents it holds |
| {{ui:audits.nis2External.colCreated}} | When it was opened |

Click a row to open the assessment. See [{{ui:audits.nis2External.detailTitle}}](nis2-external-assessment.md).

## What you can do

### Open an external assessment

Click **{{ui:audits.nis2External.newButton}}**. In **{{ui:audits.nis2External.newTitle}}**, enter a **{{ui:audits.nis2External.fieldTitle}}** that names the client or the engagement, and click **{{ui:audits.nis2External.create}}**. The new assessment opens, ready for the client's documents.

## What happens next

- Upload the client's documents, evaluate them and review the verdicts on the [assessment's own page](nis2-external-assessment.md).
- Once an assessment has a finished evaluation, it appears in the history on the [{{ui:audits.nav.nis2Gap}}](nis2-gap.md) page, labelled **{{ui:audits.nis2Gap.runExternal}}**. It never changes your own readiness score or its trend.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:audits.nis2External.emptyTitle}}** | No external assessment has been opened | An Owner or Admin opens one |
| **{{ui:audits.nis2External.loadFailed}}** | The list could not be loaded | Refresh the page |
| **{{ui:audits.nis2External.createFailed}}**, or the reason the server gave | The assessment was not created | Follow the reason given |

## Related

- [{{ui:audits.nis2External.detailTitle}}](nis2-external-assessment.md)
- [{{ui:audits.nav.nis2Gap}}](nis2-gap.md), your own self-assessment
