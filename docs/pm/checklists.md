# Checklists

A workspace writes checklists once, in versions, and carries them out as records: a result for each check, with evidence, sign-offs and a filed PDF. The rules are owner decisions 466 to 480, 526 to 529, 538 to 545, 550, 551 and 554, recorded in [ADR 0018](adr/0018-checklists.md). The Platform's own `AuditChecklistItem` is another thing: the module never reads it.

## The words

[ADR 0006](adr/0006-vocabulary.md): a **Checklist** is a definition, saved in **Versions**; it holds **Sections**, each holding **Checks**. A section may need a **Sign-off**. A run of a checklist is a **Checklist record** (shown as "Record" only where the checklist is already named); what a person records against a check is a **Check result** (Passed, Failed or Not applicable, with a remark), its files are **Evidence**, and the work item a Fail opens is its **failure item**.

## Checklists and their versions

`prisma/schema/pm-checklists.prisma`; the writes are `src/app-layer/usecases/pm/checklist.ts`, over the pure planner `src/app-layer/domain/pm/checklist-version.ts`.

- **`Checklist`** is the workspace's (no project) or one project's: a name unique in its scope, archived ones included, and an optional recipient list. It is archived and restored, never deleted.
- **A version never changes** (decision 468). A save writes a whole new version and names the one it was based on in `If-Match`; a save that changes nothing writes none. At most 30 sections and 300 checks (400 `CHECKLIST_TOO_LARGE`), and never an empty version or section (`CHECKLIST_EMPTY`, `SECTION_EMPTY`): zero is never complete. The trigger `checklist_version_frozen` refuses every other write of a version, a section or a check, for every writer, the key rotations' re-wrap apart.
- **Keys carry identity.** Every section and check has a key kept from version to version, so "the same check" survives an edit or a move. A dropped key is never used again.
- **A check** has a title, guidance (encrypted, `guidanceText`) and three rules: evidence needed, a Fail opens a work item, Not applicable allowed. **A section** may need a sign-off and, on a project's checklist, may suggest a signer.
- Changing the recipient list alone writes no version.
- **A project template** carries the project's live checklists by value, at most 20, without signers.

## Who may do what (decision 467)

The `pm_checklists` domain: `view` (every module role but Guest), `record` and `manage` (Owners, Admins, Members). A workspace checklist also asks `pm_admin.manage`, so a Member manages a project's checklists and not the workspace's; a refusal past the route's key is audited. A project's checklist is read where the project is visible, and is read-only once the project is archived.

| Act | Key | Also asked |
|---|---|---|
| Read a checklist, a record, its evidence | `pm_checklists.view` | the project visible |
| Create, save, archive a checklist | `pm_checklists.manage` | `pm_admin.manage` for a workspace checklist |
| Start a record, record a result, attach evidence, complete | `pm_checklists.record` | a signed-in person |
| Name a signer, move, cancel | `pm_checklists.record` | the starter or `pm_admin.manage` (else an audited 403 `RECORD_MANAGE_NOT_PERMITTED`) |
| Sign a section | `pm_checklists.view` | the named signer, a signed-in person |

A result, a sign-off, a completion, a move and a cancel are a person's own act, never an API key's, an agent's or a job's.

| Route | What |
|---|---|
| `/pm/checklists`, `/pm/checklists/:id`, `/pm/checklists/:id/archive`, `/pm/checklists/:id/versions` | the workspace's checklists, and either scope to read |
| `/pm/projects/:projectId/checklists`, and `/pm/projects/:projectId/checklists/:id` with its `/archive` | a project's |
| `/pm/checklist-records`, `/pm/checklist-records/:id` | the records; under a record `/results/:checkId`, `/sign-offs/:sectionId`, `/sign-offs/:sectionId/sign`, `/complete`, `/cancel`, `/move-preview`, `/move`, `/pdf` |
| `/pm/work-items/:id/checklist-records` | the records run against an item |

## Checklist records

A record runs one version of a checklist in one project, against one of its work items or none (`src/app-layer/usecases/pm/checklist-record.ts`). It is Started, then Completed or Cancelled, and never changes after either.

1. **Start** (`POST /pm/checklist-records`): every section that needs a sign-off takes a signer (400 `SIGNER_REQUIRED`, decision 540), an active member who reads checklists and sees the project (`SIGNER_NOT_ELIGIBLE`).
2. **Results.** A check's first result carries no `If-Match`; a change names the version it read (409 `VERSION_CONFLICT`). Refused on a finished record, in a section that waits for an earlier sign-off (409 `SECTION_NOT_OPEN`) or is signed (409 `SECTION_SIGNED`), and Not applicable where the check forbids it.
3. **The failure item** (decisions 469 and 472). A Fail may open a work item in the same transaction, through the ordinary create, or name an open one of the project. A check that needs one refuses a Fail without it (400 `WORK_ITEM_REQUIRED`).
4. **Evidence**: files on a result, at most 20 each, through the module's upload path ([files.md](files.md)). A result comes first (`RESULT_REQUIRED`). A Pass or a Fail that asks for evidence needs a file the malware check let through.
5. **Sections and sign-offs.** A section after an unsigned sign-off is closed. Once every check of a section is answered, its named signer, and nobody else, signs it once; the sign-off stores the section's results hash.
6. **Completion** (`If-Match` required) lists what is missing (`CHECKS_WITHOUT_RESULT`, `RESULT_NEEDS_NEW_ANSWER`, `WORK_ITEM_REQUIRED`, `EVIDENCE_REQUIRED`, `EVIDENCE_CHECKING`, `EVIDENCE_HELD`, `SIGN_OFF_MISSING`), the same list every read of the record carries. It stores the record's content hash.
7. **Cancel**, with an optional reason (encrypted, `cancelReasonText`). The record and its failure items stay.

A correction of a completed record is a new one that names it.

**What is signed or completed never changes**, for any writer: the triggers `checklist_record_frozen`, `check_result_frozen`, `check_result_on_record_version`, `checklist_sign_off_one_way` and `check_result_attachment_frozen` refuse it (`tests/integration/pm-checklist-triggers.test.ts` writes past the usecases and names each).

### Moving onto a newer version (decision 468)

Saving a new version moves nothing. A started record says that it is on an older version, and its starter or a holder of `pm_admin.manage` may move it onto the checklist's current one. The plan is `src/lib/pm/checklists/record-move.ts`: a result is carried by its check's key, or kept read-only as removed when the version dropped the check; a carried result the new check refuses needs a new answer; a sign-off carries only when its section is the same, and is otherwise withdrawn, which the caller must agree to (409 `SIGN_OFF_WOULD_BE_WITHDRAWN`). `GET /pm/checklist-records/:id/move-preview` answers the plan and writes nothing.

### Who hears

- **A section ready to sign** tells its signer once (`PM_CHECKLIST_SIGN_OFF_REQUESTED`), in the bell and by email at once unless they chose otherwise. Nobody hears of what their own act made ready.
- **A sign-off whose signer was removed** from the workspace loses its name, and the record's starter is told, or else the module's Owners.
- An open record, the lists and an item's section read again when a record changes ([live-updates.md](live-updates.md)).

## The PDF

"Download the PDF" on a completed record draws it with the Platform's PDF kit in the reader's language, as its reader sees the record: a work item they may not see is not named (audited `CHECKLIST_RECORD_PDF_EXPORTED`).

**The filed one** (decision 474). Where the deployment stores files, a completion queues `pm-checklist-record-pdf`, which draws the record in the workspace's language and files it, once, as an attachment of the record (`src/app-layer/usecases/pm/checklist-record-pdf-file.ts`). It holds the content hash, each section with its sign-off, each check with its result, remark, recorder and work item, and the evidence by name, size, state and SHA-256, with the first 60 clean pictures drawn from their stripped copies. The malware check takes it like any upload; it counts toward the workspace's total and is not refused by it. Nobody removes it. It is drawn once more when its check could not finish, and `pm-file-sweep` queues one that was lost.

**Its sending** (decisions 475 and 554). `pm-checklist-record-send` tells the record's people once: its recipient list, and whoever started, completed and signed it, each once, while they are active members who read the record. It runs when the PDF's check has ended, at once where the deployment files no PDF, and each quarter of an hour for what was lost. They get a bell and an email at once (`PM_CHECKLIST_RECORD_COMPLETED`, never in the digest), which name the record and its counts, never a check, a remark or a person. Whether the person still reads the record, and whether the PDF goes with it (clean, its bytes the ones checked, at most 10 MB), is decided as the email leaves (`finishModuleEmail`).

## The pages

- **Checklists** (`/pm/checklists`) lists the workspace's and every visible project's checklists; **Records** (`/pm/checklists/records`) the records. A project's page links to its own of both. The editor saves each change as the next version; "Move up" and "Move down" are the keyboard's way of what a drag does.
- **A record's page** (`/pm/checklists/records/<id>`) is a phone's first: one column, results as large buttons, saved as they are chosen. A result that did not reach the server is kept in memory and sent again, never in the browser's storage; one that met a newer result is shown beside it.
- **On a work item**: the records run against it, and the check it was opened from.

The tests are `tests/integration/pm-checklists.test.ts`, `pm-checklist-records.test.ts`, `pm-checklist-evidence.test.ts`, `pm-checklist-notices.test.ts`, `pm-checklist-record-pdf.test.ts` and `pm-checklist-record-send.test.ts`, the `checklists` folder of `tests/unit/pm/`, and `tests/rendered/pm-checklists.test.tsx`, `pm-checklist-record.test.tsx` and `pm-checklist-record-pdf.test.tsx`.
