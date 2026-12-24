# Auditors in Inflect

> **Status: living design** — how a person auditing an organisation works in
> Inflect: a fieldwork Auditor role, a read-only External auditor role whose
> reach the client grants, and the fixes around them. The **Current state**
> section is true today. The **Roadmap** section is the plan, one pull request
> per step, each a sub-issue of tracking issue #6029. If the code contradicts a
> fact here, the code wins and the pull request that finds it corrects this
> document.

## Current state (true today)

An auditor can record fieldwork, review findings, comment and request evidence in Inflect.

**A tenant member with the built-in `AUDITOR` role is a reader with exports, plus fieldwork.**

- **Its rung and permissions.** It sits on rung 2 of `ROLE_ORDER` (`src/lib/tenant-context.ts`), so `canWrite` is false. Its permission set is in `src/lib/permissions.ts` (`getPermissionsForRole`).
- **What it can do:**
  - read every product area;
  - export PDF reports, frozen pack and readiness files, and the test evidence bundle;
  - read the audit log;
  - use Ask;
  - read the agent register;
  - decide an access review it is assigned to;
  - read the auditor agent's workpapers (`audits.workpaper_view`), on the workpapers page (`/audits/workpapers`, linked from the Audits hub);
  - record an audit checklist result and notes, "Not applicable" included, through `audits.fieldwork` (#6035). The floor is `canWrite || (canRead && audits.fieldwork)` in `src/app-layer/policies/audit-fieldwork.policies.ts`, read only by fieldwork (`tests/guards/audit-fieldwork-floor-reach.test.ts`). The audit's own fields still take `canWrite`. A Fail it records opens the finding and an unassigned remediation task (`createChecklistFailureTask`);
  - raise a finding: `findings.create`, which the role now holds, with `canWrite` or the fieldwork key. Raised that way, a finding may not set the client's fields (assignee, owner, due date, root cause, corrective action): 403 `FIELDWORK_FINDING_SETS_CLIENT_FIELDS`;
  - prepare and review findings raised in an audit (#6036). A finding raised in an audit starts on the audit team's review track, `Finding.reviewState` Draft → Prepared → Reviewed, beside its remediation `status`. Any fieldwork holder prepares it; another reviews it, approving it or returning it to Draft with notes. The reviewer is never the preparer (also the CHECK `Finding_reviewer_is_not_preparer`) and never the assignee. The rules are `src/lib/finding-review.ts`, and the only writer is `usecases/finding-review.ts`;
  - edit the text (title, description, type, severity) of findings it raised (`Finding.raisedByUserId`). Nobody edits a prepared or reviewed finding's text: 409 `FINDING_TEXT_FROZEN`.
- **Reviewed findings roll forward** (#6036 Step 7b). `createAuditCycle` copies the previous cycle's Reviewed findings into the new cycle of the same framework, in its transaction (`usecases/audit-readiness/carry-forward.ts`). The copies are Open, at Draft, attached to the cycle by `Finding.auditCycleId`, and name their original (`carriedForwardFromId`, one copy each by a partial unique). Draft and Prepared findings stay behind, counted on the cycle page. Readiness scoring counts a cycle's directly attached findings.
- **Comments** (#6037). Anybody who can open a control, evidence, a finding or an audit checklist item reads its discussion; `comments.create` (Owner, Admin, Editor, Auditor) posts a comment or a reply, and edits or removes one's own; `comments.moderate` (Owner, Admin) removes anybody's. A top-level comment starts a thread; replies are one level deep. One `Comment` table, one composite foreign key per kind of item with a CHECK that exactly one is set, an encrypted and sanitised body, RLS, and a trigger that keeps a reply on its thread's item. A removed comment keeps its row with the text gone, so its replies survive. Audit rows and notifications never carry the text. A new comment notifies the item's owner or assignee (a finding's assignee and raiser; a checklist item has none) and, for a reply, the thread's earlier commenters, bell only (`COMMENT_ADDED`). The only writer is `usecases/comments.ts`; the rules are `src/lib/comments/comment-rules.ts`, and `tests/guards/comment-grants-no-edit.test.ts` holds that commenting reaches no write permission of the item.
- **Evidence requests** (#6038 Step 9b). A fieldwork holder asks the client for evidence for an audit. A request is numbered per audit (R-1, R-2…) and moves Draft → Open → Submitted → Accepted, with Returned (with a reason) and Cancelled; an accepted request can be reopened. It names one to five requesters, each on the fieldwork floor, and, once open, one to five requestees, each holding `evidence.upload`, never on both sides; a trigger holds the counts and the sides. Any requester edits it, opens it, accepts, returns, reopens or cancels it, and nobody accepts a response they submitted (also a CHECK); any requestee links evidence and submits. A draft is seen only by fieldwork holders. Opening one or many drafts of one audit can email the requestees, one email per person per act listing every request it opened (`EVIDENCE_REQUESTS_OPENED`), never the description. A completed or cancelled audit's requests are read-only. Evidence linked to a request downloads on the same terms as evidence linked to a control. A request also takes comments (`EVIDENCE_REQUEST`). Requests import from parsed CSV rows, at most 500, as drafts or opened (an opening import sends each person one email), skipping a title already in the audit and reporting each refused row with its reason; they export as CSV with fixed column keys, people named rather than addressed (Step 9c). The API is under `/api/t/:slug/audits/evidence-requests`. The screens (Step 10) are the audit pane's Evidence requests section, `/audits/requests` (filters, export), `/audits/requests/import` (a CSV read in the browser, previewed, then imported as drafts or sent, for fieldwork holders) and a page per request whose buttons are its `actions`. Step 11 rings the bell (`EVIDENCE_REQUEST_UPDATE`) after each step commits, for the side its sentence speaks to and never the actor: opened, returned and reopened for the people asked, submitted for the requesters, accepted and cancelled for both, and an opening for someone added to a request already out; a daily job (`evidence-request-due-notification`) reminds both sides of open or returned requests due in a week, tomorrow and today; the due date is a calendar source (one event per person asked) and a digest source (both sides, never a client user). None of it speaks of a request still waiting in a completed or cancelled audit. The rules are `src/lib/audit-evidence-requests/rules.ts`, and the only writer is `usecases/audit-evidence-requests.ts` (`tests/guards/audit-evidence-request-single-write-seam.test.ts`).
- **What it cannot do:**
  - run or record a control test;
  - create an audit or cycle, or freeze or share a pack;
  - verify the audit log chain;
  - download evidence linked to no control and to no evidence request.
- **It reads the DSAR register** (`admin.compliance_dsar_view`), from a link on the Audits hub. It cannot record or move a request. The edge admits it to a GET of `/api/t/:slug/admin/dsar-requests` only (`DSAR_VIEW_READ_PATHS`).
- **It holds no `audits.share`.** Sharing is decided by built-in role, OWNER or ADMIN (`src/lib/audit-readiness/access.ts`).

**The `EXTERNAL_AUDITOR` role exists, and nobody holds it** (#6041, Step 12; deploy 1 of 2).

- **What it is.** The `Role` enum's last value, on rung 0 of every coarse ladder, with an all-false permission set (`noPermissions()` in `src/lib/permissions.ts`). It never carries a custom role (`BUILT_IN_SCOPE_ROLES`, and both built-in-scope CHECKs, widened by `20261202120100_built_in_scope_roles_external_auditor`).
- **Where it reaches.** Only its own namespace, `/t/:slug/external-audit/**` and GET `/api/t/:slug/external-audit/**`, plus the MFA challenge and enrolment paths. The edge enforces that (`checkExternalAuditorAccess` in `src/lib/auth/guard.ts`, GET and HEAD only), `getTenantCtx` and `getLegacyCtx` refuse the role (`EXTERNAL_AUDITOR_SCOPE`), and the `(app)` layout sends it to the namespace (`src/lib/server/external-auditor-frame.server.ts`). The namespace has a frame of its own beside `(app)` (owner decision 2026-12-02), and its home page says that nothing has been shared yet.
- **Who writes it.** Only its own invitation (#6044, Step 15, below). Every other writer refuses it: invites from the members page, the direct add, the members-page role change (in both directions), an access review's MODIFY (at submission and at close), SCIM, Entra group mappings, SSO JIT, custom-role bases and agent transfers. The census is `tests/unit/external-auditor-role-writers.test.ts`.
- **What it may read: its grant** (#6042, Step 13). An `ExternalAuditorGrant` names one membership (or, before redemption, one invitation; a CHECK holds exactly one), an explicit scope mode, a required expiry and a revocation stamp. Its areas (`ExternalAuditorGrantArea`: controls, evidence, policies, risks, assets, vendors, tests, findings, audits, audit packs) each carry view, and download only on evidence (two CHECKs). A `CYCLES` grant names its cycles (`ExternalAuditorGrantCycle`, composite FKs, cascading with the cycle). Its writers are the admin pane and redemption (Step 15, below). The tenant's default (`ExternalAuditorGrantTemplate`) is configuration, never read for authority.
- **How it is applied.** `getExternalAuditCtx` (`src/app-layer/context.ts`) builds the namespace's context: a person only (an API key is refused), an External auditor only (`NOT_EXTERNAL_AUDITOR`), and the grant read fresh on every request onto `ctx.externalAudit` (`resolveExternalAuditAuthority` in `src/lib/external-audit/authority.ts`). None, revoked or expired reads as the empty authority. `src/app-layer/policies/external-audit-scope.ts` then refuses an area the grant does not cover, writing an `AUTHZ_DENIED` row (`EXTERNAL_AUDIT_NO_GRANT`, `_GRANT_EXPIRED`, `_AREA_NOT_GRANTED`, `_DOWNLOAD_NOT_GRANTED`; the expiry is re-checked at use), and builds each area's `where`. `WORKSPACE` reads the tenant's live rows. `CYCLES` reads what the live cycles' frameworks reach: the controls mapped to them, applicable or not (owner decision 2026-12-02); the evidence, policies, risks, assets, test plans and runs and vendors linked to those controls; findings linked to them plus findings attached to a chosen cycle or one of its audits (owner decision 2026-12-02); the cycles' audits. Packs are frozen or exported only, in either mode. With no live grant, or `CYCLES` with no live cycle, every builder matches nothing.
- **What it reads, server side** (#6043, Step 14a). GET routes under `/api/t/:slug/external-audit/`: `[area]` (a cursor page, `?cursor=&limit=&q=`, at most 100 rows) and `[area]/[id]` (one record; an audit pack answers with its pack view), for controls, evidence, policies, risks, assets, vendors, tests, findings, audits and audit-packs; and `files/[fileId]/download`, the only download. The reads live in one module, `usecases/external-audit-reads.ts`: each asks the area's assert first, reads through the grant's scope, is never cached, and selects a projection that names nobody — no owner, assignee, executor, creator, user id, name or address (owner decision 2026-12-02). A linked control, audit or cycle outside the scope is left out of a row; a record outside it is a 404. TEXT evidence shows its body and LINK evidence its URL; a FILE's storage key never leaves. The download passes every gate a member's does (`serveEvidenceFileInTx`, shared with `downloadEvidenceFile`), then requires a live holder in scope, and is recorded as a member's download is (`EVIDENCE_DOWNLOADED`, distribution channel `EVIDENCE_DOWNLOAD`). The pack view is the share page's own builder (`buildSharedPackView`) with every person key removed from the snapshots. `tests/unit/external-auditor-namespace-confinement.test.ts` holds that only the namespace builds its context and that its routes are GET-only and use no member context; the edge test holds that every other tenant route refuses the role.
- **What it shows** (#6043, Step 14b). The namespace's pages sit in their own frame (`src/app/t/[tenantSlug]/external-audit/layout.tsx`): the workspace's name, a sign-out, a banner saying who shared access (their display name: the one person the namespace names, as the issue asks) and until when, the cycles a `CYCLES` grant reaches, and a navigation of only the areas the grant opens. That banner reads `getExternalAuditOverview`, which describes the caller's own grant from the live authority on the context and reads no register. The home lists the opened areas, or says nothing has been shared (no grant, an expired one, or one naming no area). Each area is a read-only list (`EntityListPage`, searched and cursor-paged through the area's route, no selection, no create) whose row opens a side sheet with the record's detail read; an evidence FILE offers its download only where the grant allows it, and a LINK's URL is a link only when it is http(s). An audit pack opens a page of its own rendering the share page's view (`SharedPackView`, extracted from the share client, which keeps its return channel) over the people-free payload. An unknown or ungranted area, and a pack outside the scope, is a 404.
- **How access is given** (#6044, Step 15, server). `POST /api/t/:slug/admin/external-auditors` (`admin.members`) invites an External auditor: `inviteExternalAuditor` (`usecases/external-auditors.ts`) writes the invitation and its grant in one transaction, and the acceptance link is emailed under the shared invite budget. The grant names its areas, its scope (the workspace, or chosen live cycles; `CYCLES` needs at least one) and a required expiry, in the future and at most a year out; the pane's form starts from the tenant's template (`PUT …/template`), which nothing reads for authority. Redemption makes the `EXTERNAL_AUDITOR` membership only while the grant stands and moves the grant onto it in the same transaction; a person already ACTIVE in the workspace, in any role, is refused at the invitation and at redemption, and a pending invitation for another role is never replaced. `PUT …/:grantId` changes the areas, scope or expiry. `POST …/:grantId/revoke` stamps the grant and nothing else (owner decision 2026-12-03): the membership stays and reads "nothing has been shared", a pending invitation is revoked with it, and a revoked grant is final (remove the member on the Members page, then invite again). Every change is an audit row with its before and after, naming the person by id or the invitation, never by address. The grant tables have two writers, the pane's usecase and redemption (`tests/guards/external-auditor-grant-single-write-seam.test.ts`).

**An external auditor never signs in.**

- **What they get.** A share link (`usecases/audit-readiness/sharing.ts`) gives a bearer-token, read-only view of one frozen pack, with each control's objective and the Statement of Applicability rows. Every link expires: 30 days by default, at most 365. They can send typed messages back (comment, evidence request, finding, question).
- **What they cannot do:**
  - open any evidence file;
  - see their earlier messages or a reply.
- **What is recorded:** each valid open of a link, on the link (last open and count, shown on the pack page), with an `AUDIT_PACK_SHARE_OPENED` audit row at most every 15 minutes.
- **What isn't:** the "auditor accounts" list records who may see which pack, but grants nothing.

**The ISA 315 framework (`ISA315-IT-2019`) shows "Available 0%" on the Frameworks list.** The list counts only direct control links. Its crosswalks to COSO, ISO/IEC 27001 and SOC 2 show only on the detail page's "Coverage from your other frameworks" panel.

## Owner decisions (2026-11-29)

1. **The Auditor role becomes the fieldwork role**, for internal auditors and for audit firms working in Inflect. It may:
   - record checklist results and notes;
   - raise findings and observations;
   - comment;
   - request evidence;
   - read the auditor agent's workpapers;
   - on findings: raise, comment, verify and close, and edit the text of findings it raised.

   It never edits the client's controls, evidence or policies, or the client's finding fields: assignee, due date, root cause, corrective action.
2. **A new built-in role, `EXTERNAL_AUDITOR`**, does what the Auditor role did until now, read only, over what the client grants in a separate admin pane:
   - per area, VIEW and DOWNLOAD;
   - optionally limited to chosen audit cycles: what is linked to the cycle's framework requirements;
   - DOWNLOAD means evidence files only.
3. **Evidence requests ("provided by client")** are a dedicated request list per audit, with their own statuses and screen, not Tasks.
4. **Comments** on audit checklist items, findings, evidence and controls.
5. **Share links stay**, fixed. The "auditor accounts" list is retired and replaced by invitations that create a real External auditor membership.
6. **Expiry:**
   - share links: 30 days by default, at most 365; existing open-ended links get 30 days from the deploy date;
   - External auditor access: expiry required, 90 days by default, renewable.
7. **Further defaults:**
   - the Auditor's DSAR view is made to work;
   - "Not applicable" is added as a checklist result;
   - a recorded Fail still opens the remediation task, unassigned.
8. **The audit team's review of findings** (2026-11-30, refining "verify and close" in decision 1; recorded on #6036). This is for the product used by auditors alone, with no client role in it:
   - a finding raised in an audit gets a review state, Draft → Prepared → Reviewed, beside its remediation status, which is unchanged;
   - one auditor creates and prepares it; another reviews it, approving it or returning it to Draft with notes;
   - the reviewer is any fieldwork holder except the preparer, and never the finding's assignee (for everyone);
   - the Auditor's text is the title, description, type and severity of findings it raised;
   - a reviewed finding stays in its cycle as Reviewed. When the next cycle is created for the same framework, every Reviewed finding is copied into it as Open, linked to the original; Draft and Prepared ones stay behind, and the new cycle says how many.
9. **Comments** (2026-11-30, recorded on #6037):
   - each top-level comment starts its own discussion thread; replies sit under it, one level deep, and a reply to a reply goes into the same thread;
   - the author edits their own comment (it shows "edited") and removes it; an Owner or Admin removes anybody's. A removed comment stays as "Comment removed", with its text gone, so its replies survive;
   - a new comment notifies the item's owner or assignee: a control's and evidence's owner, a finding's assignee and the person who raised it, nobody for a checklist item. A reply also notifies everyone who has already commented in that thread. The commenter is never notified.
10. **Evidence requests** (2026-12-01, recorded on #6038):
   - statuses: Draft → Open → Submitted → Accepted, plus Returned and Cancelled. An auditor can reopen an accepted request (→ Returned, with a reason);
   - numbering is per audit: R-1, R-2…;
   - anyone who can view audits sees requests; a draft is seen only by fieldwork holders and notifies nobody;
   - requesters: the creator plus up to four more (five in all), each doing fieldwork. All are notified; any of them may accept, return, reopen, cancel or edit. The acceptor is never the submitter;
   - requestees: one to five ACTIVE members who can upload evidence, never requesters. Any of them links evidence and submits; the submitter is recorded;
   - on opening, the auditor chooses whether to email the requestees. Skipping suppresses only the email; the bell (Step 11, built) still notifies;
   - CSV import and export. An import asks Draft or Open; if Open, the email choice follows. One email per requestee per opening act, listing every request opened for them;
   - defaults: an import skips a title already in the audit (case-insensitive), at most 500 rows; links change only while Open or Returned; a completed or cancelled audit makes its requests read-only.

## Rules every step obeys

- **The Auditor stays on rung 2.**
  - Fieldwork is its own key, `audits.fieldwork`.
  - Its floor is `canWrite || (canRead && audits.fieldwork)`, in `src/app-layer/policies/audit-fieldwork.policies.ts`. That is the same shape as the agent-governance floor `AI_ADMIN` uses.
  - Raising the rung would admit the role to most of the product's writes.
  - A reach test fails when a control, evidence or policy write path reads the floor.
- **The External auditor sits on rung 0**, with an all-false `PermissionSet`.
  - Its grant lives on the request context (`ctx.externalAudit`), never inside `appPermissions`. Otherwise every route reading a `<domain>.view` key would admit it without applying the cycle scope.
  - It reaches only its own read namespace, `/t/:slug/external-audit/**` and GET `/api/t/:slug/external-audit/**`. That is enforced at the edge, in `getTenantCtx` and in the `(app)` layout.
  - So every other route refuses it by default, and a route added later cannot leak to it.
- **`Role` is a database enum, so `EXTERNAL_AUDITOR` lands in two deploys, as `AI_ADMIN` did.**
  - Deploy 1: the value and every reader. Deploy 2: the writers.
  - It is appended last, because job actor pickers sort `TenantMembership.role` ascending.
  - A census test names every writer.
- **Grants are per membership.**
  - The scope mode is explicit (`WORKSPACE` or `CYCLES`). `CYCLES` with no cycle sees nothing, so deleting a cycle never widens a grant.
  - A tenant default template is copied into a grant when an auditor is invited, and is never read for authority.
- **One `Comment` table.**
  - One nullable composite-foreign-key column per target, with a CHECK that exactly one is set.
  - Encrypted body (Epic B) and sanitised.
  - RLS.
  - Audited without the body.
  - Commenting on a target never grants editing it.
- **Every new value of an existing enum lands one pull request before its first writer**, in a migration of its own: `NotificationType`, `ChecklistResult.NOT_APPLICABLE`.

## Roadmap (future direction)

One pull request per step, in this order. Each is a sub-issue of #6029.

| Step | Issue | What |
| --- | --- | --- |
| 1 | #6030 | The Frameworks list says "partly covered from your other frameworks" where the crosswalks reach a framework's requirements. The percentage is unchanged |
| 2 | #6031 | The shared pack page shows the control objective and the Statement of Applicability rows |
| 3 | #6032 | Share links require an expiry, and opening one is logged |
| 4 | #6033 | The Auditor role's dead keys: `audits.share` removed, DSAR view made to work |
| 5 | #6034 | A workpapers page, and the Auditor role reads workpapers |
| 6 | #6035 | Fieldwork: checklist results (with "Not applicable") and raising findings |
| 7 | #6036 | The audit team's review of findings (Draft → Prepared → Reviewed), the Auditor's text edits, and reviewed findings carried into the next cycle |
| 8 | #6037 | Comments on checklist items, findings, evidence and controls |
| 9 | #6038 | Evidence requests: model, status machine and API |
| 10 | #6039 | Evidence request screens |
| 11 | #6040 | Evidence request notifications, due reminders, calendar and digest |
| 12 | #6041 | `EXTERNAL_AUDITOR`, deploy 1: the value, every reader, the gates; no writer |
| 13 | #6042 | External auditor grants, the context resolver and the scope core |
| 14 | #6043 | The external-audit read namespace, with the evidence download as its only download |
| 15 | #6044 | `EXTERNAL_AUDITOR`, deploy 2: invitations and the admin pane `/admin/external-auditors` |
| 16 | #6045 | The "auditor accounts" list retired; its page redirects to the new pane |
| 17 | #6046 | Clean-up: the `AuditorAccount` tables dropped (old audit rows read "Removed auditor list entry"), share-link expiry enforced in the database |

The programme is done when two walkthroughs are recorded on #6029:
- **An Auditor:** records a Fail, raises an observation, comments, requests evidence, accepts the client's response, prepares a finding that another auditor reviews, and reads a workpaper.
- **An External auditor:** invited, sees only the granted areas within the chosen cycle, downloads evidence only where allowed, and loses access at revocation or expiry.
