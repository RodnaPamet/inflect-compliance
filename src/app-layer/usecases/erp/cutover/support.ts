/** What the usecases of a cutover share (Inflect Business P27.3): the rows they work on, the locks, and the moves of its state. */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import type { ErpArea } from '@/lib/erp/cutover/areas';
import { ERP_CUTOVER_ALL_RETURNED_CODE, isFreezeContent, type ErpFreezeContent } from '@/lib/erp/cutover/plan';
import { erpStaleVersion, isErpRecordId, recordErpDenial } from '../policy';
import { lockTaxBook } from '../tax-support';

export const cutoverDomainSelect = {
    id: true, domain: true, domainState: true, nativeFrom: true, nativeByUserId: true, nativeAt: true, returnedByUserId: true, returnedAt: true,
    returnedCode: true, version: true,
} satisfies Prisma.ErpCutoverDomainSelect;
export type CutoverDomainRow = Prisma.ErpCutoverDomainGetPayload<{ select: typeof cutoverDomainSelect }>;

export const cutoverSelect = {
    id: true, bookId: true, cutoverNo: true, cutoverDay: true, cutoverStatus: true, formerSystemLabel: true, withCrm: true, setupKind: true, certificateId: true,
    freezeJson: true, freezeHash: true, frozenByUserId: true, frozenAt: true, endedByUserId: true, endedAt: true, endedCode: true,
    createdByUserId: true, version: true, createdAt: true,
    domains: { select: cutoverDomainSelect, orderBy: { domain: 'asc' }, take: 10 },
} satisfies Prisma.ErpCutoverSelect;
export type CutoverRow = Prisma.ErpCutoverGetPayload<{ select: typeof cutoverSelect }>;

export const cutoverItemSelect = {
    id: true, itemCode: true, itemSubject: true, itemStatus: true, systemChecked: true, evidenceReference: true, validUntil: true, ownerUserId: true,
    backupUserId: true, formerLastNumber: true, taskId: true, answeredByUserId: true, answeredAt: true, version: true,
} satisfies Prisma.ErpCutoverItemSelect;
export type CutoverItemRow = Prisma.ErpCutoverItemGetPayload<{ select: typeof cutoverItemSelect }>;

const bookSelect = { id: true, code: true, status: true, timeZone: true, taxpayerId: true, vatNumber: true } satisfies Prisma.ErpBookSelect;
export type CutoverBook = Prisma.ErpBookGetPayload<{ select: typeof bookSelect }>;

/** A checklist has at most this many lines: about ten single ones, the drills and two per service. */
export const CUTOVER_ITEMS_MAX = 60;

/** A plan opens a task per line and a freeze reads the whole book, so both take longer than the default. */
export const CUTOVER_TX = { timeout: 60_000, maxWait: 15_000 } as const;

export async function readCutoverBookInTx(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<CutoverBook> {
    const book = isErpRecordId(bookId) ? await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: bookSelect }) : null;
    if (!book) throw notFound('Book not found.');
    return book;
}

export async function readCutoverInTx(db: PrismaTx, ctx: RequestContext, cutoverId: string): Promise<CutoverRow> {
    const row = isErpRecordId(cutoverId) ? await db.erpCutover.findFirst({ where: { id: cutoverId, tenantId: ctx.tenantId }, select: cutoverSelect }) : null;
    if (!row) throw notFound('Cutover not found.');
    return row;
}

/** The cutover and its book under the book's lock, read after it is held. */
export async function lockCutoverInTx(db: PrismaTx, ctx: RequestContext, cutoverId: string): Promise<{ cutover: CutoverRow; book: CutoverBook }> {
    const { bookId } = await readCutoverInTx(db, ctx, cutoverId);
    await lockTaxBook(db, bookId);
    return { cutover: await readCutoverInTx(db, ctx, cutoverId), book: await readCutoverBookInTx(db, ctx, bookId) };
}

export async function readCutoverItemsInTx(db: PrismaTx, tenantId: string, cutoverId: string): Promise<CutoverItemRow[]> {
    return db.erpCutoverItem.findMany({
        where: { tenantId, cutoverId }, select: cutoverItemSelect, orderBy: [{ itemCode: 'asc' }, { itemSubject: 'asc' }], take: CUTOVER_ITEMS_MAX,
    });
}

export function assertCutoverVersion(cutover: CutoverRow, expectedVersion: unknown): void {
    if (cutover.version !== expectedVersion) throw erpStaleVersion('cutover', { id: cutover.id, version: cutover.version, cutoverStatus: cutover.cutoverStatus });
}

/** One step of the cutover's row, refused when somebody else moved it. */
export async function moveCutoverInTx(db: PrismaTx, ctx: RequestContext, cutover: Pick<CutoverRow, 'id' | 'version'>, data: Prisma.ErpCutoverUncheckedUpdateManyInput): Promise<void> {
    const moved = await db.erpCutover.updateMany({
        where: { id: cutover.id, tenantId: ctx.tenantId, version: cutover.version }, data: { ...data, version: cutover.version + 1 },
    });
    if (moved.count === 0) throw erpStaleVersion('cutover', { id: cutover.id });
}

/** Every area of the cutover that stands in `from`, one step on. */
export async function moveAreasInTx(db: PrismaTx, ctx: RequestContext, cutoverId: string, from: readonly string[], domainState: string): Promise<void> {
    await db.erpCutoverDomain.updateMany({
        where: { tenantId: ctx.tenantId, cutoverId, domainState: { in: [...from] } }, data: { domainState, version: { increment: 1 } },
    });
}

export async function moveAreaInTx(db: PrismaTx, ctx: RequestContext, area: Pick<CutoverDomainRow, 'id' | 'version'>, data: Prisma.ErpCutoverDomainUncheckedUpdateManyInput): Promise<void> {
    const moved = await db.erpCutoverDomain.updateMany({
        where: { id: area.id, tenantId: ctx.tenantId, version: area.version }, data: { ...data, version: area.version + 1 },
    });
    if (moved.count === 0) throw erpStaleVersion('cutover area', { id: area.id });
}

/** The area of this cutover, or a refusal when it is not one of its areas. */
export function areaOf(cutover: CutoverRow, area: ErpArea): CutoverDomainRow {
    const row = cutover.domains.find((d) => d.domain === area);
    if (!row) throw new ConflictError('This area is not part of the cutover.', { reason: 'ERP_CUTOVER_AREA_NOT_PLANNED', area });
    return row;
}

export function areasOf(cutover: Pick<CutoverRow, 'domains'>): ErpArea[] {
    return cutover.domains.map((d) => d.domain as ErpArea);
}

/**
 * The step after an area left: the cutover ends when no area of it is with ERP
 * or still waiting, and otherwise only its version moves.
 */
export function afterAreaLeft(cutover: CutoverRow, left: string, ctx: RequestContext, now: Date): Prisma.ErpCutoverUncheckedUpdateManyInput {
    const live = cutover.domains.some((d) => d.domain !== left && ['PLANNED', 'FROZEN', 'NATIVE'].includes(d.domainState));
    return live ? {} : { cutoverStatus: 'RETURNED', endedByUserId: ctx.userId as string, endedAt: now, endedCode: ERP_CUTOVER_ALL_RETURNED_CODE };
}

export function freezeOf(cutover: Pick<CutoverRow, 'freezeJson'>): ErpFreezeContent | null {
    return isFreezeContent(cutover.freezeJson) ? cutover.freezeJson : null;
}

/** The workspace's owner by the built-in role. A custom role never carries it. */
export function isWorkspaceOwner(ctx: RequestContext): boolean {
    return ctx.role === 'OWNER' && ctx.appPermissions?.admin?.tenant_lifecycle === true;
}

export async function assertCutoverOwner(ctx: RequestContext, cutoverId: string): Promise<void> {
    if (isWorkspaceOwner(ctx)) return;
    await recordErpDenial(ctx, 'ErpCutover', cutoverId, 'ERP_CUTOVER_OWNER_ONLY');
    throw forbidden('Only the workspace owner starts ERP in an area or takes it back.', { reason: 'ERP_CUTOVER_OWNER_ONLY' });
}

export const dayOrNull = (value: Date | null): string | null => (value ? dateAsDay(value) : null);
