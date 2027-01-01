/**
 * Freezing the records of a cutover, and taking the freeze back (Inflect
 * Business P27.3).
 *
 * The state is set FROZEN first, under the effects lock alone, and committed.
 * Whatever was halfway has finished by then, and nothing new starts. Only after
 * that are the figures read, in a second transaction under the lock on the book.
 * If the reading fails, or finds something the checklist no longer covers, the
 * freeze is taken back and the refusal says why. A process that dies between the
 * two leaves a frozen cutover with no figures: freezing again finishes it, and
 * taking it back undoes it. Nothing can start from it either way.
 */
import { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { freezeContent, isSystemCode } from '@/lib/erp/cutover/plan';
import { assertErpPerson, erpFingerprint, erpStaleVersion } from '../policy';
import { asJson } from '../tax-support';
import { lockErpEffectsAloneInTx } from './authority';
import { openLines, readSystemLinesInTx, refreshLinesInTx } from './checklist';
import { finishedRefusal } from './cutovers';
import { readErpFiguresInTx } from './figures';
import {
    CUTOVER_TX, areasOf, assertCutoverVersion, dayOrNull, lockCutoverInTx, moveAreasInTx, moveCutoverInTx, readCutoverInTx, readCutoverItemsInTx,
    type CutoverBook, type CutoverRow,
} from './support';

function assertNotStarted(cutover: CutoverRow): void {
    if (cutover.cutoverStatus === 'ACTIVE') {
        throw new ConflictError('ERP already writes in an area of this cutover, so its records are not frozen again.', { reason: 'ERP_CUTOVER_ACTIVE' });
    }
    if (cutover.cutoverStatus !== 'PLANNED' && cutover.cutoverStatus !== 'FROZEN') throw finishedRefusal(cutover);
}

const checklistOpen = (items: readonly string[]) =>
    new ConflictError('The checklist is not finished. Every line must be done before the records are frozen.', { reason: 'ERP_CUTOVER_CHECKLIST_OPEN', items });

/** PLANNED or FROZEN again with nothing kept of the freeze. */
async function thawInTx(db: PrismaTx, ctx: RequestContext, cutover: CutoverRow): Promise<void> {
    await moveAreasInTx(db, ctx, cutover.id, ['FROZEN'], 'PLANNED');
    await moveCutoverInTx(db, ctx, cutover, { cutoverStatus: 'PLANNED', frozenByUserId: null, frozenAt: null, freezeJson: Prisma.DbNull, freezeHash: null, certificateId: null });
}

/** Read the figures and every line again. The lines that no longer hold, or the content to keep. */
async function readFreezeInTx(db: PrismaTx, ctx: RequestContext, book: CutoverBook, cutover: CutoverRow, now: Date) {
    const items = await readCutoverItemsInTx(db, ctx.tenantId, cutover.id);
    const met = await readSystemLinesInTx(db, ctx, book, cutover, now);
    const failing = items
        .filter((i) => (isSystemCode(i.itemCode) && i.itemStatus !== 'NOT_NEEDED' ? !met.has(`${i.itemCode}:${i.itemSubject}`) : i.itemStatus === 'OPEN'))
        .map((i) => (i.itemSubject ? `${i.itemCode}:${i.itemSubject}` : i.itemCode));
    if (failing.length > 0) return { failing, content: null, certificateId: null };
    const cutoverDay = dateAsDay(cutover.cutoverDay);
    const content = freezeContent({
        cutoverId: cutover.id, frozenAt: (cutover.frozenAt as Date).toISOString(), cutoverDay, areas: areasOf(cutover),
        ...(cutover.setupKind === 'BY_HAND' ? { setupKind: 'BY_HAND' as const } : {}),
        figures: await readErpFiguresInTx(db, ctx.tenantId, book.id, cutoverDay),
        checklist: items.map((i) => ({
            itemCode: i.itemCode as never, itemSubject: i.itemSubject, itemStatus: i.itemStatus, evidenceReference: i.evidenceReference, validUntil: dayOrNull(i.validUntil),
            ownerUserId: i.ownerUserId, backupUserId: i.backupUserId, formerLastNumber: i.formerLastNumber,
        })),
    });
    return { failing, content, certificateId: met.get('PARALLEL_CERTIFIED:') ?? null };
}

/** Stop new effects in the areas, and keep the figures they start from. */
export async function freezeErpCutover(ctx: RequestContext, cutoverId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCutover', cutoverId);
    const before = await runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        assertNotStarted(cutover);
        if (cutover.cutoverStatus === 'FROZEN') return { cutover, open: [] as string[], changed: 0 };
        assertCutoverVersion(cutover, input.expectedVersion);
        const { items, changed } = await refreshLinesInTx(db, ctx, book, cutover, now);
        return { cutover, open: openLines(items), changed };
    }, CUTOVER_TX);
    if (before.changed > 0) await moduleTasksChanged(ctx);
    if (before.open.length > 0) throw checklistOpen(before.open);
    if (before.cutover.freezeHash !== null) {
        if (before.cutover.frozenByUserId !== ctx.userId) throw erpStaleVersion('cutover', { id: cutoverId, version: before.cutover.version, cutoverStatus: 'FROZEN' });
        return { cutoverId, version: before.cutover.version, freezeHash: before.cutover.freezeHash, replayed: true };
    }
    if (before.cutover.cutoverStatus === 'PLANNED') {
        await runInTenantContext(ctx, async (db) => {
            // Alone and first, before any other lock: see authority.ts.
            await lockErpEffectsAloneInTx(db, before.cutover.bookId);
            await moveCutoverInTx(db, ctx, before.cutover, { cutoverStatus: 'FROZEN', frozenByUserId: ctx.userId as string, frozenAt: now });
            await moveAreasInTx(db, ctx, cutoverId, ['PLANNED'], 'FROZEN');
        }, CUTOVER_TX);
    }
    try {
        return await keepFiguresOrThaw(ctx, cutoverId, now);
    } catch (error) {
        await thawAfterFailure(ctx, cutoverId);
        throw error;
    }
}

async function keepFiguresOrThaw(ctx: RequestContext, cutoverId: string, now: Date) {
    const out = await runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        if (cutover.cutoverStatus !== 'FROZEN' || cutover.freezeHash !== null) throw erpStaleVersion('cutover', { id: cutover.id, version: cutover.version, cutoverStatus: cutover.cutoverStatus });
        const { failing, content, certificateId } = await readFreezeInTx(db, ctx, book, cutover, now);
        if (!content) {
            await thawInTx(db, ctx, cutover);
            // Planned again, so the lines that no longer hold open, each with its task.
            await refreshLinesInTx(db, ctx, book, await readCutoverInTx(db, ctx, cutoverId), now);
            await logEvent(db, ctx, {
                action: 'ERP_CUTOVER_FREEZE_REFUSED', entityType: 'ErpCutover', entityId: cutover.id,
                detailsJson: { category: 'custom', event: 'erp_cutover_freeze_refused', bookId: book.id, cutoverNo: cutover.cutoverNo, items: failing },
            });
            return { refused: failing, kept: null };
        }
        const freezeHash = erpFingerprint(content);
        await moveCutoverInTx(db, ctx, cutover, { freezeJson: asJson(content), freezeHash, certificateId });
        await logEvent(db, ctx, {
            action: 'ERP_CUTOVER_FROZEN', entityType: 'ErpCutover', entityId: cutover.id,
            detailsJson: { category: 'custom', event: 'erp_cutover_frozen', bookId: book.id, cutoverNo: cutover.cutoverNo, areas: areasOf(cutover), freezeHash },
        });
        return { refused: null, kept: { cutoverId, version: cutover.version + 1, freezeHash, replayed: false } };
    }, CUTOVER_TX);
    if (out.kept) return out.kept;
    await moduleTasksChanged(ctx);
    throw new ConflictError('Something moved while the records were being frozen, so the freeze was taken back.', { reason: 'ERP_CUTOVER_FREEZE_TAKEN_BACK', items: out.refused });
}

/** A reading that threw leaves the state frozen. Put it back if nobody else has moved it since. */
async function thawAfterFailure(ctx: RequestContext, cutoverId: string): Promise<void> {
    await runInTenantContext(ctx, async (db) => {
        const { cutover } = await lockCutoverInTx(db, ctx, cutoverId);
        if (cutover.cutoverStatus === 'FROZEN' && cutover.freezeHash === null && cutover.frozenByUserId === ctx.userId) await thawInTx(db, ctx, cutover);
    }, CUTOVER_TX).catch(() => undefined); // The first error is the one to show; a cutover still frozen is taken back by hand.
}

/** Take the freeze back. The former system goes on, and every signature on the freeze is spent. */
export async function unfreezeErpCutover(ctx: RequestContext, cutoverId: string, input: { expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCutover', cutoverId);
    return runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        assertNotStarted(cutover);
        if (cutover.cutoverStatus === 'PLANNED') throw new ConflictError('These records are not frozen.', { reason: 'ERP_CUTOVER_NOT_FROZEN' });
        assertCutoverVersion(cutover, input.expectedVersion);
        await thawInTx(db, ctx, cutover);
        await logEvent(db, ctx, {
            action: 'ERP_CUTOVER_UNFROZEN', entityType: 'ErpCutover', entityId: cutover.id,
            detailsJson: { category: 'custom', event: 'erp_cutover_unfrozen', bookId: book.id, cutoverNo: cutover.cutoverNo, freezeHash: cutover.freezeHash },
        });
        return { cutoverId, version: cutover.version + 1, cutoverStatus: 'PLANNED' as const };
    });
}
