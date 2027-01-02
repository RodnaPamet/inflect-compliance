/**
 * Every tenant-scoped deadline column is either ON the calendar or explicitly
 * excluded with a reason.
 *
 * The calendar's source list was a hand-maintained literal checked only in the
 * direction that cannot regress silently: it verified that each NAMED loader
 * exists. Add a date-bearing entity, forget to project it, and nothing failed —
 * which is exactly what happened twice. `AssetVulnerability.remediationDueAt`
 * is written by the vulnerability usecase AND edited by users through an inline
 * DatePicker; `Audit.schedule` is the day fieldwork starts. Neither appeared on
 * the one surface whose job is "what is due", and neither was in any
 * out-of-scope list.
 *
 * So this guard runs the OTHER way: it enumerates candidates from the Prisma
 * DMMF and requires each to be projected or excluded. A new model with a due
 * date fails on the day it lands, in the diff that adds it, rather than being
 * discovered by a user who set a deadline and could not find it.
 *
 * Excluding is fine — most `expiresAt` columns are credential lifetimes, not
 * compliance obligations. Excluding SILENTLY is not.
 */
import {
    readCalendarUsecase,
    calendarLoaderBlocks,
} from '../helpers/calendar-usecase-source';
import { Prisma } from '@prisma/client';



/**
 * Column names that denote a forward-looking deadline.
 *
 * Deliberately name-based: a `DateTime` column is a deadline because of what it
 * MEANS, and the schema encodes that only in the name. `createdAt`/`completedAt`
 * are receipts of things that happened; these are dates something must happen BY.
 */
const DEADLINE_SUFFIXES = [
    'dueAt',
    'dueDate',
    'expiresAt',
    'validTo',
    'nextReviewAt',
    'nextReviewDate',
    'nextDueAt',
    'nextRunAt',
    'schedule',
    'targetDate',
    'periodEndAt',
    'remediationDueAt',
    'retentionUntil',
];

const isDeadlineName = (n: string) =>
    DEADLINE_SUFFIXES.some((s) => n === s || n.endsWith(s[0].toUpperCase() + s.slice(1)));

/**
 * Columns deliberately NOT on the calendar. Every entry needs a real reason —
 * the ratchet checks the reason is substantive, because "not needed" is how a
 * projection gap gets laundered into a documented decision.
 */
const EXCLUSIONS: Record<string, string> = {
    'Agent365WorkIqToken.expiresAt':
        'When a member\'s Microsoft sign-in for Work IQ stops working (Agent 365 Step 5a), a credential lifetime of at most two hours like `TenantApiKey.expiresAt`. Lapsing IS the designed outcome: the token is held for one run and is meant to end. The remedy is a new sign-in, which the agent page offers beside the expiry it shows.',
    'PasskeyPhoneLink.expiresAt':
        'An open QR code for a passkey on a phone, good for five minutes. Nobody plans around it.',
    'StoredUpload.expiresAt':
        'When a file sent in pieces ends for want of its next piece. Two days of working state, seen only by who sends it.',
    'FileUpload.expiresAt':
        'When an upload nobody finished is ended, a day after it started (Islestone module A31a, `pm` schema): housekeeping the sweep does by itself, with nothing for anybody to do by then.',
    'ApiIdempotentRequest.expiresAt':
        'When an API key may use an `Idempotency-Key` again, 24 hours after it first did (Islestone module A37b, `pm` schema): housekeeping the nightly purge does by itself, with nothing for anybody to do by then.',
    'AutomationEvent.dueAt':
        'When the module may handle an outbox row a PM automation rule\'s own date made (Islestone module A36a, `pm` schema): it spreads a sweep\'s fires over the day\'s hours, and the row is deleted once handled. Scheduling machinery; the item\'s own due date is the deadline, and is `WorkItem.dueDate`, excluded below for its reason.',
    'KnowledgeSource.dueAt':
        'When the knowledge index reads a text again (Islestone module 6.5b, `pm` schema): two minutes after somebody changed it, or later when an attempt failed. Scheduling machinery of the `pm-knowledge-index` job, with nothing for anybody to do by then; the item\'s own due date is the deadline, and is `WorkItem.dueDate`, excluded below for its reason.',
    'AgentMemory.expiresAt':
        'When an agent stops recalling one memory (agent memory, Step 1): the retention its policy card set when the memory was written. Lapsing IS the designed outcome, as for a credential lifetime: an expired memory is simply forgotten, and a run that observes the fact again writes it anew. Nobody acts on the date, so it is not a deadline to put on a calendar.',
    'Agent365WorkIqToolCatalogue.expiresAt':
        'When a Work IQ tool list a reviewer read stops being pinnable (Agent 365 Step 5b2), fifteen minutes after the read. Lapsing IS the designed outcome: it is working state for the review in progress, and the remedy is another sign-in on the External tools page, which shows the expiry beside the list.',
    'ExternalAuditorGrant.expiresAt':
        'The end of an outside auditor\'s read access (#6042), a credential lifetime like `TenantApiKey.expiresAt` and `PeerInvitation.expiresAt`. Lapsing IS the designed outcome: an expired grant reads nothing, and the remedy is a new grant an administrator decides on the facts of the day, not a reminder to extend it. The External auditors pane (#6044) shows each expiry where it is set.',
    'AgentSpendingAuthority.expiresAt':
        'The end of an agent\'s declared spending envelope (Agent Pay Phase 1). Excluded for the reason `AgentProposal.expiresAt` and `LegacyIdentityAlias.expiresAt` are: lapsing IS the designed outcome. An expired envelope authorises nothing, so the agent fails closed, and the remedy is a new declaration that a second person reviews against the facts of the day. A reminder to renew before the date would turn a deliberate bound on spending authority into a prompt to re-approve it, which is the rubber-stamping the four-eyes review exists to prevent. The expiry is shown on the agent\'s register page, where the declaration is made and reviewed.',
    'AccessReviewAgentSpendingWithdrawal.expiresAt':
        'A frozen COPY of `AgentSpendingAuthority.expiresAt`, as the envelope stood when an AGENT campaign\'s reviewer pack was prepared (Agent Pay 1.4). It is a fact recorded about the past on a one-way row, not a date anyone works toward, and the live expiry it copies is itself excluded above for the reason given there. Projecting the copy would put the same envelope on the calendar once per campaign that ever read it.',
    'PeerInvitation.expiresAt':
        'The lifetime of a single-use A2A invitation code (#3752), a credential lifetime like `TenantApiKey.expiresAt`. An invitation nobody accepted is meant to lapse; the remedy is a new invitation, not a reminder to hurry the other workspace. Shown on the invitation itself.',
    'LegacyIdentityAlias.expiresAt':
        'When an EXTERNAL classification stops being a claim about today. Excluded for the reason `AgentProposal.expiresAt` is, and the argument transfers: lapsing IS the designed outcome, not a failure to pre-empt. An EXTERNAL alias that expires returns the account to the review queue, where somebody looks at it again with current facts — which is precisely what a time-boxed classification is for. A calendar entry would turn "this decision has a shelf life" into "renew it before it lapses", and a reviewer who renews on a reminder rather than on evidence is rubber-stamping the one classification that exists because nobody could verify it against HR. The expiry is shown on the queue row it belongs to, where the decision is actually made.',
    'LegacyAccount.expiresAt':
        'When an account in a CUSTOMER\'s legacy application expires. Not a '
        + 'compliance deadline for this tenant and not theirs to act on through our '
        + 'calendar — it is an observed property of somebody else\'s system, read from '
        + 'a snapshot. Projecting it would also put named employees\' account-expiry '
        + 'dates onto a shared surface, which is a disclosure the recertification '
        + 'reviewer surface deliberately scopes per subject.',

    // ── Credential + session lifetimes: not compliance obligations. Nobody
    //    "meets" an API key expiry; it is a security property of the secret,
    //    surfaced on the admin screens that manage the secret itself.
    'TenantApiKey.expiresAt':
        'API-key lifetime — a credential property managed on the admin API-keys screen, not a deadline anyone works toward.',
    'TenantDeviceToken.expiresAt':
        'Device-token lifetime — credential rotation, surfaced with the device, not a compliance deadline.',
    'UserSession.expiresAt':
        'Session lifetime — Epic C.3 session hardening; expiry is enforced automatically and has no owner to remind.',
    'AgentProposal.expiresAt':
        'Review-window deadline for an agent proposal (ASI09). Deliberately NOT on the calendar: the window exists because an unbounded queue is itself a driver of rubber-stamping, so the remedy for a proposal nobody reached is that it EXPIRES unapproved — not that somebody is reminded to go and approve it before the clock runs out. Putting it on a compliance calendar would turn the anti-automation-bias control into a prompt to clear the queue, which is the behaviour it exists to discourage. The queue itself, and the review-quality report, are where the backlog is meant to be seen.',
    'WorkflowRun.approvalExpiresAt':
        'Approval window for a run parked at a HUMAN_CHECKPOINT. Excluded for exactly the reason `AgentProposal.expiresAt` above is, and the argument transfers without modification: the window exists so a run cannot wait on a person for ever, and the remedy for a checkpoint nobody reached is that it CLOSES unapproved — not that somebody is reminded to go and approve it before the clock runs out. A compliance calendar entry would turn a bound on deliberation into a prompt to clear the queue, which is the behaviour the bound exists to discourage. The deadline is shown on the runs list beside the run it belongs to, which is where a reviewer is already deciding.',
    'AuditDataset.leaseExpiresAt':
        'Until when one run of the import holds a dataset (Infleqt Audit 6a), minutes ahead and renewed at every batch, like `WorkflowRun.leaseExpiresAt`. It lets another run take over from one that died: scheduling machinery, with nothing for anybody to do by then.',
    'WorkflowRun.leaseExpiresAt':
        'When a worker\'s claim on a run it is executing lapses unless renewed (#5854) — a liveness signal between workers, renewed every few seconds, with no person to remind and nothing to do.',
    'TenantInvite.expiresAt':
        'Invite-token lifetime — a leaked-token bound, not work to be done; the admin members screen shows pending invites.',
    'AgentOwnershipTransfer.expiresAt':
        "How long a proposed agent ownership transfer stays acceptable (#3698), for the reason TenantInvite.expiresAt above is excluded: it is the lifetime of a standing offer to one named person, a bound on how long the offer may wait, not an obligation with an owner. A lapsed transfer is simply proposed again, and nobody is to be reminded to accept a handover of accountability before the clock runs out — that would turn the bound into pressure to accept.",
    'AuditPackShare.expiresAt':
        'Share-link lifetime — a bounded exposure window on an unauthenticated URL; the pack detail lists its shares.',
    'CrmQuoteDocumentLink.expiresAt':
        'Lifetime of a CRM customer link to one stored offer PDF (Inflect Business P06.3a), a bounded exposure window on an unauthenticated URL like `AuditPackShare.expiresAt`. Lapsing IS the designed outcome; the remedy is a new link, and the quote page lists each link with its expiry.',
    'DsarPersonExport.linkExpiresAt':
        'Lifetime of a one-person export\'s one-time link (F4), a bounded exposure window on an unauthenticated URL like `CrmQuoteDocumentLink.expiresAt`. Lapsing IS the designed outcome, and the daily job ends it and deletes the file; the remedy is a new export, which the request\'s page offers.',
    'ErpTaxRegistration.validTo':
        'The last day a customer\'s or supplier\'s VAT or company registration is recorded as in force (Inflect Business P14.1a), a fact about the counterparty taken from the register, not a date this workspace must act by. Ending it is the recorded outcome, and the next registration starts the day after; nobody is asked to renew another company\'s registration, so a calendar entry would be noise. The record page shows each registration with its dates.',
    'ErpStockAuthority.validTo':
        'The instant a system stopped writing a warehouse\'s stock (Inflect Business P25.1a), stamped when the handover happens and null while the window is open. It is a record of a past handover, never set ahead as a date somebody must act by.',
    'ErpNapAuthority.validTo':
        'The last day a НАП filing authority is valid (Inflect Business P14.2b). The compliance calendar is the GRC product\'s and an ERP-only workspace does not reach it, so ERP reads the renewal where the authorities are kept: every authority read carries `remindersDue`, the nearest of the 30, 14 and 7 day thresholds crossed (`expiryRemindersDue`), and the authority reads EXPIRED from the day after, refusing every handoff. Renewal is a new authority, requested and activated by two people.',
    'ErpNoiMandate.validTo':
        'The last day somebody may sign and file with НОИ for an employer (Inflect Business P24), for the reasons `ErpNapAuthority.validTo` above gives: ERP shows a mandate and its state where the mandates are kept (`mandateState`), the calendar is the GRC product\'s, and from the day after no certificate is filed under it. Renewal is a new mandate, asked for and activated by two people. An entry would also tell every calendar reader that the employer certifies sickness, when mandates are read only with `erp.medical_view`.',
    'ErpNapAuthority.activationCodeExpiresAt':
        'Lifetime of a one-time activation code for a requested НАП authority (Inflect Business P14.2b), a bounded window like a link expiry. Lapsing IS the designed outcome: the authority stays requested and the remedy is a new request. Nobody is asked to act by it.',
    'ErpPaymentBatch.approvalExpiresAt':
        'How long an approval of a payment batch may be used (Inflect Business P21.2), a bound like `AgentOwnershipTransfer.expiresAt` on a standing authority, not an obligation with an owner. Lapsing IS the designed outcome: the batch is not released, and somebody approves it again. The date to act by is the payment day, which the batch and the cash forecast show. An entry would also tell every calendar reader that a batch exists, when a payment batch is read only under `erp.treasury_view`; its history shows the date to those who may.',
    'CrmBookingLink.expiresAt':
        'Lifetime of a CRM customer link to confirm, move or cancel one booking (Inflect Business P08.3b), a bounded exposure window on an unauthenticated URL like `CrmQuoteDocumentLink.expiresAt`. Lapsing IS the designed outcome; the remedy is a new link the seller issues from the booking, which shows each link\'s state.',
    'WorkItem.dueDate':
        'A PM module work item\'s due date (Islestone module A1, `pm` schema). The module keeps its own work-item engine (owner decision 799), and its due dates belong to that engine\'s own surfaces, ported from Islestone in the module roadmap\'s later steps: My Work\'s "Due soon", the calendar and timeline views and the 08:00 due reminders. The compliance calendar is the GRC product\'s, which a workspace holding PM under an explicit module policy does not reach; projecting every work item there would put a project tracker\'s whole backlog among compliance obligations.',
    'WorkItemTransition.dueDate':
        "The due date a PM module work item had after a change, in the module's own record of how its items changed (roadmap step 7.0, `pm` schema): what was written then, read for reports of what slipped. The live date is `WorkItem.dueDate`, excluded above; this copy is no deadline.",
    'WorkItemTransition.fromDueDate':
        "The due date the same PM module work item had before that change (roadmap step 7.0, `pm` schema): history, for the reason `WorkItemTransition.dueDate` is excluded.",
    'Milestone.dueDate':
        "A PM module project milestone's due date (Islestone module A7a, `pm` schema). Like a work item's, it belongs to the module's own surfaces (the milestone's page, its \"late\" flag, and later the module's calendar and timeline views), not to the GRC product's compliance calendar.",
    'Project.dueDate':
        "A PM module project's due date (Islestone module A14, `pm` schema): a deadline for the module's own schedule and nothing else (Islestone's decision 188), shown on the project and later in the module's timeline and calendar views, not in the GRC product's compliance calendar.",
    'CalendarSyncedEvent.pushedDueDate':
        "The day last pushed for a work item or milestone to the member's own Google or Microsoft calendar (Islestone module A18a, `pm` schema): a copy of `WorkItem.dueDate` or `Milestone.dueDate` kept to tell whether the member moved the event, never a deadline of its own, and shown nowhere.",
    'Goal.dueDate':
        "A PM module goal's due date (Islestone module A16a, `pm` schema): a target for the module's own planning, shown on the goal, its lists and the roadmap (A16d, A16e). Like a project's, it does not belong to the GRC product's compliance calendar.",
    'Initiative.dueDate':
        "A PM module initiative's due date (Islestone module A16a, `pm` schema), shown on the initiative, its lists and the roadmap (A16d, A16e), for the reason `Goal.dueDate` is excluded.",
    'CrmBooking.holdExpiresAt':
        'How long a held time waits for the customer\'s confirmation (Inflect Business P08.3b), a bound like `AgentOwnershipTransfer.expiresAt` on how long a standing offer may wait, not an obligation with an owner. Lapsing IS the designed outcome: the time is freed for somebody else. The meeting itself, once confirmed, is on the host\'s own calendar, which is where it belongs.',
    'EmailCommentAddress.expiresAt':
        'The lifetime of a reply address in an email about a comment (Islestone module A38a). Nobody works to it: the next email moves it on, or makes a new one.',
    'TrustCenterAccessRequest.expiresAt':
        'Gated-document access grant lifetime — a permission window, not an obligation with an owner.',

    // ── Scheduling machinery rather than an obligation.
    'ReportSchedule.nextRunAt':
        'Cron bookkeeping — when the scheduler will next emit a report. Nobody is accountable for it arriving; the job is.',

    // ── Range bounds whose OTHER end is already projected.
    'AccessReview.periodEndAt':
        'The review campaign period bound; `AccessReview.dueAt` is the actual deadline and IS projected as access-review-due.',

    // ── Retention clocks: the data-lifecycle job acts on these without human
    //    intervention, and Evidence retention already has its own reminder flow.
    'Evidence.retentionUntil':
        'Retention clock driven end-to-end by the data-lifecycle job (reminders → archive → purge); see docs/data-retention.md. Not a manual deadline.',
    'CoverageHistoryEvent.retentionUntil':
        'What `Evidence.retentionUntil`, excluded above, was after a change: the coverage history, a record of the past.',
    'CoverageHistoryEvent.nextReviewDate':
        'What `Evidence.nextReviewDate` was after a change: the coverage history. The live date is the deadline, and is projected.',
    'FileRecord.retentionUntil':
        'Retention clock on the stored blob, mirroring its Evidence parent; purged by the same job.',

    // ── Retention clocks on business records. Same category as Evidence
    //    above: the data-lifecycle job purges soft-deleted rows on its own
    //    schedule. No owner acts on these, and putting six more "expiry"
    //    entries on the calendar would bury the deadlines someone must meet.
    'Asset.retentionUntil':
        'Soft-delete retention clock — purged automatically by the data-lifecycle job after 90 days; see docs/data-retention.md.',
    'Control.retentionUntil':
        'Soft-delete retention clock — purged automatically by the data-lifecycle job; not an obligation with an owner.',
    'Policy.retentionUntil':
        'Soft-delete retention clock — purged automatically by the data-lifecycle job; not an obligation with an owner.',
    'Risk.retentionUntil':
        'Soft-delete retention clock — purged automatically by the data-lifecycle job; not an obligation with an owner.',
    'Task.retentionUntil':
        'Soft-delete retention clock — purged automatically by the data-lifecycle job; not an obligation with an owner.',
    'Vendor.retentionUntil':
        'Soft-delete retention clock — purged automatically by the data-lifecycle job; not an obligation with an owner.',

    // ── Derived observations that already surface AS another projected
    //    deadline. Projecting both would double-report one obligation.
    'VendorMonitor.attestationExpiresAt':
        'Observed SOC 2 / cert audit-period end, extracted by the posture sweep. The sweep flips the vendor into reassessment-due, which IS projected as vendor-assessment-review — this column drives that deadline rather than being a second one.',
    'VendorAssessment.externalAccessTokenExpiresAt':
        'Lifetime of the external questionnaire link handed to a vendor contact — a credential window, not work the tenant owes; the assessment own review date is projected.',

    // ── Configuration review cadence with no per-tenant owner today.
    'RiskAppetiteConfig.nextReviewAt':
        'Appetite-config review cadence — a governance setting reviewed with the risk policy itself; no owner column exists to route it to.',
};



function modelOfAccessor(accessor: string): string | undefined {
    return Prisma.dmmf.datamodel.models.find(
        (m) => m.name.charAt(0).toLowerCase() + m.name.slice(1) === accessor,
    )?.name;
}

describe('calendar projection completeness', () => {
    const blocks = calendarLoaderBlocks(readCalendarUsecase());

    /** `Model.field` for every deadline column a loader reads. */
    const projected = new Set<string>();
    for (const block of blocks) {
        const accessor = block.body.match(/\bdb\.(\w+)\.findMany\(/)?.[1];
        if (!accessor) continue;
        const model = modelOfAccessor(accessor);
        if (!model) continue;
        const modelDef = Prisma.dmmf.datamodel.models.find((m) => m.name === model);
        for (const f of modelDef?.fields ?? []) {
            if (f.type !== 'DateTime' || !isDeadlineName(f.name)) continue;
            // Read either in the where (the range filter) or the select.
            if (new RegExp(`\\b${f.name}\\b`).test(block.body)) {
                projected.add(`${model}.${f.name}`);
            }
        }
    }

    /** Every tenant-scoped deadline column in the datamodel. */
    const candidates: string[] = [];
    for (const m of Prisma.dmmf.datamodel.models) {
        if (!m.fields.some((f) => f.name === 'tenantId')) continue;
        for (const f of m.fields) {
            if (f.type === 'DateTime' && isDeadlineName(f.name)) {
                candidates.push(`${m.name}.${f.name}`);
            }
        }
    }

    it('finds loaders and candidates at all', () => {
        // Both halves must be non-empty or the sweep below passes vacuously.
        expect(blocks.length).toBeGreaterThanOrEqual(15);
        expect(candidates.length).toBeGreaterThanOrEqual(20);
        expect(projected.size).toBeGreaterThanOrEqual(10);
    });

    it('every deadline column is projected or excluded with a reason', () => {
        const unaccounted = candidates.filter(
            (c) => !projected.has(c) && !(c in EXCLUSIONS),
        );
        expect(unaccounted).toEqual([]);
    });

    it('the two that were silently missing are now projected', () => {
        // Named so a revert fails with the entity, not just a list diff.
        expect(projected.has('AssetVulnerability.remediationDueAt')).toBe(true);
        expect(projected.has('Audit.schedule')).toBe(true);
    });

    it('the harness shortfall acceptance expiry is projected, not excluded (#3687)', () => {
        // It sat in EXCLUSIONS while no surface rendered an acceptance; the
        // harness tab now does, and the calendar links to it.
        expect(projected.has('AgentHarnessAcceptance.expiresAt')).toBe(true);
        expect(Object.keys(EXCLUSIONS)).not.toContain('AgentHarnessAcceptance.expiresAt');
    });

    it('every exclusion carries a substantive reason', () => {
        for (const [column, reason] of Object.entries(EXCLUSIONS)) {
            expect(reason.length).toBeGreaterThan(40);
            // "not needed" / "n/a" are how a gap becomes a decision on paper.
            expect(reason).toMatch(/\s/);
            expect(column).toMatch(/^[A-Z]\w+\.\w+$/);
        }
    });

    it('has no stale exclusions', () => {
        // An exclusion for a column that no longer exists, or that is now
        // projected, is dead config that makes the map look more considered
        // than it is.
        const stale = Object.keys(EXCLUSIONS).filter(
            (c) => !candidates.includes(c) || projected.has(c),
        );
        expect(stale).toEqual([]);
    });
});
