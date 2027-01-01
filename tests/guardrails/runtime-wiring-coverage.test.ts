/**
 * Runtime-wiring FORWARD-LOCK (extends H1).
 *
 * Code that exists but is never reached in production is the silent-failure
 * class H1 fixed: the integration provider registry started empty because no
 * runtime entrypoint imported the side-effecting bootstrap, so the automation
 * engine no-op'd and the integrations UI rendered nothing — even though every
 * provider existed. This ratchet locks two wiring invariants:
 *
 *   (1) BOOTSTRAP REACHABILITY — every provider registered in
 *       integrations/bootstrap.ts is reachable from a runtime entrypoint: the
 *       web tier (instrumentation.ts) AND the worker (scripts/worker.ts) both
 *       import the bootstrap module, and the import actually populates the
 *       registry.
 *
 *   (2) JOB SCHEDULING — every job registered in executor-registry.ts is
 *       either scheduled in schedules.ts OR explicitly listed as on-demand
 *       (dispatched by another job, an API route, or an admin action) with a
 *       reason. A NEW executor job that is neither scheduled nor marked
 *       on-demand fails CI — catching a cron that was written but never wired.
 *
 * See docs/new-subsystem-checklist.md.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import '@/app-layer/integrations/bootstrap';
import { registry } from '@/app-layer/integrations/registry';
import { codeOf } from '../helpers/source-blocks';
import { repoRelativeFiles } from '../helpers/repo-files';

const ROOT = path.resolve(__dirname, '../..');
// Comment-masked at the seam. Every harvest below (registered executors,
// scheduled names, provider registrations) must come from live code — a
// commented-out registration or a job name in prose vouches for nothing.
const read = (rel: string) => codeOf(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

/**
 * Executor jobs that run on-demand rather than on a cron — dispatched by a
 * scheduled fan-out job, an API route, or an admin action. Each carries a
 * reason. A new executor job must be scheduled OR added here deliberately.
 */
const ON_DEMAND_JOBS: Readonly<Record<string, string>> = {
    // Step 2a. Deliberately NOT scheduled: a pull reads a customer's whole
    // access table, and recertification works from a snapshot somebody CHOSE to
    // take. A nightly sweep would re-read those tables on a cadence nobody
    // consented to, and would produce snapshots no campaign is waiting for.
    // Step 6c. Deliberately NOT scheduled, for the pull's reason one step on: a
    // run decides which legacy accounts are claimed to belong to which people,
    // and the design defers even a scheduled PULL. A nightly reconcile would
    // re-decide that against a roster nobody re-checked, and a stale roster
    // mass-produces false orphans and false leavers.
    'legacy-reconcile': 'Dispatched by POST /api/t/:slug/admin/legacy-access/reconcile, which '
        + 'enqueues one run for one snapshot. Never reconciled inside a request: a run walks '
        + 'the whole snapshot against the whole roster and writes one resolution per account, '
        + 'so an HTTP timeout must not be what decides how much of a population was '
        + 'reconciled.',
    'legacy-access-pull': 'Dispatched by POST /api/t/:slug/admin/legacy-access/pull, which '
        + 'enqueues one pull for one connection. Never pulled inside a request: the job '
        + 'dials a customer-hosted MCP server, pages until it has the whole table, and '
        + 'writes thousands of rows, so an HTTP timeout must not be what decides whether '
        + 'a snapshot is complete.',
    // #5317. Deliberately NOT scheduled: the unit is one person pressing
    // Prepare on one campaign. Enqueued only for a campaign too large to
    // prepare inside the request (`SYNC_PACK_RUN_LIMIT`).
    'agent-recert-packs-prepare': 'Dispatched by requestAgentReviewPacks in '
        + 'app-layer/usecases/access-review-agent.ts, behind POST /api/t/:slug/access-reviews/:id/agent-packs, '
        + 'one job per campaign with a fixed id.',
    'managed-agents-provision-in-force': 'Enqueued by setManagedAgentsSwitch when an owner turns the Managed '
        + 'Agents switch on, and by setAgentDriverSetting when the engine moves to Managed Agents (#5964): '
        + 'provisions every agent profile version in force through the approval\'s own usecase.',
    'agent-run-execute': 'Enqueued by startWorkflowRun AND by resumeWorkflowRun when the resolved driver is flue. '
        + 'A reasoning loop decides for itself how many tools to call and how long to keep '
        + 'going, so it belongs in the worker rather than a web request; the static engine, '
        + 'which walks a bounded hand-written step array, still runs inline.',
    // The per-tenant half of the calendar push. Deliberately NOT scheduled —
    // it is a per-tenant fan-out unit, dispatched with a deterministic
    // per-day job id so a re-run inside the same bucket is a no-op.
    //
    // The original reason was different and no longer holds: JOB_DEFAULTS was
    // inert for cron-fired jobs, so arriving via enqueue() was the only way
    // this job's attempts:1 applied. registerSchedules now passes opts and
    // both paths honour the entry.
    'calendar-push-tenant': 'dispatched by calendar-push-dispatch',
    // #3471. Deliberately NOT scheduled: the unit is a rule firing, not a
    // clock. Dispatched by the `INVOKE_AGENT` arm of the automation action
    // executor, which enqueues one job per rule execution and carries the
    // recursion depth forward so an agent run that re-fires its own rule
    // cannot loop.
    'agent-invoke-dispatch': 'dispatched by the INVOKE_AGENT arm of '
        + 'app-layer/automation/action-executor.ts, one job per rule execution.',
    // The per-(tenant, provider) half of the leaver pass. Not scheduled on its
    // own: the unit is a directory, not a clock, and the dispatcher is what
    // knows which tenants have one. The job id is deterministic per
    // (tenant, provider, UTC day), so a re-dispatch inside the same bucket is a
    // no-op — which matters more here than for a sync, because a second pass
    // would mint a second set of journal rows.
    'identity-leaver-pass': 'dispatched by identity-leaver-dispatch',
    // The per-(tenant, provider) half of the joiner pass (#2687). Not scheduled
    // on its own for the same reason as its leaver twin: the unit is a
    // directory, not a clock, and the dispatcher is what knows which tenants
    // have one. The job id is deterministic per (tenant, provider, UTC day), so
    // a re-dispatch inside the same bucket is a no-op — which matters here
    // because a second pass would mint a second artefact for one morning's
    // decisions, and the seven-day window is read by counting those.
    'identity-joiner-pass': 'dispatched by identity-joiner-dispatch',
    // These three said 'dispatched by automation-runner' and nothing checked
    // it. It was false: automation-runner resolves a control's automationKey
    // and calls the PROVIDER's runCheck — it never enqueues these job names.
    // Nothing did. They sat here, exempted by a plausible sentence, while the
    // rolling-evidence collectors behind them were unreachable. The
    // `dispatched by` assertion below now verifies the claim.
    'aws-posture-collect': 'per-connection collect dispatched by cloud-posture-collect-dispatch',
    'azure-posture-collect': 'per-connection collect dispatched by cloud-posture-collect-dispatch',
    'gcp-posture-collect': 'per-connection collect dispatched by cloud-posture-collect-dispatch',
    'control-test-runner': 'per-plan run dispatched by control-test-scheduler',
    'identity-sync': 'per-connection sync dispatched by identity-sync-dispatch',
    'hris-sync': 'per-connection sync dispatched by hris-sync-dispatch',
    'sharepoint-delta-sync': 'per-connection sync dispatched by sharepoint-delta-sync-dispatch',
    'sharepoint-policy-pull': 'on-demand policy pull from an admin action',
    'sync-pull': 'per-connection pull dispatched by a sync-dispatch job',
    'compliance-posture-summary': 'per-tenant summary dispatched by compliance-posture-summary-dispatch',
    'automation-event-dispatch': 'automation engine internal event fan-out',
    // Inflect Business P04.1. The job name is stored on each CRM outbox row
    // (`ModuleOutboxEvent.jobName`), so no file enqueues it by name: the
    // every-minute module-outbox-dispatch publishes it, one job per event.
    // Islestone module A2d. A module job needs a workspace in its payload, so the
    // nightly module-maintenance-dispatch enqueues each once per workspace holding PM.
    'pm-work-item-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-work-item-sortkey-rebalance': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-cycle-rollover': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-work-item-recurrence': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-intake-snooze-wake': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-intake-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-work-item-due': 'enqueued nightly by module-maintenance-dispatch, delayed until 08:00 in NOTIFICATIONS_TZ, once per live workspace holding PM',
    'pm-intake-email-fetch': 'enqueued by the PM inbound email webhook (receiveInboundEmailEvent), one job per accepted delivery',
    'pm-notification-digest': 'enqueued nightly by module-maintenance-dispatch, delayed until 08:10 in NOTIFICATIONS_TZ, once per live workspace holding PM',
    'pm-notification-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-page-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-page-sortkey-rebalance': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-page-version-compaction': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-search-index-rebuild': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM, and when a module Admin asks for a rebuild (requestSearchIndexRebuild)',
    'pm-timesheet-reminder': 'enqueued nightly by module-maintenance-dispatch, delayed until 09:20 in NOTIFICATIONS_TZ, once per live workspace holding PM',
    'pm-calendar-sync-dispatch': 'enqueued every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM, while PM_CALENDAR_SYNC is 1',
    'pm-calendar-sync-connection': "enqueued per connected calendar by pm-calendar-sync-dispatch, by a connection made and after a change its member's calendar shows",
    'pm-calendar-teardown': 'enqueued per calendar being disconnected by pm-calendar-sync-dispatch, and at once when a member disconnects or the workspace turns sync off',
    'pm-file-check': "enqueued when an upload's last byte arrives, by its own next attempt and by pm-file-sweep",
    'pm-file-thumbnail': 'enqueued by pm-file-check once an image it found clean is stored',
    'pm-file-recheck': 'enqueued when a person asks for a held file to be scanned again (requestFileRecheck)',
    'pm-checklist-record-pdf': 'enqueued when a checklist record is completed, by pm-file-check when the PDF could not be checked and by pm-file-sweep',
    'pm-checklist-record-send': "enqueued by pm-file-check once the check of a completed checklist record's PDF has ended, at its completion where no PDF is filed, and every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM",
    'pm-status-report-draft': 'enqueued every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM, while PM_STATUS_REPORT_SENDING is 1',
    'pm-status-report-send': 'enqueued when a person files a status report whose definition names a recipient list (fileStatusReport), and every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM, while PM_STATUS_REPORT_SENDING is 1',
    'pm-workspace-export': 'enqueued when an Owner of the PM module asks for an export of everything (requestWorkspaceExport), by its own run when more is left, and every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM, while PM_WORKSPACE_EXPORT is 1',
    'pm-electrical-pack-pdf': 'enqueued when a person asks for the documentation pack of an electrical design as a PDF (requestElectricalPackPdf)',
    'pm-file-sweep': 'enqueued every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM, while PM_FILES is 1',
    'pm-attachment-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-automation-event-dispatch': 'enqueued after the commit of a change a PM automation rule listens to (recordAutomationEvent), and by pm-automation-sweep',
    'pm-automation-rule-chain-dispatch': "enqueued when an execution ends and its rule names a Next or an Otherwise rule (enqueueChainedRule)",
    'pm-automation-execution-run': 'enqueued when a person runs an automation rule again or on a work item (runAutomationRuleByHand)',
    'pm-automation-sweep': 'enqueued every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM',
    'pm-automation-date-sweep': 'enqueued nightly by module-maintenance-dispatch for 00:20 in NOTIFICATIONS_TZ, once per live workspace holding PM',
    'pm-automation-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-api-idempotency-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-webhook-delivery': 'enqueued when a delivery is made, for its next attempt, and by pm-webhook-upkeep',
    'pm-webhook-upkeep': 'enqueued every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM',
    'pm-webhook-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-import-dry-run': 'enqueued when a person starts a dry run (requestDryRun), and by pm-import-watchdog',
    'pm-import-write': 'enqueued when a person starts or resumes an import, by each chunk for the next, and by pm-import-watchdog',
    'pm-import-undo': 'enqueued when a person undoes an import (undoImport) or resumes an undo, and by pm-import-watchdog',
    'pm-import-watchdog': 'enqueued every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM, while PM_IMPORTS is 1',
    'pm-import-staged-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-import-source-expiry': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-comment-email-fetch': 'enqueued by the PM inbound email webhook (receiveCommentEmailEvent), one job per accepted reply and attempt, and by pm-comment-email-sweep',
    'pm-comment-email-sweep': 'enqueued every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM, while PM_EMAIL_COMMENTS is 1',
    'pm-delegate-session-sweep': 'enqueued every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM',
    'pm-access-cleanup': 'enqueued by each act that takes a project from people (askAccessCleanup), and every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM',
    'pm-comment-email-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-knowledge-index': 'enqueued every quarter of an hour by module-quarter-hour-dispatch, once per live workspace holding PM, while PM_KNOWLEDGE is 1, and by the run before it for the next workspace in line',
    'pm-knowledge-upkeep': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'pm-chat-event': 'enqueued by the PM Slack receiver (receiveSlackEvent), one job per event that stops a connection',
    'pm-chat-teardown': 'enqueued when a person disconnects a workspace from Slack (disconnectChatConnection)',
    'pm-chat-preview': 'enqueued by the PM Slack receiver (receiveSlackEvent), one job per message that links to a work item of the workspace',
    'pm-chat-channel-post': 'enqueued by a PM automation rule whose notice names Slack channels (queueChannelPosts), one job per channel, and by itself for the next attempt after a throttle or an outage',
    'pm-goal-purge': 'enqueued nightly by module-maintenance-dispatch, once per live workspace holding PM',
    'crm-deal-stage-changed': 'published from the CRM outbox by module-outbox-dispatch, one job per deal-stage event',
    'crm-channel-sync': 'published from the CRM outbox by module-outbox-dispatch, one job per mailbox or calendar synchronisation a manager (or a stale calendar read) asks for',
    'crm-mail-reply-send': 'published from the CRM outbox by module-outbox-dispatch, one job per inbox reply a member queues',
    'crm-campaign-dispatch': 'published from the CRM outbox by module-outbox-dispatch, one job per campaign start, resume, cancellation or next batch',
    'crm-marketing-optout-push': 'published from the CRM outbox by module-outbox-dispatch, one job per e-mail suppression, lift, withdrawal or grant CRM records',
    'crm-marketing-sink-events': 'published from the CRM outbox by module-outbox-dispatch, one job whenever the marketing sink reports events about the messages it accepted',
    'crm-automation-sweep': 'enqueued by the scheduled module-automation-sweep-dispatch, one job per workspace with an enabled CRM rule every four hours',
    'erp-crm-request-answer': 'published from the ERP outbox by module-outbox-dispatch, one job per invoice issued or voided for a CRM invoice request',
    'crm-invoice-issued': 'enqueued by erp-crm-request-answer, one job per answer to a CRM invoice request (crm-invoice-issued/1)',
    'erp-unconfirmed-effect-watch': 'published from the ERP outbox by module-outbox-dispatch, one job per outcome that became uncertain, and enqueued once a day per live workspace holding ERP by the nightly module-maintenance-dispatch',
    'erp-authority-check': 'published from the ERP outbox by module-outbox-dispatch, one job per change of an ERP area or of the invoice issuer',
    'rule-chain-dispatch': 'automation engine internal rule-chain fan-out',
    'subflow-dispatch': 'automation engine internal sub-flow fan-out',
    'key-rotation': 'admin-triggered master-KEK rotation sweep (API)',
    'tenant-dek-rotation': 'admin-triggered per-tenant DEK rotation sweep (API)',
    'evidence-import': 'dispatched by askToImport (services/archive-import-start.ts) once the archive is stored, when its page '
        + 'looks at one that went quiet, and by the daily data-lifecycle sweep.',
    'vendor-renewal-check': 'on-demand vendor renewal check',
    'health-check': 'liveness probe / on-demand diagnostic',
    'deadline-monitor': 'on-demand deadline recompute (superseded on cron by incident-notification-deadlines)',
    'evidence-expiry-monitor': 'on-demand expiry recompute (superseded on cron by daily-evidence-expiry)',
    // Vector store Phase 2.1. Deliberately NOT scheduled: the unit is one
    // source row whose text changed, so the job is queued by that row's write
    // path after it commits. A clock would re-read every source to find the
    // few that moved; a rebuild of a whole tenant is scripts/knowledge-reindex.
    'nis2-external-evaluate': 'dispatched by startNis2ExternalEvaluation '
        + '(usecases/nis2-external-evaluation.ts) after the run row commits: an assessor asks for an '
        + 'evaluation, which costs a model call per domain, so it is never on a schedule.',
    'nis2-external-extract': 'dispatched by addNis2ExternalAssessmentFiles and the read-again '
        + 'action (usecases/nis2-external-assessment.ts) after a file row commits: one file of an '
        + 'external NIS2 assessment is read when it is uploaded, never on a schedule.',
    'audit-dataset-import': 'dispatched by askToImport (services/audit-dataset-sweep.ts) once an auditor starts the '
        + 'import of a client file (usecases/audit-dataset-import.ts), and by the ten-minute audit-dataset-sweep for '
        + 'one whose job was lost.',
    'audit-dataset-summarise': 'dispatched by askToSummarise (services/audit-dataset-summary.ts) once an import completes '
        + '(services/audit-dataset-run.ts), and by the ten-minute audit-dataset-sweep for a complete dataset with no summaries.',
    'stored-upload-finish': 'dispatched by askToFinish (services/stored-upload-store.ts) once every piece of a '
        + 'file has arrived, when its page looks at one left unfinished, and by the daily data-lifecycle sweep.',
    'nis2-external-unpack': 'dispatched by addNis2ExternalAssessmentFiles '
        + '(usecases/nis2-external-assessment.ts) after an archive row commits: one ZIP uploaded into an '
        + 'external NIS2 assessment is unpacked when it is uploaded, or asked for again by the daily data-lifecycle sweep.',
    'knowledge-index': 'dispatched by enqueueKnowledgeIndex (app-layer/jobs/knowledge-index-enqueue.ts), the '
        + 'job\'s only enqueue site, which a source\'s write path calls after its transaction '
        + 'commits (an approved PolicyVersion: decidePolicyApproval, and a policy\'s soft delete '
        + 'and restore); it enqueues nothing while the vector store or the embedding route is off.',
    'notes-index': 'dispatched by enqueueNotesIndex (app-layer/jobs/knowledge-index-enqueue.ts) after a '
        + 'notes import finishes or the vault is deleted (usecases/notes-vault.ts), by the knowledge '
        + 'backfill, and by the job itself while notes remain; nothing changes a note between imports.',
};

function registeredExecutorJobs(): string[] {
    const src = read('src/app-layer/jobs/executor-registry.ts');
    return [...src.matchAll(/executorRegistry\.register\('([a-z0-9-]+)'/g)].map((m) => m[1]).sort();
}

function scheduledJobs(): string[] {
    const src = read('src/app-layer/jobs/schedules.ts');
    return [...src.matchAll(/name:\s*'([a-z0-9-]+)'/g)].map((m) => m[1]).sort();
}

function bootstrapProviders(): string[] {
    const src = read('src/app-layer/integrations/bootstrap.ts');
    // Only non-commented registrations.
    return src
        .split('\n')
        .filter((l) => /^\s*registry\.register\(new \w+Provider\(\)\)/.test(l))
        .map((l) => l.match(/new (\w+)Provider/)![1])
        .sort();
}

describe('Runtime wiring forward-lock', () => {
    describe('(1) bootstrap reachability', () => {
        it('the web instrumentation imports the integration bootstrap at startup', () => {
            expect(read('src/instrumentation.ts')).toMatch(/integrations\/bootstrap/);
        });

        it('the BullMQ worker imports the integration bootstrap at startup', () => {
            expect(read('scripts/worker.ts')).toMatch(/integrations\/bootstrap/);
        });

        it('importing the bootstrap actually populates the provider registry', () => {
            // bootstrap is imported at the top of this file (side effect).
            expect(registry.listProviders().length).toBeGreaterThanOrEqual(bootstrapProviders().length);
        });
    });

    describe('(2) every executor job is scheduled or explicitly on-demand', () => {
        const executors = registeredExecutorJobs();
        const scheduled = new Set(scheduledJobs());

        it('sanity — executors + schedules parsed', () => {
            expect(executors.length).toBeGreaterThan(20);
            expect(scheduled.size).toBeGreaterThan(10);
        });

        it('no executor job is unwired — new jobs must be scheduled or marked on-demand', () => {
            const unwired = executors.filter((j) => !scheduled.has(j) && !(j in ON_DEMAND_JOBS));
            // A new cron written in executor-registry.ts but never added to
            // schedules.ts (and not dispatched on-demand) trips this.
            expect(unwired).toEqual([]);
        });

        it('no scheduled job lacks an executor (dangling schedule)', () => {
            const execSet = new Set(executors);
            const dangling = [...scheduled].filter((j) => !execSet.has(j));
            expect(dangling).toEqual([]);
        });

        /**
         * The escape hatch used to accept prose, and prose is how three jobs
         * stayed exempt while being reachable by nothing at all: their reason
         * named `automation-runner`, which dispatches providers per control
         * and never enqueues a job by these names.
         *
         * A reason of the form "... dispatched by <name>" is a CHECKABLE
         * claim, so check it: some file must actually enqueue this job. That
         * converts the hatch from a place to write a sentence into a place to
         * state a fact.
         */
        it('every "dispatched by" reason names a real enqueue site', () => {
                // The population is ALL of `src/`, and it used to be
                // `src/app-layer` on the stated premise that "this is where every
                // `enqueue(...)` lives". That premise was false by a wide margin:
                // eleven enqueue sites sit outside it, ten of them in
                // `src/app/api` -- including `admin/identity-leaver-passes/run`
                // and `admin/identity-joiner-passes/run`, which are the canonical
                // shape for an on-demand admin action.
                //
                // So the check could not be satisfied by a job dispatched from a
                // ROUTE, and the cheapest way past it was to word the reason
                // without "dispatched by" -- turning the one checkable claim in
                // this map back into a sentence. Widening the population makes
                // MORE reasons checkable, never fewer.
                //
                // Git-backed rather than a `readdirSync` walk, per the repo rule:
                // a directory walk reads whatever is on disk, and
                // `.claude/worktrees/<id>/` holds full checkouts of the repo.
                //
                // Only files that actually enqueue something can vouch for a job.
                // Requiring the NAME to appear in such a file -- rather than
                // anywhere in the tree -- is what keeps this from degrading into
                // the hole it replaced: a file must not be able to satisfy the
                // check by merely mentioning the job in a comment or a type.
                const dispatchers = repoRelativeFiles()
                    .filter((f) => f.startsWith('src/') && f.endsWith('.ts'))
                    .map((f) => codeOf(fs.readFileSync(path.join(ROOT, f), 'utf8')))
                    .filter((src) => /\benqueue\(/.test(src));
                // The population must not be able to empty itself silently. An
                // empty `dispatchers` would fail every "dispatched by" reason at
                // once, which reads as many broken jobs rather than one broken
                // scan -- so assert it found the sites we know exist.
                expect(dispatchers.length).toBeGreaterThanOrEqual(20);

            const unenqueued: string[] = [];
            for (const [job, reason] of Object.entries(ON_DEMAND_JOBS)) {
                if (!/dispatched by/i.test(reason)) continue;
                // Either a literal `enqueue('<job>')`, or the name quoted in a
                // file that enqueues — the latter covers a map-driven
                // dispatcher (`enqueue(JOB_BY_PROVIDER[p], …)`), which is a
                // real enqueue site that a literal-only match would reject.
                const named = new RegExp(`['"\`]${job.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`);
                if (!dispatchers.some((src) => named.test(src))) {
                    unenqueued.push(`${job} — reason claims "${reason}"`);
                }
            }

            expect({ unenqueued }).toEqual({ unenqueued: [] });
        });

        it('no stale on-demand entries — every listed job still has an executor', () => {
            const execSet = new Set(executors);
            const stale = Object.keys(ON_DEMAND_JOBS).filter((j) => !execSet.has(j));
            expect(stale).toEqual([]);
        });
    });
});
