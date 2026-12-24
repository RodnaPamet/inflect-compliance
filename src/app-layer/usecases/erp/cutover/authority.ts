/**
 * Whether ERP is the writer of a book in one area, asked at the moment it acts
 * (Inflect Business P27).
 *
 * Every act that issues a legal document, pays, files, approves pay or tells an
 * authority asks `assertErpEffectsOpenInTx` after its own locks and its replay,
 * and before it writes. So an act already done is still answered, and a new one
 * is refused while the former system is the writer, while the records are being
 * handed over, after a database restore, and, for anything that leaves, in a
 * rehearsal workspace.
 *
 * LOCKS. The check takes a SHARED lock on the book's effects and holds it to the
 * end of the act. A freeze takes the same lock ALONE and commits before it reads
 * any figure, so no act is halfway when the figures are read. The freeze holds
 * no other lock then, which is why the order cannot deadlock.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { assertModuleDispatchOpen } from '@/app-layer/automation/module-dispatch-hold';
import { ConflictError, notFound } from '@/lib/errors/types';
import { ERP_LIVE_AREA_STATES, areaRefusal, type ErpArea, type ErpAreaRefusal, type ErpEffectAct } from '@/lib/erp/cutover/areas';

const SENTENCE: Record<ErpAreaRefusal, string> = {
    ERP_AUTHORITY_EXTERNAL: 'The former system still does this for the company. ERP starts after its cutover.',
    ERP_CUTOVER_FROZEN: 'The company is being moved to ERP. Nothing is issued or sent until the move is finished.',
    ERP_AUTHORITY_NOT_YET: 'ERP takes this over on the cutover day.',
    ERP_REHEARSAL_WORKSPACE: 'This workspace is a rehearsal. Nothing leaves it.',
};

const effectsLock = (bookId: string): string => `erp-effects:${bookId}`;

/** Acts in progress finish first, and no new one starts until the caller commits. */
export async function lockErpEffectsAloneInTx(db: PrismaTx, bookId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', effectsLock(bookId));
}

/** Whether the whole workspace is a rehearsal. */
export async function isErpRehearsalInTx(db: PrismaTx, tenantId: string): Promise<boolean> {
    return (await db.erpRehearsalWorkspace.findFirst({ where: { tenantId }, select: { id: true } })) !== null;
}

/**
 * Held by whoever marks the workspace a rehearsal and by whoever opens a book, so
 * a mark never misses a book that is being opened. Opening a book takes this one
 * first and the lock on the book's code second; a mark takes only this one.
 */
export async function lockErpRehearsalMarkInTx(db: PrismaTx, tenantId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-rehearsal:${tenantId}`);
}

/** The calendar day at `at` where the book is kept. */
export function dayOfBook(timeZone: string, at: Date): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** An area of a book as it stands: rehearsal, its cutover state and the book's day. */
export async function readErpAreaInTx(db: PrismaTx, tenantId: string, bookId: string, domain: ErpArea, now = new Date()) {
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId }, select: { timeZone: true } });
    if (!book) throw notFound('Book not found.');
    const rehearsal = await isErpRehearsalInTx(db, tenantId);
    const area = await db.erpCutoverDomain.findFirst({
        where: { tenantId, bookId, domain, domainState: { in: [...ERP_LIVE_AREA_STATES] } },
        select: { id: true, cutoverId: true, domainState: true, nativeFrom: true },
    });
    return {
        rehearsal,
        area: area ? { ...area, nativeFrom: area.nativeFrom?.toISOString().slice(0, 10) ?? null } : null,
        today: dayOfBook(book.timeZone, now),
    };
}

export interface ErpEffect {
    /** Null only for stock kept in a warehouse that belongs to no company's books. */
    readonly bookId: string | null;
    readonly domain: ErpArea;
    readonly act: ErpEffectAct;
}

/**
 * Refuse the act unless ERP is the writer. Answers whether this is a rehearsal,
 * because a rehearsal's numbers and papers must say so.
 */
export async function assertErpEffectsOpenInTx(db: PrismaTx, ctx: RequestContext, effect: ErpEffect): Promise<{ rehearsal: boolean }> {
    await assertModuleDispatchOpen(db, ctx.tenantId, 'ERP');
    if (effect.bookId === null) {
        const rehearsal = await isErpRehearsalInTx(db, ctx.tenantId);
        if (rehearsal && effect.act === 'SEND') throw new ConflictError(SENTENCE.ERP_REHEARSAL_WORKSPACE, { reason: 'ERP_REHEARSAL_WORKSPACE' });
        return { rehearsal };
    }
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock_shared(hashtext($1))', effectsLock(effect.bookId));
    const facts = await readErpAreaInTx(db, ctx.tenantId, effect.bookId, effect.domain);
    const refused = areaRefusal(facts, effect.act);
    if (refused) throw new ConflictError(SENTENCE[refused], { reason: refused, domain: effect.domain, ...(facts.area?.nativeFrom ? { nativeFrom: facts.area.nativeFrom } : {}) });
    return { rehearsal: facts.rehearsal };
}
