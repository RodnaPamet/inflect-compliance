# Data Subject Access Requests (DSAR)

> **New to the codebase?** Start at [CONTRIBUTING.md](../CONTRIBUTING.md). DSAR is
> the compliance-driven flip side of [`docs/data-retention.md`](data-retention.md)
> (what we keep) — it is how a data subject exercises GDPR Art. 15 (access/export)
> and Art. 17 (erasure).

## Scope of this document — what is built, and what can run

DSAR is a multi-PR sequence (each PR carries the `dsar` prefix). Read the
right-hand column as two separate questions: does the code exist, and can
anything reach it.

| Stage | Scope | Status |
|-------|-------|--------|
| **1 — Foundation** | `DataSubjectRequest` model + migration, the workflow state machine, rejection criteria, cooling-off + verification constants, the export/erasure job skeletons, this doc, the ratchet. | shipped |
| 2 — Export pipeline | Produce the bundle (decrypt authored content, write to S3, 7-day signed URL, email). Reversible → sequenced first. | open |
| 3 — Erasure pipeline | The irreversible cascade, plus the `IMMUTABLE_AUDIT_LOG` trigger narrowing that permits pseudonymization. | **cascade + trigger shipped; reachable only through an operator command** |
| 4 — Admin UI + rollout | `/admin/dsar-requests` (`admin.compliance_dsar`), monitoring, production rollout. | open |

**A request names one of three kinds of person** (F4 step 1,
`DataSubjectRequest.subjectKind`). `ACCOUNT` names a `User` (`userId`), as
every request did before, and reaches every workspace the account belongs to.
`EMPLOYEE` names an HR directory `Employee` (`employeeId`, a foreign key that
sets itself NULL if the record is deleted), and `CRM_CONTACT` a CRM person
(`crmPersonId`, a plain id: Platform keeps no key into a module's table). Both
belong to the workspace that recorded them, which alone sees them: the usecase's
`scopedToTenantMembers()` and the row policy say so together. The CHECK
`DataSubjectRequest_subject_shape` holds each kind to its one id, and the
trigger `dsar_subject_fixed` keeps the subject the request was recorded for (an
id may only go to NULL) and refuses an employee of another workspace. A CRM
contact is recorded through CRM's declared step
(`src/lib/modules/crm/data-subjects.ts`), only for a contact the handler may
open, and the register shows its name only to a reader who may open it. The
erasure deletes an account, so it refuses any other kind (`NOT_AN_ACCOUNT`):
such a request is fulfilled by hand until the export and its own erasure are
built.

**Stage 3's `eraseUser` EXECUTES — and only an operator reaches it.** The
function in `src/app-layer/jobs/dsar-erasure.ts` performs the real cascade
against the client it is given: it is no longer a stub that throws. It is
absent from `register-schedules` and `executor-registry`, and no route, usecase
or job in `src/` calls it — so no scheduler fires it and no request reaches it.
Its one entry point is the operator command `scripts/dsar-erase.ts`
(`npm run dsar:erase`, #5802 and #5940, owner decisions 2026-11-25), which has
no HTTP route. In production it runs through the `VM apply` actions
`dsar-erase-preflight` and `dsar-erase` (`node dist/dsar-erase.mjs --due` in the
app container). The operator procedure is `docs/runbooks/dsar-erasure.md`.

The command takes a **register request**, never a person: `--request <id>`, or
`--due` for the one ERASURE request that is due (verified, past its cooling-off,
not completed, rejected or cancelled; refused unless exactly one is). It reads
the subject from the request and refuses, each by a named reason, a request that
is not an erasure (`NOT_AN_ERASURE`), already completed (`ALREADY_COMPLETED`),
rejected (`REQUEST_REJECTED`), cancelled (`REQUEST_CANCELED`), not verified
(`NOT_VERIFIED`), still cooling off (`COOLING_OFF`), not started
(`NOT_IN_PROGRESS`), whose subject is already erased (`SUBJECT_ALREADY_ERASED`),
or that `evaluateDsarRejection` refuses (`REJECTION_CRITERION`, see below). It
refuses a tenant's system user (`sys_` id), and refuses whatever `planErasure`
says would refuse the delete — a membership in any status among it. A plan that
`--confirm` would refuse exits 1, so a passing preflight means the write may run.

**The erase is bound to the preflight that showed it** (owner decision
2026-11-25, third round). Without `--confirm` or `--check`, the command is the
PREFLIGHT: it prints the plan and, only when the plan would be admitted, stamps
the request it showed (`DataSubjectRequest.erasurePreflightAt`, written only by
`stampErasurePreflight`). That stamp is the only write a preflight makes.
`--confirm` refuses a request no preflight stamped (`NOT_PREFLIGHTED`) or one
stamped more than `ERASURE_PREFLIGHT_VALID_HOURS` (24) ago
(`PREFLIGHT_EXPIRED`), and `eraseUser` asks the same again inside its
transaction. `--check` decides as `--confirm` does and writes nothing; it is the
`dsar-erase` action's same-run preflight, because a check that stamped would let
the write vouch for whatever request had become due. So if the request the owner
read is cancelled and another becomes due between the two actions, the approved
erase refuses the other one. The stamp is kept with the surviving row, as
evidence of which preview the erasure was approved on. It prints ids,
statuses, timestamps and counts only; it never reads the person's e-mail or
name. Its audit record is `eraseUser`'s own: no tenant `DSAR_COMPLETED` row is
written for the request it completes.

`--user <id>` was retired with #5940: every erasure has a register row as its
record. A person who asks outside the product is recorded on the register first
(`/admin/dsar-requests`), which also gives the erasure its accountable handler.

### The register row survives, unlinked

`DataSubjectRequest.userId` is nullable and `ON DELETE SET NULL ("userId")`
(migration `20261125140000_dsar_request_user_set_null`, owner decision
2026-11-25), so the register is no longer a blocker. Inside the erasure's
transaction, before the hard delete, `fulfilErasureRequestWithin`
(`src/app-layer/jobs/dsar-erasure-request.ts`):

- moves the request being fulfilled from `IN_PROGRESS` to `COMPLETED` and sets
  `completedAt`, by a conditional claim on that exact state; `handledById` stays
  the admin who started it;
- nulls `fulfilmentNotes` (free text staff wrote, which can name the person) and
  `exportUrl` on **every** request of the subject.

The hard delete then nulls `userId` on all of them. What remains is the type,
status, dates, rejection reason and handler: evidence that the request was
handled, pointing at nobody. **It is evidence in the database only.** The
register lists a request through its subject's ACTIVE membership
(`scopedToTenantMembers`, and the same predicate in the RLS policy), so no
tenant's register shows an erased request; reading one takes a role that is not
`app_user`.

An ACTIVE membership shows a workspace every request of a member who joined it
themselves (`TenantMembership.acceptedAt`). For a member who has not, it shows
only the requests recorded in that workspace
(`DataSubjectRequest.recordedInTenantId`), because the ones they made elsewhere
are another customer's.

The register therefore has two writers of requests — `dsar-register.ts` (an
admin, in a tenant) and `fulfilErasureRequestWithin` (the erasure, as the
system) — plus the container-start format repair `dsr-legacy-decrypt.ts`.
`tests/guards/dsar-register-writers.test.ts` holds that set.

### Which workspaces an erasure covers

After the erasure commits, every KEPT Managed Agents session in every workspace
where the person held a membership is deleted (Step 5c). Those workspaces are
read from the audit trail by `readErasureWorkspaces`
(`src/app-layer/jobs/dsar-erasure-workspaces.ts`), inside the erasure's own
transaction and before the pseudonymization, because by then no membership row
is left to read: a workspace counts when the person's own row is there, when a
membership writer's row names them as its entity (SCIM's lifecycle rows, the
org-admin fan-out, the platform-admin tenant creation), when a REMOVAL names
them as `detailsJson.targetUserId` (#5940: `MEMBER_REMOVED`,
`MEMBER_DEACTIVATED`, `SCIM_USER_DEACTIVATED`, `ORG_ADMIN_DEPROVISIONED`,
`ACCESS_REVIEW_DECISION_EXECUTED`), or when the org trail's fan-out row lists
it. The same function prints the command's plan.

Some membership writers record no row naming the person at the JOIN —
credentials signup, SSO just-in-time provisioning, an org admin creating a
tenant, the org-admin fan-out into a new org tenant, the staging seed. Since
#5940 their workspaces are found from the removal instead: `planErasure`
refuses while any membership is left, so every erasure is preceded by one, and
every removal and deactivation names the person. Two gaps remain, and the plan
lists them every time rather than claiming completeness: a removal written
before #5940, which carries no `targetUserId` (the trail is immutable, so they
were not backfilled), and the tenant purge, which deletes a purged tenant's
memberships without naming anybody and runs its own Managed Agents clean-up
first. A membership row naming the person under an action the module does not
list is reported as undecided, and the command refuses `--confirm` until it is
classified. A `targetUserId` under an action it does not list is ignored: the
key is the actor convention on many rows that say nothing about a membership.

The user id in a removal row's `detailsJson` is streamed to the tenant's SIEM
with the rest of `detailsJson` (Epic C.4), as `targetUserId` already was on the
DSAR, access-review and org fan-out rows: an opaque id, never an e-mail. After
the erasure the id resolves to nobody — the `User` row is gone — but the audit
trigger permits only `userId` → NULL, so the id stays in those rows.

`dsar-export.ts` is unchanged: it still throws if called and is still
unregistered.

Its sibling `planErasure`, in the same module, is the **dry run** — it reports
which references would refuse the Stage 2 hard delete for a given subject, and
writes nothing (`writes: 0`, asserted by capturing every statement it issues).
The operator command prints it before anything is written.

**Erasure refuses up front when anything blocks it** (#5595, owner decision
2026-11-14). `eraseUser` runs `planErasure` inside its own transaction before
its first write and throws `ErasureBlockedError` (a 409 `ConflictError`
carrying the blockers) when the plan lists any. Each blocker names a `reason`:

| `reason` | Meaning |
|----------|---------|
| `IMMUTABLE_AUDIT_TRAIL` | `OrgAuditLog.actorUserId` / `targetUserId` names the subject. The table is append-only and hash-chained, so the reference stays. |
| `STAMPED_DECISION_ACTOR` | A recorded decision names the subject as its actor: `AccessReviewDecision.decidedByUserId` / `executedByUserId`, `AccessReviewConnectedDecision.decidedByUserId`, `ControlException.approvedByUserId` / `rejectedByUserId`, `RiskTreatmentPlan.completedByUserId`, `TreatmentMilestone.completedByUserId`. A pair CHECK or a one-way trigger keeps that actor set. |
| `RESTRICT_REFERENCE` | Any other `ON DELETE RESTRICT` / `NO ACTION` reference (a membership, a notification, …), which can be resolved and the erasure re-run. |

The first two sets are `ON DELETE RESTRICT` in the database (migration
`20261114140000_dsar_erasure_audit_references_restrict`), and `planErasure`
treats them as blockers whatever action the catalog reports, because a SET NULL
on any of them fails part-way on the trigger or the CHECK. `AuditLog.userId` is
not among them: erasure pseudonymizes it, as described below. Erasing a person
whom the org audit trail or a stamped decision names is not possible today; it
would need a pseudonymisation of those records, which was considered and not
chosen.

Two deviations from the original brief, both flagged: (a) `DataSubjectRequest`
carries **no `tenantId`** — a DSAR is user-scoped/cross-tenant, and a `tenantId`
column would (correctly) pull the table into the RLS-coverage requirement; the
relevant tenants are derived from the user's memberships at execution time.
`recordedInTenantId` names the workspace that recorded the request (an
older one takes it from the audit row its recording wrote). It has no foreign key, because the request outlives the workspace.
(b) The interactive intake (HTTP route + verification email) sequences with the
export pipeline (Stage 2) rather than landing as a non-executing stub here.

## Workflow

1. The user submits a DSAR (`EXPORT` or `ERASURE`).
2. A verification email goes to the user's verified address; status is `RECEIVED`.
3. The user clicks the link → status `VERIFIED` (`verifiedAt` set).
4. **ERASURE only — 24h cooling-off.** The erasure job does not fire until
   `DSAR_COOLING_OFF_HOURS` (24) after `VERIFIED`, giving the user time to cancel
   an irreversible deletion (`coolingOffElapsed()` in `dsar-erasure.ts`).
   Cancellation (`DELETE /api/me/dsar/<id>`) is allowed during this window only.
5. A background job runs the `VERIFIED` request → status `IN_PROGRESS`.
6. `EXPORT` produces a signed bundle (7-day TTL) and emails the link; `ERASURE`
   runs the cascade. Status → `COMPLETED`; a confirmation email is sent.

Erasure additionally requires step-up verification: email click-through **plus**
password re-entry (credentials auth) **plus** an MFA challenge (if enabled).

Every transition emits an audit entry (category `access`): `DSAR_REQUESTED`,
`DSAR_VERIFIED`, `DSAR_CANCELED`, `DSAR_COMPLETED`, `DSAR_REJECTED`. These are
retained indefinitely — they document the platform's compliance with the request.

## Rejection criteria

Not every DSAR can be honored as submitted (ERASURE only — EXPORT is always
safe). Reasons are the `DSAR_REJECTION_REASONS` constants in `src/lib/dsar.ts`,
evaluated by the pure `evaluateDsarRejection()`:

| Reason | Why | How the user resolves it |
|--------|-----|--------------------------|
| `LAST_OWNER` | Erasing the sole ACTIVE OWNER of a tenant orphans it. | Transfer ownership, or delete the tenant, then re-request. |
| `OUTSTANDING_BALANCE` | Unpaid billing. | Finance resolves the balance first. |
| `LEGAL_HOLD` | An active legal hold (the hold feature is a future addition; reserved). | The hold must be lifted by legal. |

`LAST_OWNER` is checked first — it is the most common and the only one the user
can resolve themselves.

The erasure command applies it (#5940, owner decision 2026-11-25):
`LAST_OWNER` is computed from the subject's live memberships (by the time an
erasure may run it is 0, because `planErasure` refuses while any membership is
left, but it is asked rather than assumed). The product holds no balance and no
legal hold for a person, so those two are passed as absent, and every plan
prints that they remain the operator's check.

## Audit-log pseudonymization (not deletion)

Erasure **pseudonymizes** the audit trail — it sets `AuditLog.userId = NULL` for
the user's rows — rather than deleting them. Rationale:

- Deleting audit rows breaks the hash chain and is **refused by the
  `IMMUTABLE_AUDIT_LOG` trigger** by design.
- GDPR **Art. 17(3)(b)** exempts processing necessary for compliance with a legal
  obligation — the audit trail *is* that obligation. The lawful basis to retain
  the *record of the action* survives the erasure of the *actor's identity*.

So the action is retained; the identifying `userId` is removed.

**What an erasure leaves in the trail (#5950, owner decision 2026-11-25).** A
row written since #5950 names a person by id only — the user id, never an
e-mail address or a name, in `details` or `detailsJson` — so after an erasure
only the id remains, and it resolves to nobody. **Rows written before #5950
keep what they hold**: some name the person by address or name in their text
(the member removal, deactivation and role-change rows, an access review's
execution rows, the invite, auditor, SCIM and employee rows). The erasure
cannot rewrite them: the entry hash covers `details` and `detailsJson`, and the
trigger below permits `userId` → NULL and nothing else. They are not
backfilled. The full list of writers is in
`docs/implementation-notes/2026-11-25-fix-5950-audit-ids-only.md`.

**Two gates, one of them narrowed.** Migration
`20260917130000_audit_log_immutable_permit_pseudonymization` narrowed
`audit_log_immutable_guard()` to permit exactly one UPDATE shape —
`OLD."userId" IS NOT NULL`, `NEW."userId" IS NULL`, and
`to_jsonb(NEW) - 'userId' = to_jsonb(OLD) - 'userId'`, which covers every other
column including `entryHash` / `previousHash`. DELETE stays unconditionally
refused. The PRIVILEGE gate was deliberately left alone: `app_user` still has
UPDATE and DELETE on `AuditLog` revoked outright, so tenant-path code cannot
attempt the write at all, permitted shape or not. Erasure therefore runs via
`runInGlobalContext`, which never drops to `app_user` — granting UPDATE back to
`app_user` would widen this to every tenant request in the product and is not
how erasure is to be made to work.

The trigger grades ONE ROW at a time against a SHAPE. It cannot know whose
erasure is running, so a statement that nulled `userId` on every row in the
table would satisfy it row by row. Not over-anonymizing is an APPLICATION
obligation — it lives in the `where` clause of the single `updateMany` inside
`eraseUser`.

**Values the audit extension records, and the auth hash (#5950 part 2, owner
decision 2026-11-25).** The Prisma audit extension writes the changed columns'
values into `diffJson` and `detailsJson.after` on every update and upsert in a
tenant context. Since #5950 part 2 it records a person column (`PERSON_COLUMNS`
in `src/lib/security/person-columns.ts`: a name, an address or a login of an
employee, a directory account, a pre-hire, a trust-center requester, a vendor
contact, a legacy application account, an invitee or a user) by field name only,
so an erasure leaves no value of it in a new row. **Rows written before keep
what they hold**: an identity or HRIS sync before #5950 part 2 recorded the
person's name and work address, before and after, and the erasure cannot
rewrite them, for the reason above. The auth rows' `identifierHash` is now the
keyed lookup hash of the address; it is pseudonymous data, and it no longer
resolves to the subject once their `User` row, which holds the same value as
`emailHash`, is gone, except to someone holding the deployment key and the
address. Rows written before carry an unsalted SHA-256 prefix, which anybody
holding the address can recompute; they keep it.

### The erasure is recorded IN the chain, and the verifier consults it

"Hash chain intact" names two properties, and pseudonymization splits them.
The STORED chain survives byte-for-byte — that is the trigger's doing. The
RECOMPUTED chain does not: both verifiers rebuild each `entryHash` from the
row's current columns with `actorUserId: row.userId`, and `actorUserId` is one
of the ten `HASH_FIELDS`, so a row hashed while `userId` held the subject no
longer recomputes once `userId` is NULL. A lawful erasure produced `valid:
false` at the first pseudonymized row — the exact signature the product uses to
prove tampering (issue #2682).

The repair, decided by the repo owner on 2026-09-20: **record the erasure in
the chain, and have the verifier consult the record.** `eraseUser` writes an
`ERASURE_EXECUTED` audit entry — one per tenant whose chain it touched, in the
SAME transaction as the pseudonymization — naming each affected `AuditLog.id`
together with the hash that row recomputes to once `userId` is NULL.
`verifyAuditChain` and `verifyTenantChain` excuse a mismatch only for a named
row whose recomputation equals that committed value, and both report the count
in `toleratedPseudonymizations` so a green verification still says how many
rows were erased.

Three properties make that safe rather than a verifier taught to look away, and
each is asserted by a live-tampering test in
`tests/integration/dsar-erasure-audit-survival.test.ts`:

- **The tolerance is `userId`-only.** The recorded hash commits to the row's
  nine other hashed fields, so any other edit to a named row changes the
  recomputation and the tolerance refuses it.
- **An un-named row gets nothing.** The trigger permits `userId` value → NULL,
  which is precisely the mutation an attacker can make; a `userId` nulled on a
  row no erasure entry names still breaks the chain.
- **The record is not privileged.** It is an `AuditLog` row inside the same
  chain, so forging it breaks the chain at the record — there is no second
  source of truth outside the chain's protection. That argument holds only for
  a HASHED record, so both verifiers read tolerances only from the hashed rows
  they actually walk: `AuditLog.entryHash` is nullable, `logAudit` and the
  lifecycle jobs still write unhashed rows with a caller-supplied `action`, and
  an unhashed record is one the walk never recomputes — it could never break,
  so it may never excuse.

The record identifies nobody: the entry carries `userId: null` and `actorType:
JOB`, and the hashes it stores are computed with `actorUserId: null`, so they
are a function of the post-erasure row alone. Rows whose stored hash did not
recompute BEFORE the erasure get no tolerance recorded, so an already-broken
chain stays broken through an erasure rather than being laundered by one; the
count of those appears in the entry as `rowsWithoutTolerance`. The mechanism
and its security argument live in `src/lib/audit/erasure-record.ts`.

**How this is enforced.** Behaviourally, in the `erasure pseudonymizes the audit
trail` block of `tests/guardrails/dsar-workflow-coverage.test.ts`: it RUNS
`eraseUser` against the in-memory probe in `tests/helpers/dsar-erasure-probe.ts`
and grades the operations it issued and the rows it left behind. It does not read
this document, and it does not read the source of `dsar-erasure.ts` — the
assertion it replaced (#2287) was satisfied by a JSDoc paragraph saying the right
words while the code did nothing of the kind. Since Stage 3 the grading is LIVE
rather than pinned: the run reports `EXECUTED` and the `B.` cases assert the rows
survived, carry a NULL `userId` for the subject only, and kept their hash chain.
The `A1`/`A2` tripwire that asserted the stub was still a stub is gone — its
failure was the handshake, and it was deleted in the same commit that
implemented the function. The oracle's own ability to discriminate is proved
separately, by driving deliberately broken synthetic implementations through the
same harness (`C1`–`C9`).

Order and atomicity are covered by `tests/unit/dsar-erasure-execute.test.ts`,
which the probe cannot reach: its client never fails, so it cannot see that the
pseudonymization must precede the hard delete (`AuditLog.userId` is ON DELETE SET
NULL, so deleting first would let the FK action do it and leave the receipt
reporting zero), nor that a hard delete refused by an ON DELETE RESTRICT
reference must roll the pseudonymization back with it — the trigger permits
value → NULL and nothing else, so a half-run erasure cannot be undone.

The DB-level half of the invariant (the `IMMUTABLE_AUDIT_LOG` trigger and the
`REVOKE`) is covered by `tests/integration/audit-immutability.test.ts` and
`tests/guards/audit-immutability-guardrails.test.ts`. That second file's Prisma
UPDATE scan carries exactly one exemption — this erasure module — and the test
beside it asserts the exemption is load-bearing and narrow: UPDATE verbs only,
one call, inside the erasure transaction, writing the one column the trigger
permits.

## Export bundle contents

The Stage 2 bundle (`EXPORT_BUNDLE_FILES` in `dsar-export.ts`), produced under a
one-time-use prefix in the evidence S3 bucket with a 7-day signed URL:

- `user.json` — the User row, all fields.
- `tenants.json` — each tenant the user is a member of (their membership row, not
  the tenant's data).
- `sessions.json` — `UserSession` history.
- `audit-log-as-actor.json` — every `AuditLog` entry where the user is the actor.
- `authored-content/` — Risk descriptions, Task comments, etc. they wrote
  (decrypted via the per-tenant DEK — it is the user's data).
- `metadata.json` — version, timestamp, request id, signed checksum.

## The one-person export (F4)

An access request is answered with one file of everything the workspace that
recorded it holds about the person, whether the request names an account, an
employee or a CRM contact. It is built by `usecases/person-export/`:

- **Prepare.** A handler holding `admin.compliance_dsar_manage` prepares it from
  a verified request (`POST /api/t/:slug/admin/dsar-requests/:id/exports`). Each
  part of the product reads its own tables, as its manifest classifies them
  (`src/lib/dsar-person-export/platform-manifest.ts`,
  `src/lib/modules/<m>/person-export-manifest.ts`, held by
  `tests/guardrails/person-export-manifest.test.ts`): the rows about the person
  with their own fields, less secrets and key material, and the records that
  name them with the role and dates. The file is a ZIP with one JSON file per
  part and a `README.txt` that lists every table, its count, anything cut at the
  per-table cap, what was not read and why, and each file's SHA-256. Nothing
  found is refused as not found. The register shows counts only.
- **Release.** A second person holding the same key releases it
  (`…/exports/:exportId/release`), and must also hold the key of every sealed
  part that holds rows: pay and sickness (`erp.payroll_view`,
  `erp.medical_view`) and an individual's trade (`erp_accounting.view`). The
  preparer may release their own only where an owner has switched on the
  workspace's setting (`…/dsar-requests/export-setting`, off by default); the
  export then records `releasedAlone` for good, and the database refuses it
  while the setting is off. Nobody prepares or releases an export about
  themselves.
- **Deliver.** Release answers a one-time link, valid seven days
  (`/api/dsar-export/<token>`, the token kept only as its hash). It opens once;
  the releaser's own download (`…/download`) is the fallback and counts as the
  one delivery. The file is deleted as it is handed over.
- **Expire.** The daily `data-lifecycle` job ends a released export whose link
  lapsed, and a prepared one nobody released within seven days, and deletes
  their files. The export row keeps its counts, its people and the file's
  SHA-256.

Each workspace answers for its own records: a person who belongs to several
asks each. Of the tables held across workspaces only the person's own account
row is read, and the assistant's conversations, which only the person can read,
are left out with the reason.

## What happens to authored content

Content the user **authored** (Risk descriptions, Task comments, evidence they
uploaded) is **preserved**, not deleted — re-attributed to a "former user". The
user wrote it *as a user of the platform*; the platform retains operational
records of platform activity (audit, compliance) after the user is erased. The
erasure flow distinguishes **PII identifying the user** (erased / pseudonymized)
from **data they authored** (retained, attribution anonymized). Only the former
is in scope for Art. 17.

## Agent memories linked to the person

An agent's memory (`AgentMemory`, `docs/agent-memory-design.md`) is a short fact
the agent keeps between runs. The agent drew it from a run, or a person gave it to
the agent (a starting fact, owner decision D-MEM-12). A fact recognised as
being about a member carries their id (`subjectUserId`, owner decision D-MEM-8),
whoever wrote it. The erasure
**deletes** every memory linked to the subject that way, in every workspace,
inside its own transaction (owner decision D-MEM-10, agent memory Step 8), through
`AgentMemoryRepository.deleteNamingPerson`, the table's one write seam. A
refused erasure rolls the delete back with everything else. The receipt and
the operator command report the count (`agentMemoriesDeleted`), never a memory.
The column has no foreign key, so `planErasure` never lists it as a blocker.

**A fact the person added stays.** A starting fact names who added it by a plain
id (`addedByUserId`). It is data they authored about the work, not data about
them, so the erasure keeps it, as it keeps their comments. The id stays on the
row and no longer resolves to anybody, and the Memory page then says that the
person who added it is no longer in the workspace. A starting fact that is about
the subject is deleted like any other memory linked to them.

**A memory that mentions the person without a link to them is not found.**
Remember links a fact by the work email address in it and drops one the model
marked as naming a person without an address. A starting fact is linked by the
same address rule, but no model marks it: the person who adds it confirms that no
fact is about somebody it does not name by address. Two kinds stay behind:

- a name with no address that neither the model marked nor the person who added
  it noticed is kept with no link;
- a fact that names the person beside another member's address is linked to that
  other member ("ana@example.com covers for Ivan Petrov" is linked to Ana).

Each stays until somebody deletes it on the Memory page, a newer memory replaces
it (a run never replaces a fact a person added), or it expires (at most 365 days
after it was kept).

So the operator has each workspace look for such mentions before the erasure:
`docs/runbooks/dsar-erasure.md`, step 8.

**A downloaded copy is out of reach.** A person may download what an agent
remembers as a file (D-MEM-13). No erasure, expiry or deletion in Inflect reaches
it: whoever downloaded it is responsible for it. The audit trail names each
download (`AGENT_MEMORIES_EXPORTED`), with the agent and the count.

## Notes that mention the person

A workspace can keep one vault of Markdown notes (`KnowledgeVault`,
`KnowledgeNote`). **The erasure does not search it and changes nothing in it**
(owner decision). A note is free text an administrator chose to import. Nothing
marks it as being about somebody, and a person can be named in the text, the file
name or the folder name. A name alone does not say who is meant, so no program
decides which notes go.

The workspace looks by hand: an administrator finds the person in the notes they
imported, takes the mentions out, and imports the notes again, or deletes the
vault. Either way the removed text leaves the search index with the note
(`docs/data-retention.md`).

The vault row names who started the last import by a plain id (`importedByUserId`,
no foreign key), so it never blocks an erasure. After it, the id resolves to
nobody.

`docs/runbooks/dsar-erasure.md`, step 9, is the check before the erasure. An
import is refused while search does not cover notes, so a workspace has a vault
only where it does.

## Files the person was still sending

An upload in pieces that the person had not finished holds their bytes at the
file storage, named only by its `StoredUpload` row. The delete takes the person
off the row (`ON DELETE SET NULL`). Once the erasure has committed it ends those
uploads, removes the bytes and deletes the rows (`removeUploadsWithoutSender`).
If the storage does not let go of them, the row stays, without the person, and
the daily `data-lifecycle` job tries again.

A ZIP import the person had started is ended the same way, wherever it stood:
its archive and what it was unpacking are removed, and its row
(`removeImportsWithoutStarter`). What it had already added stays, as evidence
the person uploaded.

## Imported client data that mentions the person

An audit firm can import a client's own data for an audit (`AuditDataset`, its
lines and its summaries, Infleqt Audit 6a and 6d). **The erasure does not search it and changes nothing in
it.** Customers and suppliers are never imported: no field takes them. A product,
a product group or a warehouse can still be named after a person, and the start
of a refused cell is kept with a file that was not accepted. No program decides
which of those names a person.

Lines are never changed one at a time, because the dataset's hash proves it is
whole. A partner or a manager deletes the dataset, and imports the corrected file
again if the audit needs it. That takes its summaries too. Removing only the lines
of a completed audit does not: the summaries keep each item's name and group.

A dataset names who imported it, who deleted it and who removed its lines by a plain id with no foreign key,
so it never blocks an erasure. After it, the id resolves to nobody.

## An auditor's inventory work that mentions the person

An audit firm records the balance of a client's inventory accounts beside the
stock list (`AuditInventoryLedgerBalance`, Infleqt Audit 7a), with which accounts,
which trial balance and why the two differ. **The erasure does not search it and changes
nothing in it.** The page asks for no person, and the texts are free text a person
wrote. Records are only added and cannot be edited, because they are what the
auditor concluded from; they go with the audit.

A record names who made it by a plain id with no foreign key, so it never blocks an
erasure. After it, the id resolves to nobody.

**A test count names people** (`AuditInventoryCountPlace`, Infleqt Audit 7b): who
counted at a place and who stood by for the client, as the auditor typed it. Those
two texts are encrypted and are not searched, and a warehouse, an item, a note, a
decision about a difference or the conclusion can name a person too. The erasure finds none of them and changes nothing: like the
rest, the record is what the auditor concluded from. Each workspace looks for the
person in its own counts and decides about them.

**A calculation over a stock list** (`AuditInventoryRun`, Infleqt Audit 7c) asks for no
person. An item it lists, the note of a decision, a conclusion and the reason it was set
aside can name one. The erasure neither finds nor changes them, for the same reason.

## Employment records kept by law

An employer keeps payroll and employment records for fifty years, so Art.
17(3)(b) applies to ERP's employment records (Inflect Business P22): the erasure
**restricts** them instead of deleting them. Every `ErpEmployment` whose
`accountUserId` is the subject is stamped `restrictedAt` with the basis
`DSAR_ERASURE` and loses the account id, inside the erasure's own transaction
and in every workspace, through `src/lib/modules/erp/erasure.ts`. A restricted
employment is read only by a person holding `erp.payroll_view`, and a database
trigger refuses lifting the restriction. The receipt and the operator command
report the count (`employmentRecordsRestricted`), never whose records they are.
An employment that was never linked to an account is not found by the erasure:
the HR lead restricts it by hand (basis `HR_REQUEST`).

Payroll (Inflect Business P23) is kept by the same rule. Pay terms, pay
components, payslips and salary instructions name an employment and no account,
so the erasure changes none of them: restricting the employment is what stops
anybody but a person holding `erp.payroll_view` from reading them.
