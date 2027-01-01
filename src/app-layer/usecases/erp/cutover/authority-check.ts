/**
 * After a change of who acts for a company, whether the records agree
 * (Inflect Business P27): the areas ERP was given, the invoice issuer in force
 * and what is still open outside. Where they do not, one shared task asks a
 * person. It changes no area, no route and no attempt.
 *
 * A book no cutover ever touched is left alone.
 */
import type { RequestContext } from '@/app-layer/types';
import { consumeModuleEventInTx, type ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { createModuleTaskInTx, moduleTaskFingerprint, moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_AREAS, ERP_LIVE_AREA_STATES, type ErpArea } from '@/lib/erp/cutover/areas';
import { authorityMismatches, type ErpAuthorityMismatch } from '@/lib/erp/cutover/watch';
import { routeInForce } from '@/lib/erp/routing';
import { assertErp, isErpRecordId } from '../policy';
import { dayOfBook, isErpRehearsalInTx } from './authority';
import { controllerFor, readErpControllersInTx } from './controllers';
import { ERP_AUTHORITY_CHECK_JOB } from './events';
import { readUnsettledErpEffectsInTx } from './unsettled-effects';

export interface ErpAuthorityReading {
    readonly mismatches: readonly ErpAuthorityMismatch[];
    /** What was compared, so the same disagreement asks once. */
    readonly watermark: string;
    /** More open effects than one read takes: the counts are at least this many. */
    readonly truncated: boolean;
}

export interface ErpAuthorityCheckRun {
    readonly outcome: 'AGREES' | 'MISMATCH' | 'ALREADY_CONSUMED' | 'NOT_AN_AUTHORITY';
    readonly codes: readonly string[];
    readonly opened: number;
}

/** Null for a book of another workspace, or one no cutover touched. */
export async function readErpAuthorityMismatchesInTx(db: PrismaTx, tenantId: string, bookId: string, now = new Date()): Promise<ErpAuthorityReading | null> {
    const [book, touched] = await Promise.all([
        db.erpBook.findFirst({ where: { id: bookId, tenantId }, select: { timeZone: true } }),
        db.erpCutoverDomain.findFirst({ where: { tenantId, bookId }, select: { id: true } }),
    ]);
    if (!book || !touched) return null;
    const live = await db.erpCutoverDomain.findMany({
        where: { tenantId, bookId, domainState: { in: [...ERP_LIVE_AREA_STATES] } },
        select: { id: true, domain: true, domainState: true, nativeFrom: true, version: true }, orderBy: { id: 'asc' }, take: ERP_AREAS.length,
    });
    const routes = await db.erpIssuerRoute.findMany({ where: { tenantId, bookId }, select: { id: true, issuer: true, revision: true, effectiveFrom: true }, orderBy: { revision: 'desc' }, take: 100 });
    const today = dayOfBook(book.timeZone, now);
    const route = routeInForce(routes.map((r) => ({ ...r, effectiveFrom: dateAsDay(r.effectiveFrom) })), today);
    const { effects, truncated } = await readUnsettledErpEffectsInTx(db, tenantId, { bookId, now });
    const areas: Partial<Record<ErpArea, { domainState: string; nativeFrom: string | null }>> = {};
    for (const a of live) areas[a.domain as ErpArea] = { domainState: a.domainState, nativeFrom: a.nativeFrom ? dateAsDay(a.nativeFrom) : null };
    const mismatches = authorityMismatches({ rehearsal: await isErpRehearsalInTx(db, tenantId), today, areas, issuerInForce: route?.issuer ?? null, effects });
    return {
        mismatches, truncated,
        watermark: moduleTaskFingerprint([bookId, route?.id, ...live.map((a) => `${a.id}:${a.version}`), ...mismatches.map((m) => `${m.code}:${m.area}`)]),
    };
}

/** Whether a book's records agree about who acts. Codes, areas and counts. */
export async function getErpAuthorityCheck(ctx: RequestContext, bookId: string, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpCutoverDomain', bookId);
    return runInTenantReadContext(ctx, async (db) => {
        const book = isErpRecordId(bookId) ? await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { id: true } }) : null;
        if (!book) throw notFound('Book not found.');
        const read = await readErpAuthorityMismatchesInTx(db, ctx.tenantId, bookId, now);
        return { cutover: read !== null, mismatches: read?.mismatches ?? [], truncated: read?.truncated ?? false };
    });
}

async function bookOfEventInTx(db: PrismaTx, tenantId: string, payload: ModuleEventJobPayload): Promise<string | null> {
    const where = { id: payload.entityId, tenantId };
    if (payload.entityType === 'ErpCutoverDomain') return (await db.erpCutoverDomain.findFirst({ where, select: { bookId: true } }))?.bookId ?? null;
    if (payload.entityType === 'ErpIssuerRoute') return (await db.erpIssuerRoute.findFirst({ where, select: { bookId: true } }))?.bookId ?? null;
    return null;
}

export async function applyErpAuthorityChanged(payload: ModuleEventJobPayload, now = new Date()): Promise<ErpAuthorityCheckRun> {
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: ERP_AUTHORITY_CHECK_JOB, discriminator: payload.outboxEventId });
    const run = await runInTenantContext(ctx, async (db): Promise<ErpAuthorityCheckRun> => {
        if (!(await consumeModuleEventInTx(db, ctx, payload.outboxEventId))) return { outcome: 'ALREADY_CONSUMED', codes: [], opened: 0 };
        const bookId = await bookOfEventInTx(db, ctx.tenantId, payload);
        const read = bookId ? await readErpAuthorityMismatchesInTx(db, ctx.tenantId, bookId, now) : null;
        if (!bookId || !read) return { outcome: 'NOT_AN_AUTHORITY', codes: [], opened: 0 };
        if (read.mismatches.length === 0) return { outcome: 'AGREES', codes: [], opened: 0 };
        const codes = read.mismatches.map((m) => `${m.code}:${m.area}`);
        const { replayed } = await createModuleTaskInTx(db, ctx, 'ERP', {
            title: 'Check who issues, pays and files for the company after the change of system',
            assigneeUserId: controllerFor(await readErpControllersInTx(db, ctx.tenantId)),
            links: [{ entityType: 'CUTOVER_ITEM', entityId: bookId }],
            createKey: `erp-authority:${read.watermark}`, createFingerprint: read.watermark,
            auditEvent: 'erp_authority_mismatch_task_opened',
        }, 'ERP_AUTHORITY_TASK_KEY_REUSED');
        if (!replayed) {
            await logEvent(db, ctx, {
                action: 'ERP_AUTHORITY_MISMATCH_FOUND', entityType: 'ErpBook', entityId: bookId,
                detailsJson: { category: 'custom', event: 'erp_authority_mismatch_found', bookId, codes, outboxEventId: payload.outboxEventId },
            });
        }
        return { outcome: 'MISMATCH', codes, opened: replayed ? 0 : 1 };
    });
    if (run.opened > 0) await moduleTasksChanged(ctx);
    return run;
}
