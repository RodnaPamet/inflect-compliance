---
route: /t/[tenantSlug]/audits/nis2-gap/external/[assessmentId]
---

# {{ui:audits.nis2External.detailTitle}}

One external NIS2 assessment of a client. You upload the client's documents; Claude reads them and drafts a verdict for each of the 116 gap questions, with the gap and the steps to close it; an administrator confirms or changes each verdict; and you download the result as a spreadsheet to give the client.

Every verdict is a draft until an assessor confirms it, and the page says so on every row. The result is a maturity aid built from the documents you were given, not a legal determination that the client complies with NIS2.

## Where to find it

Open [{{ui:audits.nis2External.title}}](nis2-external-assessments.md) and click an assessment. An assessment with a finished evaluation is also linked from the history on the [{{ui:audits.nav.nis2Gap}}](nis2-gap.md) page. The breadcrumb reads **{{ui:audits.crumb.dashboard}}** › **{{ui:audits.crumb.audits}}** › **{{ui:audits.nav.nis2Gap}}** › **{{ui:audits.nis2External.crumb}}** › the assessment's name.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the assessment, read the verdicts and download the spreadsheet | Every role: Owner, Admin, Editor, Reader, Auditor and AI admin |
| Upload, remove and read documents again | Owner, Admin |
| Evaluate the evidence | Owner, Admin |
| Confirm or change a verdict | Owner, Admin |
| Create a task for a gap | Owner, Admin |

## What you see

At the top: the assessment's status, how many documents it holds, how many have been read, and when it was opened. Below are two tabs.

**{{ui:audits.nis2External.tabEvidence}}.** The client's documents. {{ui:audits.nis2External.detailAbout}}

| Column | What it shows |
| --- | --- |
| {{ui:audits.nis2External.colFile}} | The file's name |
| {{ui:audits.nis2External.colReading}} | How reading it went: **{{ui:audits.nis2External.fileStatus.READY}}**, **{{ui:audits.nis2External.fileStatus.PENDING}}**, **{{ui:audits.nis2External.fileStatus.UNREADABLE}}**, **{{ui:audits.nis2External.fileStatus.WITHHELD}}** or **{{ui:audits.nis2External.fileStatus.FAILED}}**, with the reason when it was not read |
| {{ui:audits.nis2External.colPassages}} | How many passages were taken from it |
| {{ui:audits.nis2External.colSize}} | Its size |
| {{ui:audits.nis2External.colAdded}} | When it was uploaded |

If you uploaded a ZIP, **{{ui:audits.nis2External.archive.heading}}** above the table lists each one: **{{ui:audits.nis2External.archive.status.PENDING}}**, **{{ui:audits.nis2External.archive.status.UNPACKED}}** or **{{ui:audits.nis2External.archive.status.FAILED}}**, how many documents it gave, and every file in it that was not taken, by its path in the archive, with the reason.

**{{ui:audits.nis2External.tabEvaluation}}.** {{ui:audits.nis2Evaluation.about}}

Once an evaluation has finished, the tab shows:

- the score, labelled **{{ui:audits.nis2Evaluation.scoreProvisional}}** until every scored verdict is confirmed. **{{ui:audits.nis2Evaluation.verdict.NO_EVIDENCE}}** counts as not met: an assessor cannot credit what the documents do not show. **{{ui:audits.nis2Evaluation.verdict.NOT_ASSESSED}}** is left out;
- the number of **{{ui:audits.nis2Evaluation.gaps}}**, how many verdicts are **{{ui:audits.nis2Evaluation.confirmed}}**, and how many questions have each verdict;
- **{{ui:audits.nis2Evaluation.download}}**;
- a table of the questions:

| Column | What it shows |
| --- | --- |
| {{ui:audits.nis2Evaluation.colQuestion}} | The domain, the question's number and the question |
| {{ui:audits.nis2Evaluation.colVerdict}} | The verdict that stands: **{{ui:audits.nis2Evaluation.verdict.MET}}**, **{{ui:audits.nis2Evaluation.verdict.PARTIAL}}**, **{{ui:audits.nis2Evaluation.verdict.NOT_MET}}**, **{{ui:audits.nis2Evaluation.verdict.NO_EVIDENCE}}** or **{{ui:audits.nis2Evaluation.verdict.NOT_ASSESSED}}**. Under it, **{{ui:audits.nis2Evaluation.aiDraft}}**, **{{ui:audits.nis2Evaluation.reviewState.ACCEPTED}}** or **{{ui:audits.nis2Evaluation.reviewState.OVERRIDDEN}}** |
| {{ui:audits.nis2Evaluation.colCitations}} | How many passages of the documents the verdict cites |
| {{ui:audits.nis2Evaluation.colGap}} | What is missing |

Filter the table by **{{ui:audits.nis2Evaluation.filterDomain}}**, **{{ui:audits.nis2Evaluation.filterVerdict}}** and **{{ui:audits.nis2Evaluation.filterReview}}**, or search the questions.

Click a question to open it. The side panel shows the drafted verdict, **{{ui:audits.nis2Evaluation.rationale}}**, **{{ui:audits.nis2Evaluation.gap}}**, **{{ui:audits.nis2Evaluation.remediation}}** and **{{ui:audits.nis2Evaluation.citations}}**. Each citation names the file, page and section, and quotes the passage. A verdict of met or partly met must quote a passage found word for word in the documents; when none was found, the draft is lowered to **{{ui:audits.nis2Evaluation.verdict.NO_EVIDENCE}}** and the panel says so.

## What you can do

### Upload the client's documents

On **{{ui:audits.nis2External.tabEvidence}}**, drop the files on **{{ui:audits.nis2External.dropTitle}}**, or click it to choose them. You can select a whole folder's files at once, and a file may be of any size: one larger than 25 MB is sent in the background, as [Send a large file](evidence.md#send-a-large-file) describes. Each file is stored with this assessment, never in your evidence register, and then read in the background. A file that could not be read gives the reason. Click **{{ui:audits.nis2External.reread}}** to try again, or **{{ui:audits.nis2External.remove}}** to take it out; **{{ui:audits.nis2External.undo}}** brings it back for a few seconds.

### Upload a ZIP

You can also drop the client's folder as one ZIP, of any size. One larger than 25 MB is first sent in the background, as [Send a large file](evidence.md#send-a-large-file) describes. The archive is stored, then unpacked in the background, and **{{ui:audits.nis2External.archive.heading}}** shows how many of its files were looked at. Each PDF, Word, text or CSV file in it joins the table as a document of its own, named by its path in the archive, and is checked exactly as a file uploaded on its own. Other files are not taken: images and spreadsheets, an archive inside the archive (upload it on its own), a file locked with a password, and anything that looks unsafe. The archive's entry in **{{ui:audits.nis2External.archive.heading}}** lists each with the reason.

An archive holds at most 1,000 files, and at most 1 TB once unpacked; split a larger one. You can have ten archives waiting at a time. If there is no free space for the files, the archive waits up to a day for it. If nothing in it could be taken, it is shown as **{{ui:audits.nis2External.archive.status.FAILED}}**, never as an empty success. An archive that failed can be uploaded again. The assessment's limit of 500 documents counts the files taken from archives.

### Evaluate the evidence

On **{{ui:audits.nis2External.tabEvaluation}}**, click **{{ui:audits.nis2Evaluation.evaluate}}**. The button waits until at least one document has been read. The evaluation runs in the background, one domain at a time, and the tab shows its progress. It sends the passages of the documents nearest each question to Anthropic's Claude, so it needs:

- the workspace to allow AI outside the deployment, and
- an administrator's acknowledgement, under Admin → AI features, that business data may be sent to an external AI model.

If either is missing, the evaluation is refused and the tab says why. Each call is recorded in the AI decision log.

**{{ui:audits.nis2Evaluation.evaluateAgain}}** drafts every verdict again. If some have been reviewed, the page asks first: the reviewed verdicts stay with the earlier evaluation and are no longer shown.

### Confirm or change a verdict

Open a question. Under **{{ui:audits.nis2Evaluation.reviewAction}}**:

- **{{ui:audits.nis2Evaluation.accept}}** confirms the drafted verdict. A note is optional.
- To change it, choose the verdict under **{{ui:audits.nis2Evaluation.overrideVerdict}}**, write a **{{ui:audits.nis2Evaluation.note}}** saying what the documents show, and click **{{ui:audits.nis2Evaluation.override}}**.

A question that was not assessed can only be overridden. The panel then shows **{{ui:audits.nis2Evaluation.reviewTitle}}** with who reviewed it and when. The drafted verdict is kept beside it.

### Download the spreadsheet

Click **{{ui:audits.nis2Evaluation.download}}**. {{ui:audits.nis2Evaluation.downloadHint}} The workbook is in the language you use the product in, and has four sheets:

| Sheet | What it holds |
| --- | --- |
| Summary | The score and whether it is provisional or final, how many questions were scored and confirmed, the gaps, the gaps that carry a fine, the documents read, and the score of each domain |
| Assessment | One row per question: the verdict that stands, whether it is an AI draft or was confirmed or changed by an assessor, what the draft said where it was changed, the rationale, the gap, the assessor's note and the sources |
| Gaps & remediation | The gaps, most urgent first, ranked as the self-assessment ranks them, with their priority, whether they carry a fine, and the numbered steps to close them |
| Evidence index | Every document, whether it was read, how many passages it gave, and which questions cite it |

Sources are given as file, page and section. The spreadsheet never quotes the client's documents. Download it again after more reviews: while any scored verdict is still an AI draft, the summary says the score is provisional.

### Create a task for a gap

The spreadsheet already carries the remediation steps to the client. If you also want to follow a gap up yourself, open the question. Under **{{ui:audits.nis2Evaluation.taskTitle}}**, click **{{ui:audits.nis2Evaluation.taskCreate}}**. This creates one task in this workspace, named after the assessment and holding the gap and its steps, with a priority and due date that follow the gap's urgency.

- The button appears only for a gap: a verdict of partly met, not met or no evidence.
- The verdict must be confirmed first. Until then the panel says **{{ui:audits.nis2Evaluation.taskNeedsConfirmation}}**
- Once the task exists, the panel says so and links to it with **{{ui:audits.nis2Evaluation.taskOpen}}**. Clicking again does not create a second task.

An external assessment never creates risks or controls. Those describe your own organisation, not the client's.

## What happens next

- Tasks you create appear in [{{ui:tasks.list.srTitle}}](tasks.md).
- Once an evaluation has finished, the assessment appears in the history on the [{{ui:audits.nav.nis2Gap}}](nis2-gap.md) page, labelled **{{ui:audits.nis2Gap.runExternal}}**, with its score. It never moves your own readiness score or its trend.
- Uploading and removing documents, starting an evaluation, each review, each download and each task are recorded in the workspace's audit log.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:audits.nis2External.filesEmptyTitle}}** | No documents yet | An Owner or Admin uploads the client's documents |
| **{{ui:audits.nis2Evaluation.emptyTitle}}** | The documents have not been evaluated | An Owner or Admin clicks **{{ui:audits.nis2Evaluation.evaluate}}** |
| **{{ui:audits.nis2Evaluation.needsReadFile}}** | No document has been read yet | Wait for the documents to be read, or read a failed one again |
| A document reads **{{ui:audits.nis2External.fileStatus.UNREADABLE}}** or **{{ui:audits.nis2External.fileStatus.FAILED}}** | It could not be read; the reason is shown beside it | Follow the reason. A scanned document needs to be text-searchable |
| A notice that the evaluation did not run, with a reason | It was refused or stopped | Follow the reason, then evaluate again |
| A notice that some questions could not be assessed | Part of the evaluation failed | Those questions read **{{ui:audits.nis2Evaluation.verdict.NOT_ASSESSED}}**; override them, or evaluate again |
| **{{ui:audits.nis2Evaluation.stub}}** | No evaluation model is set up in this deployment | Ask your platform administrator |
| **{{ui:audits.nis2Evaluation.reviewFailed}}**, **{{ui:audits.nis2Evaluation.taskFailed}}**, or a reason | The step was not done | Follow the reason given |

## Related

- [{{ui:audits.nis2External.title}}](nis2-external-assessments.md)
- [{{ui:audits.nav.nis2Gap}}](nis2-gap.md), your own self-assessment
- [{{ui:tasks.list.srTitle}}](tasks.md)
