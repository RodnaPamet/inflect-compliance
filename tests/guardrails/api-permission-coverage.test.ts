/**
 * Guardrail: Epic C.1 — API permission coverage.
 *
 * Locks in two invariants for every "privileged" API route, so a future
 * PR that adds a sensitive endpoint cannot ship without API-layer
 * permission enforcement:
 *
 *   1. The route file uses `requirePermission(...)` from
 *      `@/lib/security/permission-middleware`.
 *   2. The route's URL pathname matches at least one rule in
 *      `ROUTE_PERMISSIONS` — the declarative source of truth that
 *      `tools/SDK generation/docs read`.
 *
 * "Privileged" is defined deterministically below — currently every
 * route under `src/app/api/t/[tenantSlug]/admin/`. This is intentionally
 * narrow for Epic C.1; widening to other privileged surfaces (billing,
 * security, sso) lands in C.2 once those routes adopt
 * `requirePermission` and gain map entries.
 *
 * The complementary guardrail `admin-route-coverage.test.ts` keeps the
 * legacy role-based guards (`requireAdminCtx` etc.) honest. The two
 * together mean: a privileged route either uses the new permission
 * key model OR the legacy role model — never neither.
 *
 * Failure messages are written to be copy-paste-actionable. A reviewer
 * who sees a CI failure here should know exactly which file to edit
 * and which line to add.
 *
 * ─── THIS IS LAYER 1. IT IS THE STRONG CLAIM. ──────────────────────
 *
 * `tests/guardrails/api-route-has-some-authorization.test.ts` is layer 2:
 * it walks the WHOLE api tree and asks only "is there any authorization
 * on this path at all?", accepting a usecase-layer `assertCan*` reached
 * through the call graph. That is a strictly weaker question, and it is
 * ADDITIVE — it does not and must not relax anything here.
 *
 * Nothing in this file may be softened to lean on layer 2. In particular
 * a usecase `assertCan*` does NOT satisfy the assertion below, and the
 * routes in `PRIVILEGED_ROOTS` do not migrate there: a `requirePermission`
 * denial writes a hash-chained AUTHZ_DENIED audit row and an
 * `assertCanAdmin` denial writes nothing, which is exactly the defect
 * Epic D.3 fixed for seven tenant routes. Accepting the weaker mechanism
 * on this population was measured, once, at a net strictness regression
 * across 25 routes.
 */

import * as fs from 'fs';
import * as path from 'path';

import {
    ROUTE_PERMISSIONS,
    isRouteCovered,
    type RoutePermissionRule,
} from '@/lib/security/route-permissions';
import { getPermissionsForRole } from '@/lib/permissions';
import { codeOf } from '../helpers/source-blocks';

// ─── Discovery ───────────────────────────────────────────────────────

/**
 * Roots that are scanned for privileged route files. Each entry comes
 * with a short description that surfaces in failure output so a
 * reviewer can see why the directory is in scope.
 */
const PRIVILEGED_ROOTS: ReadonlyArray<{
    /** Filesystem path relative to repo root. */
    relPath: string;
    /** Human-readable rationale, surfaced in failures. */
    why: string;
}> = [
    {
        relPath: 'src/app/api/t/[tenantSlug]/admin',
        why: 'Tenant admin surface — RBAC management, SCIM, integrations, key rotation.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/issues',
        why:
            'The surviving evidence-bundle routes. The rest of `/issues` was a ' +
            'parallel write API over the same Task rows with no requirePermission ' +
            'at all — deleted 2026-08-11. These three had no `/tasks` twin, so they ' +
            'kept the path and gained the gate; the root is in scope so a future ' +
            'route added here cannot arrive ungated the way the others did.',
    },
    // Epic D.3 — billing, SSO, security session-management bulk
    // endpoints, and the MFA-policy PUT all moved off legacy
    // `requireAdminCtx` to `requirePermission(...)`. Their
    // route directories now belong in scope so a future regression
    // here gets caught.
    {
        relPath: 'src/app/api/t/[tenantSlug]/billing',
        why: 'Stripe checkout/portal/events — admin-only commercial actions.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/sso',
        why: 'Tenant SSO configuration — admin-only.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/security',
        why: 'Tenant security surface — MFA policy mutations + admin-driven session revocation.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/incidents',
        why: 'NIS2 Article 23 incident response — privileged security-team mutations (incidents.manage) + member-visibility reads (incidents.view).',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/findings',
        why:
            'The findings register (#4535). In scope as a WHOLE root, so a route ' +
            'added under it cannot arrive gated only by the coarse tier, which ' +
            'writes no AUTHZ_DENIED row and cannot tell a custom role apart.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/comments',
        why:
            'Comments on controls, evidence, findings and checklist items (#6037). ' +
            'In scope as a WHOLE root: posting takes comments.create by name, so a ' +
            'refusal writes an AUTHZ_DENIED row, and no route may arrive ungated.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/access-reviews',
        why:
            'Access-review campaigns (Step 5a). Every route under this root is ' +
            'gated on an `access_reviews.*` key: create/close are the admin ' +
            'authority that executes REVOKE against live memberships, decide is ' +
            'the reviewer verdict that becomes SOC 2 evidence, and view covers ' +
            'the reads including the evidence PDF. In scope as a WHOLE root — ' +
            'the surface has eight route files today and a ninth arriving ' +
            'ungated is exactly the regression this catches.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/gap-assessments',
        why: 'NIS2 gap-assessment delegation — dispatch/list/finalize are assessment-admin actions (admin.manage). Per-respondent answering is self-service under the separate /gap-assignments root (ctx-scoped in the usecase).',
    },
    // Report export surface — the UI gates these on reports.export; the API
    // must match. Narrow leaf roots so only the export handlers are in scope.
    {
        relPath: 'src/app/api/t/[tenantSlug]/reports/pdf/generate',
        why: 'PDF report generation — an export action gated on reports.export.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/reports/soa/export.csv',
        why: 'SoA / coverage CSV export — an export action gated on reports.export.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/risks/reports',
        why: 'Risk-report generation (POST) is an export action gated on reports.export. The GET (list) plus the schedule/template config CRUD + already-generated-run download siblings are excluded below with reasons.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/assets/bulk',
        why: 'Asset bulk mutations (status/assign/delete = assets.edit, import = assets.create) — gated so denials audit at the C.1 layer, matching the usecase asserts.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/vulnerabilities',
        why: 'Asset vulnerabilities (#4465) — reads on assets.view; triage, manual CVE link, the two conversions and the remediation task on assets.edit plus the create key of what they create. In scope as a WHOLE root: all six routes shipped with no route gate, so their refusals wrote no AUTHZ_DENIED row.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/assets/[id]/purge',
        why: 'Irreversible asset hard-delete — admin.manage + assets.edit, the two the usecase asserts. Narrow leaf root so only the purge handler is in scope (its assets/[id] siblings are not).',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/assets/[id]/restore',
        why: 'Undo of an asset soft-delete — admin.manage + assets.edit, the two restoreAsset asserts. It declared assets.edit alone until #4276, so an EDITOR was refused by the usecase with no AUTHZ_DENIED row.',
    },
    // The PLATFORM admin surface — create a tenant, transfer its ownership,
    // read process diagnostics. Its two tenant-lifecycle routes had carried
    // EXCLUDED_ROUTES entries since Epic 1 PR 2, but no root covered the
    // directory, so those entries excluded nothing and the scan never walked
    // it. `/api/admin/diagnostics` sat there the whole time gated by a
    // hand-rolled `ctx.permissions.canAdmin` check — a 403 that writes no
    // AUTHZ_DENIED row, and one resolved against the CALLER'S OWN tenant.
    {
        relPath: 'src/app/api/admin',
        why: 'Platform-admin surface — tenant creation, ownership transfer, process diagnostics. Authenticated by PLATFORM_ADMIN_API_KEY rather than a tenant role, so every route in it is excluded individually; the root is in scope so the next one cannot arrive unexamined.',
    },
    // NOT tenant-scoped, and that is exactly why it is here. Every other
    // root above sits under `/api/t/[tenantSlug]/`; `/api/account` acts on
    // the SESSION's user, so `requirePermission` — which resolves a tenant
    // role — does not apply to the three routes in it today. That made the
    // directory structurally invisible to this guardrail: not exempt, just
    // never looked at. A route added here arrived with no gate and nothing
    // to notice, which is the same hole `/issues` above was closed for.
    //
    // In scope so the triage is FORCED: a new route under `/api/account`
    // either uses requirePermission or gets an EXCLUDED_ROUTES entry with a
    // written reason. The three that exist today are excluded below.
    {
        relPath: 'src/app/api/account',
        why: 'Self-service account surface (avatar, profile). Session-scoped rather than tenant-scoped, so the existing routes are excluded individually — the root is in scope so a future one cannot arrive unexamined.',
    },
    // Also not tenant-scoped, and it arrived here the hard way. `/api/security`
    // held exactly one route, and that route's GET served the process-wide CSP
    // violation buffer to the internet for as long as it existed (#2103): the
    // path is on the edge allowlist so the credential-less POST can land, the
    // allowlist is path-scoped rather than method-scoped, and no guardrail
    // walked the directory. Nothing was exempt — nothing was looked at.
    //
    // In scope so the triage is FORCED for the next route added here.
    {
        relPath: 'src/app/api/security',
        why: 'Deployment-wide security surface. Not under /api/t/[tenantSlug], so requirePermission (which resolves a tenant role) does not apply to what lives here today; the one route is excluded individually with its actual gate named, and the root is in scope so the next one cannot arrive unexamined.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/vendors/[vendorId]/subprocessors',
        why: 'The GDPR Art.28 sub-processor register + its recursive nth-party chain. Reads gate on vendors.view, mutations on vendors.edit — matching the usecase asserts. In scope so denials audit at the C.1 layer and a future refactor cannot drop the usecase assert without failing here. Narrow leaf root: the other vendors/[vendorId] siblings are NOT privileged and stay on usecase-layer authorization.',
    },
    // ── Destructive register verbs (#2117) ──────────────────────────
    // NARROW LEAF ROOTS, one per migrated handler, following the
    // `assets/[id]/purge` precedent above. Deliberately not the parent
    // directory: `evidence/bulk` also holds approve + assign, and
    // `policies/[id]` holds a dozen ordinary CRUD siblings. Those are
    // recoverable EDITOR-tier verbs that authorize at the usecase layer
    // and were NOT migrated, so widening the root would pull them in and
    // force an exclusion entry each — a list of carve-outs describing
    // routes nobody examined. The leaf is the population that was
    // actually triaged.
    {
        relPath: 'src/app/api/t/[tenantSlug]/evidence/bulk/delete',
        why: 'Bulk soft-delete of the evidence register — admin.manage, matching the assertCanAdmin in bulkDeleteEvidence.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/evidence/[id]/purge',
        why: 'Irreversible evidence hard-delete — admin.manage, matching the assertCanAdmin reached via purgeEntity.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/evidence/[id]/restore',
        why: 'Undo of an evidence soft-delete — admin.manage, matching the assertCanAdmin reached via restoreEntity.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/policies/bulk/delete',
        why: 'Bulk delete of the policy library — admin.manage + policies.edit, the two halves of assertCanAdminPolicies.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/policies/bulk/archive',
        why: 'Bulk archive of the policy library — same assertCanAdminPolicies conjunction as bulk/delete.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/policies/[id]/purge',
        why: 'Irreversible policy hard-delete — admin.manage + policies.edit, the two halves of assertCanAdminPolicies.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/policies/[id]/restore',
        why: 'Undo of a policy soft-delete — the same two keys as its purge sibling.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/vendors/bulk',
        why: 'Vendor bulk mutations. delete = admin.manage + vendors.edit, the two bulkDeleteVendor asserts; status + assign = vendors.edit, the flag assertCanManageVendors reads. The two recoverable verbs had no route gate until #4462, so their refusals wrote no AUTHZ_DENIED row.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/tests/plans/bulk/delete',
        why: 'Bulk delete of the control test programme — admin.manage + tests.create, the exact predicate assertCanBulkManageTestPlans reads.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/tests/plans/bulk/restore',
        why: 'Bulk restore of the control test programme — gated identically to the delete it undoes.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/tasks/bulk/delete',
        why: 'Bulk delete of the task register — admin.manage + tasks.edit. This one already had a gate; it declared tasks.edit alone while the usecase asserted canAdmin, so the denial it existed to log was the one it let through.',
    },
    // ── Destructive register verbs, second tranche (#2117) ──────────
    // The single-entity half: per-record destruction and credential
    // revocation, same defect and same leaf-root discipline as above.
    {
        relPath: 'src/app/api/t/[tenantSlug]/vendors/[vendorId]/documents/[docId]',
        why: 'Removing a vendor due-diligence artefact — vendors.edit, the exact flag assertCanManageVendorDocs reads. The root also covers the extract/ POST beneath it, which already declared vendors.edit; the documents/ COLLECTION route one level up (list + upload) is NOT in scope and stays on usecase-layer authorization.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/vendors/[vendorId]/links/[linkId]',
        why: 'Detaching a vendor from a control / risk / asset — vendors.edit, the exact flag assertCanManageVendors reads. Narrow leaf root: the links/ collection route (list + create) is not destructive and is not in scope.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/vendor-assessment-reviews/[assessmentId]/revoke',
        why: 'Killing a leaked external respondent link — vendors.edit, the exact flag assertCanRunAssessment reads. Narrow leaf root: the close/reminder/resend/review siblings are ordinary assessment workflow and were not triaged in this tranche.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/policies/[id]/archive',
        why: 'Archiving one policy — admin.manage + policies.edit, the two halves of assertCanAdminPolicies, matching the already-in-scope policies/bulk/archive. Narrow leaf root, like its purge/restore siblings above.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/loss-events/[id]',
        why: 'Soft-delete of a recorded loss actual — admin.manage + risks.edit, the two deleteLossEvent asserts (actuals are evidence). Narrow leaf root: the collection and aggregate routes are reads and are not in scope.',
    },
    // ── Destructive register verbs, third tranche (#2117) ──────────
    // The subset where an ALREADY-EXISTING key admits exactly the
    // population the usecase assert admits. The leaf roots follow the
    // discipline above; the automation one is not a leaf, and says so where
    // it sits. (The two auditor-account roots left with their routes in
    // #6045.)
    // Step 3d (#3677) — the roadmap's "Permission keys" names this directory:
    // a workpaper route under `audits/` sits under no other root, so without
    // it layer 1 would check nothing about the route.
    {
        relPath: 'src/app/api/t/[tenantSlug]/audits/workpaper-reviews',
        why: 'Internal audit\'s review of the auditor agent\'s sampled workpapers — audits.view on the queue, the read and the write-once answer, narrowed in the usecase to the assigned third-line reviewer who does not own the auditor agent, each refusal audited.',
    },
    // #6034 — the workpapers page's reads. A workpaper lists exceptions about
    // named people's access, and the route sits under no other root.
    // #6287 — external NIS2 assessments. A client's evidence documents, and
    // the routes sit under no other root.
    {
        relPath: 'src/app/api/t/[tenantSlug]/audits/nis2-gap/external',
        why: 'External (evidence-based) NIS2 gap assessments — audits.view to read, admin.manage to open one and to upload, remove or re-read its files; the usecase asserts the Admin tier again.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/audits/workpapers',
        why: 'The auditor agent\'s workpapers, list and one — audits.manage or audits.workpaper_view (OWNER, ADMIN and AUDITOR, owner decision 2026-11-29), the gate every workpaper read asserts. Read-only.',
    },
    // Step 4d (#3681) — assembling the reliance pack freezes it, so it sits
    // at the freeze population. A leaf root: the cycle route above it and its
    // readiness sibling stay on usecase-layer authorization.
    {
        relPath: 'src/app/api/t/[tenantSlug]/audits/cycles/[cycleId]/reliance-pack',
        why: 'Assembling and freezing the agent-audit reliance pack for one cycle — audits.manage (it reads workpapers, the roadmap\'s key for that) AND admin.manage, the population assertCanFreezePack (OWNER+ADMIN by ctx.role) admits, as the retired auditor-access routes did.',
    },
    // The one root in this tranche that is NOT a leaf. `automation/rules/[id]`
    // has dry-run/, executions/ and re-trigger/ beneath it and `walkRouteFiles`
    // recurses, so the root pulls all four in. Each of the three was READ
    // before being excluded below — the leaf-root discipline exists to stop
    // carve-outs describing routes nobody examined, not to stop exclusions as
    // such. Taking the root is the stronger option: a fourth route added here
    // now fails until somebody triages it.
    {
        relPath: 'src/app/api/t/[tenantSlug]/automation/rules/[id]',
        why: 'Archive / reconfigure an automation rule — admin.manage on PUT, PATCH and DELETE alike, the ctx.permissions.canAdmin predicate assertCanManageAutomation reads behind all three. Gating DELETE alone would have left the file a mixed module. GET is a canRead-tier read; the three sub-routes stay on usecase-layer authorization and are excluded individually.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/vendors/[vendorId]/bundles/[bundleId]',
        why: 'Removing an artefact from a due-diligence bundle, and the POST that adds one or freezes the bundle immutable — vendors.edit on both, the exact flag assertCanManageVendorDocs reads. GET is a vendors.view read and keeps usecase-layer authorization.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/tests/runs/[runId]/evidence/[linkId]',
        why: 'Hard-deleting a control test run\'s evidence link and its frozen hash — tests.execute, the exact flag assertCanLinkTestEvidence reads.',
    },
    // ── Business continuity + process maps, fifth tranche (#2197) ───
    // NOT a leaf root, and taken whole on purpose. The third tranche left
    // these gating on the coarse `assertCanWrite` because no PermissionSet
    // domain matched that population; #2197 added `continuity` / `processes`,
    // so every WRITE verb under this root is now gated on `continuity.edit`.
    // Taking the directory rather than five leaves means the sixth route added
    // here fails until somebody triages it — and the one file that is not
    // gated (the dependency-options READ) is excluded below by name, having
    // been read rather than pattern-matched away.
    {
        relPath: 'src/app/api/t/[tenantSlug]/business-continuity',
        why: 'The BIA register — create / update / delete, dependency attach + detach, and the control link. All six gate on continuity.edit, which mirrors the assertCanWrite behind them. The GETs stay on the usecase assert (there is deliberately no continuity.view) and the read-only dependency-options route is excluded individually.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/processes/[id]/snapshots/[version]/restore',
        why: 'Rolling a process map back to an earlier snapshot — processes.edit, mirroring the assertCanWrite in restoreProcessMapSnapshot. Narrow leaf root: the snapshots list + by-version siblings are reads, and processes/[id] itself stays unregistered because its GET carries no matching key.',
    },
    // ── Agent runs and agent proposals (#3710) ──────────────────────
    // Outside `/admin/`, so until these roots no layer-1 check walked them,
    // and the run reads, the run writes and the proposal routes went out with
    // only their usecase's coarse `assertCanRead` / `assertCanWrite` while the
    // pages behind them refused EDITOR and READER. `agent-runs` is taken WHOLE:
    // every route in it now gates on `admin.view` OR `admin.agent_registry_view`,
    // so the next one added there fails until somebody triages it.
    // `agent-proposals` is taken WHOLE too, now that its last two untriaged
    // directories (`compose/`, `sample-audits/`) take their pages' gates: the
    // queue and its writes on the queue's two keys, compose on `admin.view`,
    // the sample audits on `admin.agent_registry`.
    {
        relPath: 'src/app/api/t/[tenantSlug]/agent-runs',
        why: 'Agentic workflow runs — list, start, one run with its steps, the step feed, resume, abort, the live tail and the checkpoint read. Every one gates on the runs pages\' admin.view OR admin.agent_registry_view (mayReadAgentActivity); the writes add the role-tier write the usecases assert, which is what the page enables its buttons on.',
    },
    {
        relPath: 'src/app/api/t/[tenantSlug]/agent-proposals',
        why: 'The agent-proposal queue and the two surfaces filed beside it. The list, approve, reject and bulk reject take the proposals page\'s admin.view OR admin.agent_registry_view, the writes adding the assertCanWrite the usecases hold; compose takes the /agents/compose page\'s admin.view (then the write tier to send); the sample audits take /agents/review-quality\'s admin.agent_registry.',
    },
    // ── The employee manager field (#2492) ──────────────────────────
    // NARROW LEAF ROOT, and the narrowness is the whole reason it can be
    // here at all. `personnel` as a directory is NOT a root — its
    // collection route's GET is gated on `personnel.view` (every role held
    // it when this leaf was registered; OWNER/ADMIN only since 2026-10-29) —
    // so taking the parent would pull that read in and force an exclusion
    // entry for a route nobody set out to triage. The leaf is the
    // one handler this tranche examined: the single-column write that lets a
    // tenant with no HRIS feed give an employee a manager at all.
    {
        relPath: 'src/app/api/t/[tenantSlug]/personnel/[employeeId]/manager',
        why: 'Setting or clearing one employee\'s manager — personnel.manage, the same key createEmployee gates on, so a denial writes an AUTHZ_DENIED row rather than the silent usecase-layer forbidden(). In scope because this is the second writer of an Employee row and the org chart it edits decides who is told about a colleague\'s offboarding. Narrow leaf root: the /personnel collection route is not in scope and keeps its unregistered requirePermission.',
    },
    // #4469 — taken WHOLE: both routes under it are admin-only, and it sits
    // outside `/admin/`, which is how it arrived with no route gate at all.
    {
        relPath: 'src/app/api/t/[tenantSlug]/notification-settings',
        why: 'The workspace notification settings (sender, compliance BCC, email switch, in-app mutes) and the run-job trigger — admin.manage on every verb, matching the assertCanAdmin in each handler.',
    },
];

/**
 * Routes intentionally excluded from API permission coverage. Each
 * entry MUST carry a `reason` so the carve-out is reviewable.
 *
 * Format: relative path from `src/app` (the same prefix `Next.js`
 * uses), e.g. `api/t/[tenantSlug]/admin/foo/route.ts`.
 */
const EXCLUDED_ROUTES: ReadonlyArray<{ relPath: string; reason: string }> = [
    // Pulled in by the `automation/rules/[id]` root above, which exists for
    // that file's migrated DELETE. None of these three is destructive, and
    // none has an existing PermissionSet key that mirrors the coarse
    // automation assert behind it, so gating them would either invent a key
    // or out-strict the usecase. Named by what they actually authorise.
    {
        relPath: 'api/t/[tenantSlug]/automation/rules/[id]/executions/route.ts',
        reason: 'Read of one rule\'s execution history — assertCanReadAutomationHistory (canRead OR canAudit, so AUDITOR is admitted where no single key would). Not destructive.',
    },
    {
        relPath: 'api/t/[tenantSlug]/automation/rules/[id]/dry-run/route.ts',
        reason: 'Evaluates a rule against sample data and persists nothing — assertCanExecuteAutomation (the canWrite tier). Not destructive.',
    },
    {
        relPath: 'api/t/[tenantSlug]/automation/rules/[id]/re-trigger/route.ts',
        reason: 'Replays an existing rule using its existing config — assertCanExecuteAutomation (the canWrite tier), deliberately a lower tier than reconfiguring. Not destructive.',
    },
    // Pulled in by the whole-directory `business-continuity` root above, which
    // exists for the five write verbs beneath it. This one is a GET.
    {
        relPath: 'api/t/[tenantSlug]/business-continuity/dependency-options/route.ts',
        reason: 'GET only — `{id, label}` picker options for one dependency type, on assertCanRead. Every role holds canRead and PermissionSet has no continuity.view, so a gate here would either be a check that never fires or a new read restriction this diff did not argue for.',
    },
    // Epic D.3 — self-service security routes that are intentionally
    // NOT admin-gated. Any authenticated tenant member may operate on
    // their own MFA enrolment / challenge / current session. The
    // handlers resolve ctx via `getTenantCtx` and the underlying
    // usecases scope each action to `ctx.userId`. Admin-driven
    // counterparts (`/admin/sessions`, `/security/sessions/revoke-{all,user}`)
    // ARE in scope and gated by `requirePermission`.
    {
        relPath: 'api/t/[tenantSlug]/security/sessions/revoke-current/route.ts',
        reason: 'Self-service: revoke MY sessions (scoped to ctx.userId).',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/enroll/route.ts',
        reason: 'Self-service: enrol MY MFA factor (scoped to ctx.userId).',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/enroll/start/route.ts',
        reason: 'Self-service: start MY MFA enrolment.',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/enroll/verify/route.ts',
        reason: 'Self-service: verify MY MFA enrolment.',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/challenge/verify/route.ts',
        reason: 'Self-service: complete MY MFA challenge during sign-in.',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/enroll/passkey/start/route.ts',
        reason: 'Self-service: start adding a passkey of MY OWN.',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/enroll/passkey/verify/route.ts',
        reason: 'Self-service: add a passkey of MY OWN.',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/enroll/passkey/phone/start/route.ts',
        reason: 'Self-service: show a QR code to add a passkey of MY OWN on my phone.',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/enroll/passkey/phone/verify/route.ts',
        reason: 'Self-service: add the passkey MY phone made, for the number it shows.',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/challenge/passkey/phone/start/route.ts',
        reason: 'Self-service: show a QR code to answer MY challenge on my phone.',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/challenge/passkey/phone/verify/route.ts',
        reason: 'Self-service: complete MY MFA challenge for the number my phone shows.',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/enroll/passkeys/[passkeyId]/route.ts',
        reason: 'Self-service: remove one of MY OWN passkeys (scoped to ctx.userId).',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/challenge/passkey/start/route.ts',
        reason: 'Self-service: ask for MY passkey during sign-in.',
    },
    {
        relPath: 'api/t/[tenantSlug]/security/mfa/challenge/passkey/verify/route.ts',
        reason: 'Self-service: complete MY MFA challenge with a passkey during sign-in.',
    },
    // Epic 1, PR 2 — Platform-admin routes authenticated by PLATFORM_ADMIN_API_KEY
    // (X-Platform-Admin-Key header, constant-time verified). These routes operate
    // outside the tenant-session model — there is no tenantId or userId in scope
    // when the platform key is verified, so requirePermission(...) does not apply.
    // The key is injected by the orchestrator / secret-manager and is never exposed
    // to tenant-level callers.
    {
        relPath: 'api/admin/tenants/route.ts',
        reason: 'Platform-admin-key-gated: POST /api/admin/tenants — tenant-scope does not apply.',
    },
    {
        relPath: 'api/admin/tenants/[slug]/transfer-ownership/route.ts',
        reason: 'Platform-admin-key-gated: transfer-ownership — tenant-scope does not apply.',
    },
    {
        relPath: 'api/admin/tenants/[slug]/plan/route.ts',
        reason: 'Platform-admin-key-gated: a tenant\'s billing plan is set by the platform operator, never by the tenant (owner decision 2026-11-12).',
    },
    {
        relPath: 'api/admin/organizations/[slug]/edition/route.ts',
        reason: 'Platform-admin-key-gated: an organization\'s product edition is set by the platform operator, never by the organization (owner decision 2026-12-10).',
    },
    {
        relPath: 'api/admin/organizations/[slug]/modules/route.ts',
        reason: 'Platform-admin-key-gated: a CRM or ERP module is granted to an organization by the platform operator, never by the organization, which may only switch it off per workspace (owner decision U26, 2026-12-13).',
    },
    {
        relPath: 'api/admin/organizations/[slug]/module-policy/route.ts',
        reason: 'Platform-admin-key-gated: the platform operator puts an organization with no workspace in explicit module mode (Inflect Business P02.1b, decision D2), one-way; the organization has no path to its own mode.',
    },
    {
        relPath: 'api/admin/organizations/[slug]/module-subscriptions/route.ts',
        reason: 'Platform-admin-key-gated: an organization\'s commercial right to a module offer is recorded from billing events the platform operator sends (Inflect Business P12.1a); the organization has no path to its own subscription, and paid checkout is off (U07).',
    },
    {
        relPath: 'api/admin/diagnostics/route.ts',
        reason: 'Platform-admin-key-gated: process/runtime diagnostics — server-wide, with no tenant dimension, so tenant-scope does not apply.',
    },
    {
        relPath: 'api/admin/agent-kill-switch/route.ts',
        reason:
            'Platform-admin-key-gated: the PLATFORM-wide agent kill switch. ' +
            'requirePermission resolves a TENANT role, so there is no key it ' +
            'could check for "stop every agent in the deployment" — and no ' +
            'tenant should hold one. The two TENANT-scoped scopes of the same ' +
            'control (one agent / this tenant) DO use requirePermission, at ' +
            'api/t/[tenantSlug]/admin/agents/kill-switch, under their own key ' +
            'admin.agent_kill_switch.',
    },
    {
        relPath: 'api/security/csp-report/route.ts',
        reason:
            'Platform-admin-key-gated GET (verifyPlatformApiKey) over the ' +
            'process-wide CSP violation ring buffer — server-wide, no tenant ' +
            'dimension, so tenant-scope does not apply; a tenant role would ' +
            'be a cross-tenant read. The POST on the same file is the ' +
            'credential-less browser report sink and stays open by design. ' +
            'The GET gate is asserted behaviourally in ' +
            'tests/unit/security/csp-report-authz.test.ts.',
    },
    // Risk-report siblings pulled in by the `risks/reports` privileged root.
    // Only the POST /risks/reports generate handler is an export action (gated
    // on reports.export in the same file). These siblings are NOT exports:
    {
        relPath: 'api/t/[tenantSlug]/risks/reports/templates/route.ts',
        reason: 'Report TEMPLATE metadata CRUD (list/create a template definition) — not an export; authorised at the usecase layer for tenant members.',
    },
    {
        relPath: 'api/t/[tenantSlug]/risks/reports/schedules/route.ts',
        reason: 'Recurring-delivery SCHEDULE config CRUD (list/create) — not an export itself; the scheduled delivery job runs server-side. Generation is gated at POST /risks/reports.',
    },
    {
        relPath: 'api/t/[tenantSlug]/risks/reports/schedules/[scheduleId]/route.ts',
        reason: 'Recurring-delivery SCHEDULE config CRUD (patch/delete) — not an export itself; the scheduled delivery job runs server-side.',
    },
    {
        relPath: 'api/t/[tenantSlug]/risks/reports/[reportId]/download/route.ts',
        reason: 'Retrieval of an already-generated report run scoped to the tenant — a view-level action mirroring the /risks/reports page download affordance. The privileged export-GENERATION action is gated at POST /risks/reports.',
    },
    // `/api/account` — session-scoped, so there is no tenant role for
    // `requirePermission` to resolve. Each authenticates via
    // `getServerSession` and is described below by what it ACTUALLY
    // authorises, not by the directory it sits in.
    {
        relPath: 'api/account/profile/route.ts',
        reason: 'Self-service: PATCH MY profile. The handler writes to session.user.id and takes no user identifier from the request.',
    },
    {
        relPath: 'api/account/avatar/route.ts',
        reason: 'Self-service: upload/delete MY avatar. Both handlers key storage off session.user.id and take no user identifier from the request.',
    },
    {
        relPath: 'api/account/avatar/[userId]/route.ts',
        reason:
            'Reads ANOTHER user, so it is neither self-service nor unguarded — ' +
            'it is gated by `canViewAvatar`, which requires an ACTIVE membership ' +
            'shared with the subject and answers a caller outside that audience ' +
            'with the same 404 an absent avatar returns (#2104). Not ' +
            '`requirePermission`: the route resolves no tenant from its path, so ' +
            'there is no tenant role for a permission key to be checked against — ' +
            'the audience is "any tenant we both belong to", which is a membership ' +
            'question rather than a role one. Behaviour is asserted in ' +
            'tests/unit/account-avatar-serve-authz.test.ts.',
    },
];

const REPO_ROOT = path.resolve(__dirname, '../..');

function walkRouteFiles(dir: string): string[] {
    const out: string[] = [];
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...walkRouteFiles(full));
        } else if (entry.name === 'route.ts' || entry.name === 'route.tsx') {
            out.push(full);
        }
    }
    return out;
}

function discoverPrivilegedRoutes(): string[] {
    const seen = new Set<string>();
    for (const root of PRIVILEGED_ROOTS) {
        const abs = path.resolve(REPO_ROOT, root.relPath);
        for (const f of walkRouteFiles(abs)) seen.add(f);
    }
    return Array.from(seen).sort();
}

/**
 * Convert a route file's filesystem path back to its URL pathname.
 *
 *   src/app/api/t/[tenantSlug]/admin/scim/route.ts
 *      → /api/t/acme/admin/scim
 *
 * `[tenantSlug]` becomes a literal segment so the regexes in
 * `ROUTE_PERMISSIONS` (which use `\/[^/]+`) match cleanly. Other
 * dynamic `[id]` segments are similarly stubbed.
 */
function fileToPathname(routeFile: string): string {
    const rel = path.relative(path.join(REPO_ROOT, 'src/app'), routeFile);
    const noFile = rel.replace(/\/route\.tsx?$/, '');
    const segments = noFile.split('/').map((seg) => {
        if (seg === '[tenantSlug]') return 'acme';
        if (seg.startsWith('[') && seg.endsWith(']')) return 'stub-id';
        return seg;
    });
    return '/' + segments.join('/');
}

/**
 * The route's CODE, comments masked. A docblock saying a handler is wrapped in
 * the permission middleware is not the wrapper: read raw, a route whose wrapper
 * had been deleted stayed green on the strength of its own comment (found
 * mutation-checking the legacy campaign route, 2026-10-26). String literals are
 * kept, so nothing else this file reads changes.
 */
function readSource(file: string): string {
    return codeOf(fs.readFileSync(file, 'utf8'));
}

/** A call (or a generic instantiation) of the wrapper, in code. */
const WRAPPER_CALL = /requirePermission\s*[<(]/;

function relPathFromRepo(file: string): string {
    return path.relative(REPO_ROOT, file);
}

function lookupExclusion(
    fileFromAppRoot: string,
): { reason: string } | undefined {
    return EXCLUDED_ROUTES.find((e) => e.relPath === fileFromAppRoot);
}

const PRIVILEGED_ROUTES = discoverPrivilegedRoutes();

/**
 * EVERY route file under `src/app/api`, for the orphan check only.
 *
 * A superset of `PRIVILEGED_ROUTES` by construction — see the orphan test for
 * why that test needs it and why no other test may use it.
 */
const ALL_API_ROUTES = walkRouteFiles(
    path.resolve(REPO_ROOT, 'src/app/api'),
).sort();

// ─── Tests ───────────────────────────────────────────────────────────

describe('Epic C.1 — API permission coverage guardrail', () => {
    it('discovers at least one privileged route (sanity check)', () => {
        // Catches a refactor that moves the admin directory and
        // silently empties the entire suite.
        expect(PRIVILEGED_ROUTES.length).toBeGreaterThan(0);
    });

    it('a wrapper spelled only in a comment does not count', () => {
        const commentOnly =
            "/** Gated by requirePermission('admin.manage', …). */\n" +
            'export const GET = withApiErrorHandling(handler);\n';
        // The raw text would satisfy the check; the code the guard reads must not.
        expect(WRAPPER_CALL.test(commentOnly)).toBe(true);
        expect(WRAPPER_CALL.test(codeOf(commentOnly))).toBe(false);
        expect(WRAPPER_CALL.test(codeOf("export const GET = requirePermission('admin.manage', h);"))).toBe(true);
    });

    test.each(
        PRIVILEGED_ROUTES.map((r) => [relPathFromRepo(r), r] as const),
    )('%s wraps its handlers with requirePermission(...)', (relFromRepo, full) => {
        const fromAppRoot = path.relative(
            path.join(REPO_ROOT, 'src/app'),
            full,
        );
        const exclusion = lookupExclusion(fromAppRoot);
        if (exclusion) {

            console.log(`[exempt] ${relFromRepo} — ${exclusion.reason}`);
            return;
        }

        const src = readSource(full);
        const ok = WRAPPER_CALL.test(src);

        if (!ok) {
            // High-signal failure message a reviewer can act on without
            // re-reading the test.
            throw new Error(
                [
                    `Privileged route is missing API-layer permission enforcement.`,
                    `  File:  ${relFromRepo}`,
                    `  Fix:   Wrap each exported handler with`,
                    `         requirePermission('admin.<key>', async (req, { params }, ctx) => { ... })`,
                    `         imported from '@/lib/security/permission-middleware'.`,
                    `         Then add the route URL to ROUTE_PERMISSIONS in`,
                    `         src/lib/security/route-permissions.ts.`,
                    `  Or:    If the route is intentionally exempt, append it to`,
                    `         EXCLUDED_ROUTES in this guardrail with a written reason.`,
                ].join('\n'),
            );
        }
    });

    test.each(
        PRIVILEGED_ROUTES.map((r) => [relPathFromRepo(r), r] as const),
    )('%s is registered in ROUTE_PERMISSIONS', (relFromRepo, full) => {
        const fromAppRoot = path.relative(
            path.join(REPO_ROOT, 'src/app'),
            full,
        );
        if (lookupExclusion(fromAppRoot)) return;

        const pathname = fileToPathname(full);

        if (!isRouteCovered(pathname)) {
            throw new Error(
                [
                    `Privileged route is not in the ROUTE_PERMISSIONS map.`,
                    `  File:     ${relFromRepo}`,
                    `  URL:      ${pathname}`,
                    `  Fix:      Add a rule in src/lib/security/route-permissions.ts:`,
                    ``,
                    `              {`,
                    `                  path: new RegExp(\`^\\\\/api\\\\/t\\\\/[^/]+\\\\/admin\\\\/<segment>(\\\\/.*)?$\`),`,
                    `                  permission: 'admin.<key>',`,
                    `                  note: 'Why this route is admin-only.',`,
                    `              }`,
                    ``,
                    `            …and ensure the rule's regex matches the URL above.`,
                ].join('\n'),
            );
        }
    });

    // ── Map sanity ──────────────────────────────────────────────────

    it('every rule in ROUTE_PERMISSIONS carries a non-trivial `note`', () => {
        const offenders = ROUTE_PERMISSIONS.filter(
            (r: RoutePermissionRule) => !r.note || r.note.trim().length < 20,
        ).map((r) => r.path.source);

        if (offenders.length > 0) {
            throw new Error(
                [
                    `ROUTE_PERMISSIONS contains rules with missing or trivial \`note\`:`,
                    ...offenders.map((p) => `  - ${p}`),
                    ``,
                    `Each rule must have a one-sentence rationale (>=20 chars) so a`,
                    `reviewer can validate the policy in code review without`,
                    `chasing the handler.`,
                ].join('\n'),
            );
        }
    });

    it('every rule references a real PermissionSet key', () => {
        // PermissionKey is a TS-only contract; this runtime check
        // prevents `as PermissionKey` casts from ever sneaking in.
        const adminPerms = getPermissionsForRole('ADMIN');
        const offenders: string[] = [];

        for (const rule of ROUTE_PERMISSIONS) {
            const keys = Array.isArray(rule.permission)
                ? rule.permission
                : [rule.permission];
            for (const k of keys) {
                const [domain, action] = k.split('.');
                const bag = (adminPerms as Record<string, Record<string, boolean>>)[
                    domain
                ];
                if (!bag || typeof bag[action] !== 'boolean') {
                    offenders.push(`${rule.path.source}: ${k}`);
                }
            }
        }

        if (offenders.length > 0) {
            throw new Error(
                [
                    `ROUTE_PERMISSIONS references unknown PermissionKey(s):`,
                    ...offenders.map((o) => `  - ${o}`),
                    ``,
                    `Check the spelling against PermissionSet in src/lib/permissions.ts`,
                    `and against the keys returned by getPermissionsForRole('ADMIN').`,
                ].join('\n'),
            );
        }
    });

    it('every EXCLUDED_ROUTES entry points at a route that still exists', () => {
        // This list had no such check, which is the same shape of hole as the
        // one that kept `/api/account` out of scope: an exemption nothing
        // validates. A carve-out whose file was renamed or deleted stays on
        // the list forever, and the next route to land on that path inherits
        // an exemption written for different code — silently ungated, with a
        // reason attached that no longer describes it.
        //
        // Deleting a route means deleting its entry, in the same diff.
        const dangling = EXCLUDED_ROUTES.filter(
            (e) => !fs.existsSync(path.join(REPO_ROOT, 'src/app', e.relPath)),
        );

        if (dangling.length > 0) {
            throw new Error(
                [
                    `EXCLUDED_ROUTES lists routes that no longer exist:`,
                    ...dangling.map((e) => `  - ${e.relPath}\n      reason: ${e.reason}`),
                    ``,
                    `If the route was deleted, delete its exclusion too.`,
                    `If it moved, update the path — the exemption does not follow it.`,
                ].join('\n'),
            );
        }
    });

    it('every EXCLUDED_ROUTES entry is actually reachable by the scan', () => {
        // The mirror, and the half that matters more. An exclusion for a file
        // under no PRIVILEGED_ROOT is dead text: the scan never reaches the
        // route, so the entry excludes nothing and its reason is never read.
        // It looks like a considered carve-out and is inert — which is how a
        // reviewer concludes a directory was triaged when it was not.
        const unreachable = EXCLUDED_ROUTES.filter(
            (e) =>
                !PRIVILEGED_ROUTES.some(
                    (f) => path.relative(path.join(REPO_ROOT, 'src/app'), f) === e.relPath,
                ),
        );

        if (unreachable.length > 0) {
            throw new Error(
                [
                    `EXCLUDED_ROUTES entries that no PRIVILEGED_ROOT covers:`,
                    ...unreachable.map((e) => `  - ${e.relPath}`),
                    ``,
                    `These exclude nothing. Either add the covering root to`,
                    `PRIVILEGED_ROOTS, or drop the entry.`,
                ].join('\n'),
            );
        }
    });

    it('every rule path-regex matches at least one real route on disk', () => {
        // Catches dead rules left over after a route is moved or
        // deleted. A rule that matches nothing silently weakens the
        // map's coverage signal.
        //
        // THE POPULATION IS THE WHOLE API TREE, not `PRIVILEGED_ROUTES`.
        //
        // The question this test asks is "does a route by that name EXIST?",
        // and existence does not depend on privilege. Asking it against the
        // privileged subset reported a rule as dead for the opposite reason —
        // #3472 added `requirePermission` to the agent-run SSE tail, which is a
        // gate STRONGER than its `getTenantCtx` siblings, and recorded it here;
        // the rule matched a live route that simply is not under
        // `PRIVILEGED_ROOTS`. A guard that fails a rule for being written about
        // the wrong directory pushes the next author toward deleting the record
        // rather than keeping it, which is the opposite of what this map is for.
        //
        // Narrowing is still caught: `PRIVILEGED_ROUTES` is what every OTHER
        // test in this file ranges over, and a privileged route missing its
        // `requirePermission` wrapper or its rule fails there, not here.
        const orphans: string[] = [];

        for (const rule of ROUTE_PERMISSIONS) {
            const matchesSomething = ALL_API_ROUTES.some((file) =>
                rule.path.test(fileToPathname(file)),
            );
            if (!matchesSomething) {
                orphans.push(rule.path.source);
            }
        }

        if (orphans.length > 0) {
            throw new Error(
                [
                    `ROUTE_PERMISSIONS contains rules that match no route on disk:`,
                    ...orphans.map((p) => `  - ${p}`),
                    ``,
                    `If the route was moved or deleted, remove or update the rule.`,
                    `If the rule covers a future route, add it together with the`,
                    `route file in the same PR.`,
                ].join('\n'),
            );
        }
    });
});
