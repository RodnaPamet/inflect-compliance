/**
 * CRM's restore checks and the release of a restore hold (Inflect Business
 * P13.2b). Run by a sales manager in person (`crm.team_manage`, never a key).
 *
 * Four checks, always all four, against the hold's manifest and the
 * providers, never against the restored rows alone:
 *
 *   - DELETIONS: no record the manifest names as deleted is in the database.
 *   - SUPPRESSIONS: the marketing sink is read back first (its stops are
 *     replayed), then every contact point the manifest names as suppressed
 *     is suppressed: a marketing suppression, or a withdrawal from every
 *     purpose no later grant overrides.
 *   - PROVIDER_RECORDS: no reply the restore made uncertain is unresolved, no
 *     invoice attempt is still unsettled, no finance entry the manifest says
 *     was handed off is queued again, and every book CRM can issue through
 *     (whatever its writes switch says now) was read in full and holds no
 *     invoice tagged by an attempt the database does not know.
 *   - OBJECTS: every stored quote document and delivery note's object exists
 *     and matches what was stored. A missing object fails the check, and the
 *     check records a digest of every checksum it verified.
 *
 * The release runs the checks again and releases only when all four pass
 * (`restoreChecksPass`); otherwise it records what they found and refuses
 * (409 `CRM_RESTORE_CHECKS_FAILED`). Releasing re-publishes CRM's events
 * that were published and never consumed, then the outbox dispatcher
 * publishes the ones it kept back. Every refusal and run is audited by
 * counts and ids only.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import {
    readOpenModuleDispatchHold,
    recordModuleDispatchChecksInTx,
    releaseModuleDispatchHoldInTx,
    republishModuleEvents,
} from '@/app-layer/automation/module-dispatch-hold';
import { getStorageProvider } from '@/lib/storage';
import { ConflictError } from '@/lib/errors/types';
import {
    restoreCheck,
    restoreChecksPass,
    type CrmRestoreCheck,
    type CrmRestoreCheckCode,
    type CrmRestoreChannel,
    type CrmRestoreManifest,
} from '@/lib/crm/restore-hold';
import { CRM_EVERY_PURPOSE } from '@/lib/crm/consent';
import { staleVersion } from './records';
import { assertCrmRestoreReleaser, crmRestoreHoldViewOf, manifestOf, type CrmRestoreHoldView } from './restore-hold';
import { reconcileMarketingSink } from './campaign-dispatch';
import { readLatestSuppressionByHash } from './marketing-audience';
import { findUnrecordedBookTags } from './invoice-issue';
import { readStoredBytes, sha256Hex } from './quote-documents';

/** Stored objects one run of the checks reads. More fails the check as truncated, never as passed. */
export const CRM_RESTORE_OBJECTS_MAX = 2_000;

type HoldRow = Prisma.ModuleDispatchHoldGetPayload<object>;

const notHeld = () => new ConflictError('CRM is not held after a restore.', { reason: 'CRM_RESTORE_NOT_HELD' });

async function readOpenHold(ctx: RequestContext): Promise<HoldRow> {
    const row = await runInTenantContext(ctx, (db) => readOpenModuleDispatchHold(db, ctx.tenantId, 'CRM'));
    if (!row) throw notHeld();
    return row;
}

// ─── DELETIONS ──────────────────────────────────────────────────────────────

async function checkDeletions(ctx: RequestContext, manifest: CrmRestoreManifest): Promise<CrmRestoreCheck> {
    const { accounts, people, leads } = manifest.deleted;
    const present = await runInTenantContext(ctx, async (db) => {
        const [a, p, l] = await Promise.all([
            accounts.length ? db.crmAccount.findMany({ where: { tenantId: ctx.tenantId, id: { in: accounts } }, select: { id: true }, take: accounts.length }) : [],
            people.length ? db.crmPerson.findMany({ where: { tenantId: ctx.tenantId, id: { in: people } }, select: { id: true }, take: people.length }) : [],
            leads.length ? db.crmLead.findMany({ where: { tenantId: ctx.tenantId, id: { in: leads } }, select: { id: true }, take: leads.length }) : [],
        ]);
        return { accounts: a.map((r) => r.id), people: p.map((r) => r.id), leads: l.map((r) => r.id) };
    });
    const ids = [...present.accounts, ...present.people, ...present.leads];
    return restoreCheck('DELETIONS', ids.length > 0 ? ['DELETED_RECORD_PRESENT'] : [], {
        named: accounts.length + people.length + leads.length,
        presentAccounts: present.accounts.length,
        presentPeople: present.people.length,
        presentLeads: present.leads.length,
    }, ids);
}

// ─── SUPPRESSIONS ───────────────────────────────────────────────────────────

/** The latest fact that decides "may anything be sent": any grant, or a withdrawal from every purpose. */
async function readEveryPurposeDecisionByHash(
    db: PrismaTx,
    tenantId: string,
    channel: CrmRestoreChannel,
    hashes: readonly string[],
): Promise<Map<string, 'GRANTED' | 'WITHDRAWN'>> {
    const out = new Map<string, 'GRANTED' | 'WITHDRAWN'>();
    if (hashes.length === 0) return out;
    const rows = await db.$queryRawUnsafe<Array<{ contactHash: string; kind: 'GRANTED' | 'WITHDRAWN' }>>(
        `SELECT DISTINCT ON ("contactHash") "contactHash", "kind"::text AS "kind"
           FROM "CrmConsentEvent"
          WHERE "tenantId" = $1
            AND "channel" = $2::"CrmContactChannel"
            AND "contactHash" = ANY($3::text[])
            AND ("kind" = 'GRANTED' OR ("kind" = 'WITHDRAWN' AND "purposeKey" = $4))
          ORDER BY "contactHash", "occurredAt" DESC, CASE WHEN "CrmConsentEvent"."kind" = 'WITHDRAWN' THEN 0 ELSE 1 END, "id" DESC`,
        tenantId,
        channel,
        [...hashes],
        CRM_EVERY_PURPOSE,
    );
    for (const r of rows) out.set(r.contactHash, r.kind);
    return out;
}

async function checkSuppressions(ctx: RequestContext, manifest: CrmRestoreManifest): Promise<CrmRestoreCheck> {
    // The sink remembers the stops of the lost timeline: replay them first.
    const sink = await reconcileMarketingSink(ctx);
    let missing = 0;
    await runInTenantContext(ctx, async (db) => {
        for (const channel of ['EMAIL', 'PHONE'] as const) {
            const hashes = manifest.suppressed.filter((s) => s.channel === channel).map((s) => s.contactHash);
            if (hashes.length === 0) continue;
            // guardrail-allow: n+1 -- one read per channel, two channels.
            const suppressions = await readLatestSuppressionByHash(db, ctx.tenantId, channel, hashes);
            // guardrail-allow: n+1 -- one read per channel, two channels.
            const consent = await readEveryPurposeDecisionByHash(db, ctx.tenantId, channel, hashes);
            for (const hash of hashes) {
                const suppressed = suppressions.get(hash)?.kind === 'SUPPRESSED' || consent.get(hash) === 'WITHDRAWN';
                if (!suppressed) missing += 1;
            }
        }
    });
    return restoreCheck('SUPPRESSIONS', missing > 0 ? ['SUPPRESSION_MISSING'] : [], {
        named: manifest.suppressed.length,
        missing,
        replayedStops: sink.replayedStops,
    });
}

// ─── PROVIDER_RECORDS ───────────────────────────────────────────────────────

async function checkProviderRecords(ctx: RequestContext, hold: HoldRow, manifest: CrmRestoreManifest): Promise<CrmRestoreCheck> {
    const codes: CrmRestoreCheckCode[] = [];
    const { handedOff } = manifest;
    const { replies, attempts, requeued } = await runInTenantContext(ctx, async (db) => ({
        replies: await db.crmMailReply.count({
            where: { tenantId: ctx.tenantId, status: 'UNKNOWN', outcomeCode: 'RESTORE_UNCERTAIN' },
        }),
        attempts: await db.crmInvoiceAttempt.count({
            where: { tenantId: ctx.tenantId, state: { in: ['DISPATCHING', 'UNKNOWN'] } },
        }),
        // An entry the lost timeline handed off by hand, queued again here:
        // finance holds it (DUPLICATE) before anything may hand it off again.
        requeued: handedOff.length
            ? await db.crmInvoiceIntent.findMany({
                  where: { tenantId: ctx.tenantId, id: { in: handedOff }, status: 'QUEUED' },
                  select: { id: true },
                  orderBy: { id: 'asc' },
                  take: handedOff.length,
              })
            : [],
    }));
    if (replies > 0) codes.push('REPLY_UNRESOLVED');
    if (attempts > 0) codes.push('INVOICE_ATTEMPT_UNRESOLVED');
    if (requeued.length > 0) codes.push('HANDED_OFF_ENTRY_QUEUED');
    const books = await findUnrecordedBookTags(ctx, hold.restoredFromAt);
    const unreadable = books.filter((b) => !b.complete);
    const unrecorded = books.reduce((sum, b) => sum + b.unrecordedTags, 0);
    if (unreadable.length > 0) codes.push('BOOK_UNREADABLE');
    if (unrecorded > 0) codes.push('BOOK_TAG_UNRECORDED');
    return restoreCheck('PROVIDER_RECORDS', codes, {
        unresolvedReplies: replies,
        unsettledInvoiceAttempts: attempts,
        handedOffNamed: handedOff.length,
        handedOffQueued: requeued.length,
        books: books.length,
        unreadableBooks: unreadable.length,
        unrecordedBookInvoices: unrecorded,
    }, [...requeued.map((r) => r.id), ...unreadable.map((b) => b.connectionId), ...books.filter((b) => b.unrecordedTags > 0).map((b) => b.connectionId)]);
}

// ─── OBJECTS ────────────────────────────────────────────────────────────────

interface StoredObject {
    id: string;
    sha256: string;
    sizeBytes: number;
    fileRecord: { pathKey: string; sha256: string };
}

async function objectState(object: StoredObject): Promise<'OK' | 'MISSING' | 'ALTERED'> {
    if (object.fileRecord.sha256 !== object.sha256) return 'ALTERED';
    let bytes: Buffer;
    try {
        bytes = await readStoredBytes(getStorageProvider().readStream(object.fileRecord.pathKey));
    } catch (err) {
        return err instanceof ConflictError ? 'ALTERED' : 'MISSING';
    }
    return bytes.length === object.sizeBytes && sha256Hex(bytes) === object.sha256 ? 'OK' : 'ALTERED';
}

async function checkObjects(ctx: RequestContext): Promise<CrmRestoreCheck> {
    const select = { id: true, sha256: true, sizeBytes: true, fileRecord: { select: { pathKey: true, sha256: true } } } as const;
    const objects = await runInTenantContext(ctx, async (db) => {
        const documents = await db.crmQuoteDocument.findMany({
            where: { tenantId: ctx.tenantId },
            select,
            orderBy: { id: 'asc' },
            take: CRM_RESTORE_OBJECTS_MAX + 1,
        });
        const notes = await db.crmDeliveryNote.findMany({
            where: { tenantId: ctx.tenantId },
            select,
            orderBy: { id: 'asc' },
            take: CRM_RESTORE_OBJECTS_MAX + 1,
        });
        return [...documents, ...notes];
    });
    const truncated = objects.length > CRM_RESTORE_OBJECTS_MAX;
    const checked = objects.slice(0, CRM_RESTORE_OBJECTS_MAX);
    const missing: string[] = [];
    const altered: string[] = [];
    for (const object of checked) {
        const state = await objectState(object);
        if (state === 'MISSING') missing.push(object.id);
        if (state === 'ALTERED') altered.push(object.id);
    }
    const codes: CrmRestoreCheckCode[] = [];
    if (missing.length > 0) codes.push('OBJECT_MISSING');
    if (altered.length > 0) codes.push('OBJECT_ALTERED');
    if (truncated) codes.push('OBJECTS_TRUNCATED');
    // The checksums the drill found, as one digest an operator records beside
    // the restore time: over every object checked, in id order.
    const digest = sha256Hex(Buffer.from(checked.map((o) => `${o.id}:${o.sha256}\n`).sort().join(''), 'utf8'));
    return restoreCheck('OBJECTS', codes, { checked: checked.length, missing: missing.length, altered: altered.length }, [
        ...missing,
        ...altered,
    ], digest);
}

/** All four checks, in order. */
async function runChecks(ctx: RequestContext, hold: HoldRow): Promise<CrmRestoreCheck[]> {
    const manifest = manifestOf(hold);
    return [
        await checkDeletions(ctx, manifest),
        await checkSuppressions(ctx, manifest),
        await checkProviderRecords(ctx, hold, manifest),
        await checkObjects(ctx),
    ];
}

async function recordChecks(ctx: RequestContext, hold: HoldRow, checks: CrmRestoreCheck[]): Promise<HoldRow> {
    return runInTenantContext(ctx, async (db) => {
        const recorded = await recordModuleDispatchChecksInTx(db, hold, checks as unknown as Prisma.InputJsonValue, new Date());
        if (!recorded) throw staleVersion('ModuleDispatchHold', (await readOpenModuleDispatchHold(db, ctx.tenantId, 'CRM'))?.version ?? hold.version);
        await logEvent(db, ctx, {
            action: 'CRM_RESTORE_CHECKS_RUN',
            entityType: 'ModuleDispatchHold',
            entityId: hold.id,
            details: 'CRM restore checks run',
            detailsJson: {
                category: 'custom',
                event: 'crm_restore_checks_run',
                passed: restoreChecksPass(checks),
                failed: checks.filter((c) => !c.passed).map((c) => c.kind),
            },
        });
        return recorded;
    });
}

/** Run the four checks and record what they found. Releases nothing. */
export async function runCrmRestoreChecks(ctx: RequestContext): Promise<CrmRestoreHoldView> {
    await assertCrmRestoreReleaser(ctx);
    const hold = await readOpenHold(ctx);
    const checks = await runChecks(ctx, hold);
    return crmRestoreHoldViewOf(await recordChecks(ctx, hold, checks), true);
}

export interface CrmRestoreReleaseResult extends CrmRestoreHoldView {
    republished: number;
    republishFailed: number;
    republishTruncated: boolean;
}

/**
 * Release the hold, naming the version read. The checks run again here and
 * the release happens only when all four pass.
 */
export async function releaseCrmRestoreHold(
    ctx: RequestContext,
    input: { expectedVersion: number },
    deps: { republish: typeof republishModuleEvents } = { republish: republishModuleEvents },
): Promise<CrmRestoreReleaseResult> {
    await assertCrmRestoreReleaser(ctx);
    const seen = await readOpenHold(ctx);
    if (seen.version !== input.expectedVersion) throw staleVersion('ModuleDispatchHold', seen.version);
    const checks = await runChecks(ctx, seen);
    if (!restoreChecksPass(checks)) {
        const recorded = await recordChecks(ctx, seen, checks);
        throw new ConflictError('CRM cannot be released yet: a restore check did not pass.', {
            reason: 'CRM_RESTORE_CHECKS_FAILED',
            version: recorded.version,
            checks,
        });
    }
    const released = await runInTenantContext(ctx, async (db) => {
        const out = await releaseModuleDispatchHoldInTx(db, {
            hold: seen,
            releasedByUserId: ctx.userId!,
            checks: checks as unknown as Prisma.InputJsonValue,
            now: new Date(),
        });
        if (!out) {
            const current = await readOpenModuleDispatchHold(db, ctx.tenantId, 'CRM');
            if (!current) throw notHeld();
            throw staleVersion('ModuleDispatchHold', current.version);
        }
        await logEvent(db, ctx, {
            action: 'CRM_RESTORE_HOLD_RELEASED',
            entityType: 'ModuleDispatchHold',
            entityId: seen.id,
            details: 'CRM dispatch released after the restore checks passed',
            detailsJson: {
                category: 'custom',
                event: 'crm_restore_hold_released',
                republishedEvents: out.republish.length,
                republishTruncated: out.republishTruncated,
            },
        });
        return out;
    });
    const queued = await deps.republish(released.republish);
    return {
        ...crmRestoreHoldViewOf(released.hold, true),
        republished: queued.queued,
        republishFailed: queued.failed,
        republishTruncated: released.republishTruncated,
    };
}
