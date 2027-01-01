# Running a DSAR erasure

**The erasure is irreversible.** It hard-deletes the person's `User` row,
pseudonymizes their audit rows, deletes every agent memory linked to them, in
every workspace, and deletes every kept Managed Agents session in every
workspace they belonged to. Read the whole page before you confirm.

The command is `scripts/dsar-erase.ts` (#5802, #5940; owner decisions
2026-11-25). It fulfils a **DSAR register request**: it takes the request, never
a person, and reads the subject from it. It has no HTTP route, and nothing in
the product calls it. What it erases and keeps is described in `docs/dsar.md`.

- **Production** runs it through the `VM apply` workflow, with two fixed
  actions: `dsar-erase-preflight` and `dsar-erase`. They take no parameter.
- **Locally**, it runs as `npm run dsar:erase -- --request <requestId>`.

## Before you run it

The command checks every step but steps 5, 8, 9 and 10 itself and refuses
with a named reason. Steps 5, 8, 9 and 10 are yours to check.

1. **The request is on the register as an ERASURE request.** A person who asked
   outside the product is recorded on `/admin/dsar-requests` first. Every
   erasure needs a register row; the command has no way to erase a person
   without one.
2. **It was VERIFIED at least 24 hours ago.** The 24-hour cooling-off
   (`DSAR_COOLING_OFF_HOURS`) lets the person cancel. Refusals:
   - before then, `COOLING_OFF`;
   - before verification, `NOT_VERIFIED`.
3. **An admin STARTED it (VERIFIED → IN_PROGRESS) on the register.** Do this
   while the person is still a member. That admin stays the request's
   accountable `handledById`. A VERIFIED request is refused with
   `NOT_IN_PROGRESS`.
4. **Every membership is removed**, in every workspace and every status.
   - A `TenantMembership` row refuses the hard delete (`ON DELETE RESTRICT`),
     and the plan lists it as a blocker.
   - Remove a member from the workspace's members page; a deactivated member is
     still a row.
   - Remove members AFTER starting the request. Once the person is no longer a
     member, the register no longer shows the request to anybody.
5. **Outstanding balance and legal hold.** `evaluateDsarRejection` applies
   `LAST_OWNER` from the person's memberships. The product holds no balance and
   no legal hold for a person, so the plan prints both as the operator's check
   every time.
6. **Production only: exactly one request is due.** The actions act on the ONE
   request that is due: an ERASURE request that is verified, past its
   cooling-off, not completed, rejected or cancelled, and whose subject still
   exists. They refuse when none is due (`NO_DUE_REQUEST`) or more than one is
   (`MORE_THAN_ONE_DUE`), so fulfil several one at a time.
7. **A preflight stamped this request in the last 24 hours.** The erase runs
   only on a request that a preflight showed and stamped
   (`erasurePreflightAt`; owner decision 2026-11-25, third round). Refusals:
   - no preflight ever stamped it, `NOT_PREFLIGHTED`;
   - the stamp is more than 24 hours old (`ERASURE_PREFLIGHT_VALID_HOURS`),
     `PREFLIGHT_EXPIRED`. Run the preflight again, and read it again.
8. **Each workspace has looked for agent memories that mention the person.**
   The erasure deletes the memories linked to them, and no other. A memory that
   only gives their name may carry no link, or a link to another member whose
   address it gives (`docs/dsar.md`). The command neither finds nor reports
   either kind. This holds for the facts an agent learned and for the starting
   facts a person gave it.
   - Ask an Owner, Admin or AI admin of each workspace the plan lists to open
     **Agents › Views › Memory** and read what each agent remembers, with
     **Show replaced and expired** on.
   - They delete every memory that mentions the person, whatever its **About**
     line says, one about another member included.
   - They do not go by the **About** line to find the person: once the membership
     is removed (check 4), it reads "a person no longer in this workspace" for
     them, as for every other former member. The erasure deletes the ones linked
     to them, so one already deleted by hand does no harm.
   - Somebody may have downloaded an agent's memories as a file. The erasure
     does not reach such a copy. Ask an Owner, Admin or Auditor of the workspace
     to read through its audit log for **Agent memories downloaded**, which names
     who took each file, and ask those people to delete what mentions the person.
   - A fact the person **added** is not one about them. It stays, and afterwards
     the page no longer names who added it. Delete it only if its text mentions
     them.
9. **Each workspace that keeps a notes vault has looked for the person in its
   notes.** The erasure neither searches the vault nor reports on it, because
   nothing marks a note as being about somebody (`docs/dsar.md`).
   - Ask an Owner or Admin of each workspace the plan lists whether it imported
     notes. The workspace's audit log lists each import (**Notes import
     finished**).
   - They search the notes they imported, in the program they write them in: the
     text, the file names and the folder names.
   - They take the person out there and import the notes again. Finishing an
     import removes every note it does not name, and its search text. Or they
     delete the vault.
   - The notes outside Inflect are the workspace's own to clean.

10. **Employment records with no account link.** Where the workspace uses ERP,
    the erasure restricts the person's employment records instead of deleting
    them, and it finds them by the linked account only. Ask the HR lead whether
    the person has an employment that was never linked, and have them restrict it
    by hand on the employment's page before you run the erasure. Afterwards there
    is no account left to find it by.

11. **Other people's saved chats with the assistant.** The person's own chats are
    gone with their membership. Somebody else may have asked the assistant about
    them, and such a chat is private: neither the erasure nor an Owner can read
    it.
    - Ask an Owner of each workspace the plan lists whether **Saved chats** is on
      (**Admin › AI features**), or was within the period shown there.
    - If so, ask the people who use the assistant there to search their own chats
      for the person, on **My assistant**, and to delete what they find.
    - What nobody deletes goes by itself when the period since the chat's last
      question is over.
    - Where **Memory** is on there, ask them to look through **Memory** on the same
      page too. The assistant refuses a fact with somebody else's address or number,
      but does not recognise a bare name typed by hand, and a memory never expires.

## Run it in production

1. Dispatch **VM apply** from `main` with the action `dsar-erase-preflight`.
   The owner approves it in the `production` environment. It runs
   `node dist/dsar-erase.mjs --due` in the app container. It writes nothing but
   the preflight stamp, and only when the plan would be admitted.
2. Read the run's log:
   - the request id;
   - the plan;
   - the stamp line: `preflight=<time>` and the time until which the erase is
     admitted;
   - the exit status. A refusal fails the run, and stamps nothing.
3. Check that the id is the request you mean to fulfil.
4. Within 24 hours, dispatch **VM apply** with `dsar-erase`. The owner approves
   it. It runs `--due --check` (the erase's own decision and plan, writing
   nothing), then — only if that passed — `--due --confirm`.

Both actions select the due request afresh. What binds `dsar-erase` to the
request you read is the stamp: it erases only a request a preflight stamped in
the last 24 hours. If the request you read was cancelled and another became due
in between, `dsar-erase` finds the other one unstamped and refuses it
(`NOT_PREFLIGHTED`); run the preflight again for it and read that. The erasure
also decides again, stamp included, inside its own transaction, so a request
cancelled or changed in between is refused, not erased. The write never stamps:
`--check` is a read, so the write cannot vouch for itself.

The log is public. It carries only lines the command prints, which start with
`[dsar-erase]` and hold ids, statuses, timestamps and counts. Anything else the
container prints is counted and withheld (`dsar_lines` in
`deploy/vm-apply/remote.sh`). A failure from outside this repository's code is
printed as its class and code only.

The app image must carry `dist/dsar-erase.mjs`, which images built after #5940
do. The action checks this first and refuses on an older image.

## Run it locally

The command needs the environment the application runs with:

- **A `DATABASE_URL` whose role is NOT `app_user`.** The audit trail's UPDATE
  is revoked from `app_user`, and the plan refuses a view that row-level
  security narrows.
- **The encryption keys.** The clean-up decrypts each workspace connection's
  key.

```bash
# 1. The plan. Writes nothing but the preflight stamp on this request.
npm run dsar:erase -- --request <requestId>

# 2. Within 24 hours, only when the plan is clean and steps 5, 8, 9 and 10 above hold:
npm run dsar:erase -- --request <requestId> --confirm
```

The local preflight stamps too, and `--confirm` needs the stamp here as well:
the erasure asks for it inside its own transaction, whoever calls it. `--check`
decides as `--confirm` does and writes nothing. `--due` in place of
`--request <id>` is what the production actions run.

Exit codes:

- `0`: done, a clean plan printed and stamped, or a clean `--check`.
- `1`: refused, and the reason is named.
- `2`: a usage refusal: a missing or malformed `--request`, an e-mail address,
  an unknown argument such as the retired `--user`, both `--request` and
  `--due`, or both `--check` and `--confirm`.

## Reading the plan

Every line is ids and counts.

| Line | Meaning |
| --- | --- |
| `request <id> type=… status=… verified=… preflight=… subject=<userId>` | The request, when a preflight last stamped it (`-` if never), and the subject read from it. |
| `refused: <REASON>` | One of `REQUEST_NOT_FOUND`, `NOT_AN_ERASURE`, `NOT_AN_ACCOUNT` (a request about an employee or a CRM contact, fulfilled by hand), `ALREADY_COMPLETED`, `REQUEST_REJECTED`, `REQUEST_CANCELED`, `NOT_VERIFIED`, `COOLING_OFF`, `NOT_IN_PROGRESS`, `SUBJECT_ALREADY_ERASED`, `NOT_PREFLIGHTED` and `PREFLIGHT_EXPIRED` (with `--check` or `--confirm` only), `REJECTION_CRITERION (last_owner)`, `SYSTEM_USER`, `NO_DUE_REQUEST`, `MORE_THAN_ONE_DUE`, `STAMP_NOT_WRITTEN` (the request changed while the preflight ran). Nothing was written. |
| `plan only: nothing written but the preflight stamp …` | The preflight passed and stamped the request; it names the time until which `--confirm` is admitted. |
| `workspaces where the subject held a membership: N` | The workspaces whose kept Managed Agents sessions are deleted after the erasure, each with its evidence (below). |
| `undecided membership evidence: N` | A row naming the person's membership under an action the command does not classify. The erasure is refused while any is listed. Classify the action in `MEMBERSHIP_RECORD_ACTIONS` (`src/app-layer/jobs/dsar-erasure-workspaces.ts`) first. |
| `what no row names the subject in` | Always printed. A workspace reached only this way, where the person never acted, is not in the list above (below). |
| `references refusing the delete: N` | What `planErasure` found. The erasure is refused while any is listed. |
| `not checked by the product` | Outstanding balance and legal hold: yours. |

The evidence for a workspace is one of these:

- `OWN_ACTION`: a row the person wrote.
- `MEMBERSHIP_RECORD`: a row a membership writer wrote naming them: SCIM, the
  org-admin fan-out, or platform-admin tenant creation.
- `TARGET_RECORD`: a removal or deactivation naming them as
  `detailsJson.targetUserId`.
- `ORG_TENANT_FANOUT`: an org audit row listing the workspace.

What no row names the subject in:

- **A removal written before #5940.** It carries no `targetUserId`. It matters
  for a membership joined through credentials signup, SSO JIT, an org admin
  creating a tenant, the org fan-out into a new tenant, or the staging seed. If
  you know of such a workspace, the erasure does not reach its kept sessions.
- **The tenant purge.** It deletes a purged tenant's memberships, but it runs
  its own clean-up first.

A blocker's reason says whether you can resolve it:

- `RESTRICT_REFERENCE` — a row you can remove or reassign (a membership, a
  notification), then re-run.
- `IMMUTABLE_AUDIT_TRAIL` — the org audit trail names the person. The erasure
  is not possible today.
- `STAMPED_DECISION_ACTOR` — a recorded decision names the person as its actor.
  The erasure is not possible today.

The DSAR register is not a blocker: its rows survive the erasure, unlinked
(below).

## After the erasure

The command prints:

- **The receipt:** `user deleted`, audit rows pseudonymized, erasure records
  written.
- **Employment records restricted:** how many of the person's ERP employments
  were restricted. `0` also covers an employment that was never linked to the
  account (step 10 above).
- **The register line:** `register: request completed=<id> requests cleared=N`.
- **The memory line:** `agent memories linked to the subject deleted=N`, across
  every workspace. It is a count, never a memory, and it says nothing about
  mentions without a link (step 8 above).
- **One line per clean-up record it opened:** tenant, connection, status.

A record left `OPEN` is retried by the `data-lifecycle` job until it is `DONE`.
A record stays `OPEN` when the workspace was unreachable, the key was refused,
or a session was still running. After 30 days it ends `ABANDONED` with an alert.

If the workspaces handed to the clean-up differ from the plan, the command says
so: the erasure reads them again inside its own transaction, and that read is
the one used.

## What it records

These are `eraseUser`'s records:

- **One `ERASURE_EXECUTED` audit entry** per workspace whose audit trail it
  pseudonymized. It names nobody.
- **One `ManagedAgentsCleanup` record** per workspace connection, naming the
  tenant and the connection.
- **The register request, moved to `COMPLETED`.** It keeps its `completedAt`,
  dates, handler and preflight stamp (`erasurePreflightAt`), which records the
  preview the erasure was approved on.

Every request of the person's loses `fulfilmentNotes` and `exportUrl`, and
`userId` goes to NULL with the deleted `User` row. No tenant `DSAR_COMPLETED`
row is written.

An erased request is evidence in the database only. The register shows a
request through its subject's membership, so no tenant sees it any more.
Nothing the command writes or prints names the person.
