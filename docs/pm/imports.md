# Imports

An Owner or Admin brings work items in from a CSV file, a Jira Cloud project or a Linear team. They map its columns, people and values, run a **dry run** that says exactly what the import will do, then start the **import**: a chain of background jobs that can be stopped and resumed and writes each row once however often it runs. The same source imported again adds what is new and brings changes to what nobody has edited since. An import can be undone for 30 days. The rules are owner decisions 719 to 743 and 761 to 776, recorded in [ADR 0021](adr/0021-importers.md). No real Jira site or Linear workspace has been read by the tests: they answer from a site and a workspace written for them.

## The words

[ADR 0006](adr/0006-vocabulary.md)'s rows (decision 741): **Import** (`WorkImport`), **Import source** (`ImportSource`, a connected Jira site or Linear workspace), **Dry run** ("What the import will do"), **Staged copy** (`ImportStagedEntity`, never shown as a noun), **Imported entity** (`ImportedEntity`), **Mapping**, **Imported change** (`ImportedChange`), **Undo import**, "Import again". Never Run, Job, Migration, Sync, Batch, Report, Preview, Snapshot, Rollback or Revert for these.

## The switches

`PM_IMPORTS=1` opens imports; without it they are closed everywhere (`src/lib/pm/import/switch.ts`). In production it also needs `PM_FILE_UPLOAD_STAGING_PATH`. `PM_IMPORT_JIRA=1` and `PM_IMPORT_LINEAR=1` each open one source beside it; in production they also need `PM_FILES=1`, because attachments go into the file store. Operator steps: [deployment.md](../deployment.md), "Imports", "Imports from Jira Cloud" and "Imports from Linear".

Closed, every import route answers 404 before its permission check and no import job writes: a running chain stops at its next chunk, and the watchdog starts it again once imports are open. The pages say that imports are not available. Listing and removing a connected source ask for `PM_IMPORTS` alone, so a stored token can always be removed.

## Who

Every act is `pm_admin.manage` (decision 724) and a signed-in person's, never an API key's, an agent's or a job's (`src/app-layer/policies/pm/import.ts`). The import's jobs act as the person who started it, or whoever last resumed it, resolved again for every job: a person who is gone stops the import `FAILED` `IMPORTER_GONE`, one who no longer holds a key the writes need stops it `IMPORTER_REFUSED`. Those keys are `pm_work_items.create`, `.edit`, `.assign` and `.comment`, `pm_projects.create` for a new project, and for Jira and Linear `pm_cycles.manage` and `pm_projects.edit` for the cycles and milestones they make.

## The model

`prisma/schema/pm-imports.prisma`:

- **`ImportSource`**: a connected Jira site or Linear workspace with its encrypted credential, the credential's last four characters, when it was last used and when the source last refused it.
- **`WorkImport`**: one import. `status` is `MAPPING`, `CHECKING`, `CHECKED`, `IMPORTING`, `STOPPED`, `FAILED`, `COMPLETED`, `UNDOING`, `UNDONE` or `CANCELLED`. The scope and the mapping are encrypted; the count columns hold counts only; `version` is every act's `If-Match`. One import of a workspace is in progress at a time (409 `IMPORT_IN_PROGRESS`), and at most three import at once in the deployment (decision 740).
- **`ImportStagedEntity`**: the staged copy, one row per row of the file or issue of the source, encrypted, with its plan and its outcome.
- **`ImportedEntity`**: what each source thing became, unique by workspace, source, kind and source id: the database's guarantee that a row is written once. It outlives an undo, so a later import restores rather than creates.
- **`ImportedChange`**: a source's recorded change of an item, encrypted, written once, shown in the item's Activity and never replayed.
- **`ImportPersonMatch`**: each person the source names and what they become. A name is encrypted, an address kept only as its lookup hash.
- **`WorkItemTransition.importId`**: written by the trigger alone (see "Arrivals").

## The CSV file

The file is the body of `POST /pm/imports/csv?name=`, streamed to the staging directory under a name the server picks and never stored in the file store. The reader is `src/lib/pm/import/csv-file.ts`:

- **Encoding**: a byte-order mark, else strict UTF-8, else windows-1251 or windows-1252; a guess is shown on the import's page.
- **Delimiter**: comma, semicolon or tab, whichever splits the first lines most consistently. Quotes as in RFC 4180; an unterminated quote refuses the file.
- **Limits**: 10 MB (what the web framework hands a route behind its middleware; a longer body is refused), 100,000 rows, 1,000 columns, 100,000 characters a cell.

The answer is a new import in `MAPPING` with the header, the first rows, each column's values, and suggested columns from Jira's and Linear's export headers in English and Bulgarian.

## Mapping

`PUT /pm/imports/:id/mapping` (`src/lib/pm/import/csv-mapping.ts`):

- **Where**: a new project (a team, a name and a key prefix no project of the workspace ever held) or an existing, unarchived one.
- **Columns**: each to a field, a custom field of an existing project, a comment, or nothing. A title is required.
- **Values**: each status to a state of the target team, each type to a work item type, each priority to the module's five. A status or type of the file starts as the one of the same name, whatever its case.
- **Defaults** for open items a type requires a field of (decision 738).

A saved mapping moves a checked import back to `MAPPING`: the dry run must be run again.

## People

An address matches an active member only exactly, never by name and never when it holds a look-alike character (decision 252), and a match is a suggestion. The person decides each one (`PUT /pm/imports/:id/people`: a member or Nobody); the import does not start while any is undecided. Nobody is invited or created (decision 728). A member who has left by the time their row is written is written as nobody and counted.

## The dry run

`POST /pm/imports/:id/dry-run` queues `pm-import-dry-run`: the source is read once into the staged copy, and every row is planned against the mapping, the target team's states, the types, the field sets, the people and what this source already wrote. It writes nothing else.

- Each row is **Created**, **Updated**, **Restored**, **Unchanged** or **Kept edited** (see "Import again"), or **Refused** with a code (`src/lib/pm/import/codes.ts`), such as `TITLE_MISSING`, `DATE_INVALID`, `START_AFTER_DUE`, `FIELD_SET_UNMET` or `DUPLICATE_ROW`.
- A parent that is not found, was refused, closes a loop or nests past five levels is noted and the row is written without it.
- In a new project whose prefix is the source's, the items keep the numbers they can.
- Open items still missing a required field after the defaults block the start (decision 738).
- More than 100,000 items is refused, `IMPORT_SCOPE_TOO_LARGE` (decision 740).

The refused rows can be downloaded as CSV with formulas made harmless (`GET /pm/imports/:id/refused.csv`).

## The import

`POST /pm/imports/:id/import` queues `pm-import-write`. Each job is one chunk: at most 100 items or 30 seconds, in one transaction, in the dry run's order, each through the module's own create or update (decision 735), so field sets, plain text without mentions, search, change notices and audit entries (`via: 'import'`) hold. An item keeps its source's created time, and its started and completed times when it is created in such a state. No bell, email, automation event or calendar push goes out for an item (decision 734); one bell (`PM_IMPORT_COMPLETED` or `PM_IMPORT_FAILED`) tells whoever started or resumed the import how it ended. A comment is written as the matched member or the workspace's system user, led by where it came from, its author and its date (decision 729).

A row the dry run did not refuse but the write does stops the import `FAILED` `WRITE_REFUSED`, never a silent skip. A chunk never runs twice, and the outcome's counts equal the dry run's.

## Stop, resume, cancel, the watchdog

- **Stop**: the next chunk does not start. **Resume** continues at the cursor as the person resuming, who becomes the import's actor.
- **Cancel** (before importing) removes the staged copy and the file at once.
- **The watchdog** (`pm-import-watchdog`, every quarter of an hour): an import whose job is gone and that has not moved for 30 minutes gets its job again.

## Import again

"Import again" makes a new import that names the earlier one and keeps its source identity. Its dry run plans each row (decision 732): new to this source is **Created**; an item unchanged here since it was last written is **Updated** when its fields changed in the source, else **Unchanged**; an item somebody edited here is **Kept edited**, listed and never overwritten; an item an undo deleted is **Restored**.

## Undo import

"Undo import" (`POST /pm/imports/:id/undo`, within 30 days, the project's key prefix typed) queues `pm-import-undo`, which also needs `pm_work_items.delete`: the items the import created and nobody has changed since are deleted as one group, restorable for 30 days, the changed ones are kept and counted, and a project the import made is deleted once it holds nothing else. Labels stay, and a key prefix stays spent.

## Arrivals

The transition trigger copies the transaction's import id onto an item's insert row (decision 730). Analytics reads such a row as the item's **arrival**: not a creation, not a completion, not an entry into Started. An imported item has no lead time ([analytics.md](analytics.md), "Arrivals").

## Connected sources

`GET` and `POST /pm/import-sources`, `DELETE /pm/import-sources/:sourceId` and `GET /pm/import-sources/:sourceId/catalogue`, all `pm_admin.manage`:

- **Connect**: for Jira the site (`<name>.atlassian.net`), an Atlassian account's email and an API token; for Linear a personal API key. The credential is checked at the source before it is stored, encrypted under the workspace's key. An answer shows its last four characters only.
- **It is destroyed** when the source is removed, when the member who gave it leaves the workspace, and after 30 days unused (`pm-import-source-expiry`, nightly, whatever the switches say). Nothing is revoked at Atlassian or Linear; the page says so.
- **A refusal is remembered**: the source is marked, its page asks for the token again, and an import reading it stops `SOURCE_REFUSED`.

`src/app-layer/integrations/providers/pm-import/provider-http.ts` is the one file of the importer that makes a request, through the Platform's `safeFetch`: to a `<name>.atlassian.net` site, Atlassian's gateway under a cloud id, Atlassian's media origin as the one redirect of an attachment (sent no credential), `https://api.linear.app/graphql` and `https://uploads.linear.app`. A limited read (429) makes the import wait as long as the source asked. Links in a text are links: nothing else is fetched. `tests/guards/pm-import-egress.test.ts` holds this.

## Jira Cloud

An import is of one project, or of what a JQL filter finds in it. The dry run reads a page of at most 100 issues at a time into the staged copy and resumes from the next page after a stop or a limit; "Read Jira again" reads the source anew.

- **The mapping** (`src/lib/pm/import/jira-mapping.ts`): each status to a state, issue type to a type, priority to a priority, link type to Blocks, Relates or nothing. "Fill in suggestions" adds only what nobody chose.
- **The item** takes its summary, description, type, status, priority, assignee, dates and parent. Story points count on a team that estimates in points, the original estimate on an hours team.
- **Labels**: the issue's labels and components, its sprints that do not become cycles, and its versions after the first (decision 768).
- **Cycles and milestones**: a sprint still ahead that overlaps no other cycle becomes a cycle; an issue's first version becomes its milestone.
- **Relations** are made after the items, once, by link id; a link whose other end is outside the import is refused (`LINK_OUTSIDE_IMPORT`). A Duplicate link becomes Relates.
- **Attachments** go through the module's upload path ([files.md](files.md)): its limits, the staging directory and the malware check.
- **History** becomes `ImportedChange` rows. Worklogs, votes, and comments past 1,000 an issue are counted and not imported.
- **Text**: `src/lib/pm/import/adf.ts` turns Atlassian Document Format into item text node by node; what item text has no node for becomes its words, and a mention becomes a name.

## Linear

An import is of one Linear team into one project (decision 727).

- States are mapped by their type; cycles that end today or later come across; a Linear project becomes a milestone, its own milestones become labels, and a grouped label reads "Group: label".
- Sub-issues keep their parent; priorities and estimates come across. "Duplicate" becomes Relates, and "similar" is left out unless it is chosen.
- An issue's history becomes `ImportedChange`, and its earlier identifiers are one entry of it. Initiatives, reactions, links to other systems and trashed issues are counted and not imported.
- Markdown is read by `src/lib/pm/import/markdown.ts`, which builds the item text's own nodes, so no HTML of the source is ever parsed. A file a text names at `uploads.linear.app` becomes an attachment.

## The pages

Settings → Import (`/admin/pm/import`) opens under `pm_admin.view`; running an import, and reading the ones that ran, is `pm_admin.manage` and a person's. It lists the workspace's imports and the connected sources, and each import has its own page, read again every five seconds while a job works on it. Every button follows the import's `viewer`, answered by the server. The components are in `src/components/pm/import/`.

Search finds an item by the key it had in its source, and an item's Activity shows what the source recorded, under "From the import" (`GET /pm/work-items/:id/imported-changes`).

## The staged copy's purge

`pm-import-staged-purge`, nightly, deletes the staged rows of imports that ended more than 30 days ago (decision 731) and cancels an import that was never started and has been left for 30 days.

## Audit and tests

`WORK_IMPORT_CREATED` and its siblings record counts, codes and ids, never a cell; `IMPORT_SOURCE_CONNECTED` and `IMPORT_SOURCE_REMOVED` the kind and the site, never the email or the token. Every item, comment and project an import writes is audited as its own usecase audits it.

The tests are `tests/integration/pm-import-csv.test.ts`, `pm-import-jira.test.ts`, `pm-import-linear.test.ts`, `pm-import-sources.test.ts` and `pm-import-tables.test.ts`, the `import-` files in `tests/unit/pm/`, and `tests/rendered/pm-import.test.tsx`.
