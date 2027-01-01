/**
 * Reading cutovers (Inflect Business P27.3). Every `can` is decided by the same
 * check its command makes, and `blocked` carries that check's code, so a screen
 * never offers an act the server would refuse. What only the owner may do is
 * worked out for the owner alone, because it reads the whole book.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ERP_AREAS, type ErpArea } from '@/lib/erp/cutover/areas';
import { capacitiesFor, firstCloseDay, isSystemCode, notNeededAllowed, type ErpCutoverCapacity, type ErpFigures } from '@/lib/erp/cutover/plan';
import { dateAsDay } from '@/lib/erp/books';
import type { ConflictError } from '@/lib/errors/types';
import { assertErp, erpPageSize, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { activationRefusalInTx, returnRefusalInTx } from './activation';
import { isErpRehearsalInTx } from './authority';
import { itemView, openLines } from './checklist';
import { closeRefusalInTx, cutoverHead } from './cutovers';
import { readErpFiguresInTx } from './figures';
import { mayActAs, missingCapacities, readSignaturesInTx, signatureStandingInTx, type CutoverSignatureRow } from './signatures';
import { areasOf, cutoverSelect, freezeOf, isWorkspaceOwner, readCutoverBookInTx, readCutoverInTx, readCutoverItemsInTx, type CutoverBook, type CutoverRow } from './support';

const codeOf = (refused: ConflictError | null): string | null => (refused ? String((refused.details as { reason?: unknown } | undefined)?.reason ?? 'ERP_REFUSED') : null);

/** The parts the caller may sign for now. */
async function signableInTx(db: PrismaTx, ctx: RequestContext, cutover: CutoverRow, signatures: readonly CutoverSignatureRow[]): Promise<ErpCutoverCapacity[]> {
    if (!isErpPerson(ctx) || cutover.cutoverStatus !== 'FROZEN') return [];
    const out: ErpCutoverCapacity[] = [];
    for (const capacity of capacitiesFor(areasOf(cutover), cutover.setupKind)) {
        if (mayActAs(ctx, capacity) && (await signatureStandingInTx(db, ctx, cutover, signatures, capacity)).refused === null) out.push(capacity);
    }
    return out;
}

/** What the owner may start or take back, and why not. */
async function ownerActsInTx(db: PrismaTx, ctx: RequestContext, book: CutoverBook, cutover: CutoverRow, now: Date) {
    const activate: ErpArea[] = [];
    const takeBack: ErpArea[] = [];
    const blocked: { area: ErpArea; act: 'ACTIVATE' | 'RETURN'; reason: string }[] = [];
    if (!isErpPerson(ctx) || !holdsErpKey(ctx, 'accounting_approve') || !isWorkspaceOwner(ctx)) return { activate, takeBack, blocked };
    let figures: Promise<ErpFigures> | null = null;
    const once = () => (figures ??= readErpFiguresInTx(db, ctx.tenantId, book.id, dateAsDay(cutover.cutoverDay)));
    for (const row of cutover.domains) {
        const area = row.domain as ErpArea;
        if (row.domainState !== 'FROZEN' && row.domainState !== 'NATIVE') continue;
        const starts = row.domainState === 'FROZEN';
        const reason = codeOf(starts ? await activationRefusalInTx(db, ctx, book, cutover, row, now, once) : await returnRefusalInTx(db, ctx, book, cutover, row));
        if (reason) blocked.push({ area, act: starts ? 'ACTIVATE' : 'RETURN', reason });
        else (starts ? activate : takeBack).push(area);
    }
    return { activate, takeBack, blocked };
}

export async function getErpCutover(ctx: RequestContext, cutoverId: string, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpCutover', cutoverId);
    return runInTenantContext(ctx, async (db) => {
        const cutover = await readCutoverInTx(db, ctx, cutoverId);
        const book = await readCutoverBookInTx(db, ctx, cutover.bookId);
        const items = await readCutoverItemsInTx(db, ctx.tenantId, cutover.id);
        const signatures = await readSignaturesInTx(db, ctx.tenantId, cutover);
        const status = cutover.cutoverStatus;
        const person = isErpPerson(ctx);
        const manage = person && holdsErpKey(ctx, 'accounting_manage');
        const approve = person && holdsErpKey(ctx, 'accounting_approve');
        const owner = await ownerActsInTx(db, ctx, book, cutover, now);
        const closing = status === 'ACTIVE' ? await closeRefusalInTx(db, ctx, cutover, now) : null;
        const open = openLines(items);
        const cutoverDay = dateAsDay(cutover.cutoverDay);
        return {
            ...cutoverHead(cutover),
            bookCode: book.code,
            // What a line may be answered with, by the same rules `answerErpCutoverItem` asks.
            items: items.map((i) => ({
                ...itemView(i),
                system: isSystemCode(i.itemCode),
                mayBeNotNeeded: notNeededAllowed(i.itemCode, cutover.formerSystemLabel !== null),
            })),
            open,
            figures: freezeOf(cutover)?.figures ?? null,
            signatures, capacities: capacitiesFor(areasOf(cutover), cutover.setupKind), missing: missingCapacities(cutover, signatures),
            closableFrom: firstCloseDay(cutoverDay),
            can: {
                refresh: manage && status === 'PLANNED',
                answer: manage && status === 'PLANNED',
                freeze: approve && ((status === 'PLANNED' && open.length === 0) || (status === 'FROZEN' && cutover.freezeHash === null)),
                unfreeze: approve && status === 'FROZEN',
                sign: await signableInTx(db, ctx, cutover, signatures),
                activate: owner.activate,
                return: owner.takeBack,
                abandon: approve && (status === 'PLANNED' || status === 'FROZEN'),
                abandonArea: approve && status === 'ACTIVE' ? cutover.domains.filter((d) => d.domainState === 'FROZEN').map((d) => d.domain as ErpArea) : [],
                close: approve && status === 'ACTIVE' && closing === null,
            },
            blocked: { areas: owner.blocked, close: codeOf(closing) },
        };
    });
}
export type ErpCutoverView = Awaited<ReturnType<typeof getErpCutover>>;

export interface ErpCutoverListQuery {
    bookId?: string;
    cursor?: string;
    limit?: number;
}

/** Newest first. With a book, who writes each area now, which areas are free and whether a move can be planned. */
export async function listErpCutovers(ctx: RequestContext, query: ErpCutoverListQuery = {}) {
    await assertErp(ctx, 'view', 'ErpCutover', query.bookId ?? '-');
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = query.bookId === undefined ? null : await readCutoverBookInTx(db, ctx, query.bookId);
        const rows = await db.erpCutover.findMany({
            where: { tenantId: ctx.tenantId, ...(book ? { bookId: book.id } : {}) }, select: cutoverSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
            ...(isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const taken = book
            ? await db.erpCutoverDomain.findMany({ where: { tenantId: ctx.tenantId, bookId: book.id, domainState: { in: ['PLANNED', 'FROZEN', 'NATIVE'] } }, select: { domain: true, domainState: true, nativeFrom: true, cutoverId: true }, take: ERP_AREAS.length })
            : [];
        const areas = (book ? ERP_AREAS : []).map((area) => {
            const row = taken.find((t) => t.domain === area);
            return { area, state: row?.domainState ?? null, nativeFrom: row?.nativeFrom ? dateAsDay(row.nativeFrom) : null, cutoverId: row?.cutoverId ?? null };
        });
        const freeAreas = book ? ERP_AREAS.filter((a) => !taken.some((t) => t.domain === a)) : [];
        const may = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') && book?.status === 'OPEN' && freeAreas.length > 0;
        const page = rows.slice(0, take);
        return {
            cutovers: page.map(cutoverHead), nextCursor: rows.length > take ? page[page.length - 1].id : null, areas, freeAreas,
            can: { plan: may && !(await isErpRehearsalInTx(db, ctx.tenantId)) },
        };
    });
}
