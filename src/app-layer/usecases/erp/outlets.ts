/**
 * Where the workspace sells (Inflect Business P25.3a): a shop, a stand or an
 * e-shop, and the days an e-shop's alternative regime (Наредба Н-18) covers.
 *
 * An outlet keeps its reference, and its НАП number once it has one
 * (trigger): a month already reported by that number stays about that shop.
 * Another shop, or a number typed wrong, is another outlet. Nothing here
 * calls НАП or asks for a signing credential.
 */
import type { ErpRecordStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { ERP_OUTLET_REF, ERP_SHOP_ID } from '@/lib/erp/sales-orders';
import { assertErpInventory, erpPageSize, erpStaleVersion, isErpRecordId } from './policy';
import { invalidStockField } from './stock-lines';
import { erpInventoryText, lockErpStockMaster } from './warehouses';

const outletSelect = {
    id: true, outletRef: true, outletLabel: true, shopId: true, alternativeRegimeFrom: true, alternativeRegimeTo: true,
    status: true, version: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpOutletSelect;

const dayOrNull = (day: Date | null): string | null => (day ? dateAsDay(day) : null);

export function outletView(row: Prisma.ErpOutletGetPayload<{ select: typeof outletSelect }>) {
    return { ...row, alternativeRegimeFrom: dayOrNull(row.alternativeRegimeFrom), alternativeRegimeTo: dayOrNull(row.alternativeRegimeTo) };
}
export type ErpOutletView = ReturnType<typeof outletView>;

/** One outlet, or a 404. */
export async function readOutletInTx(db: PrismaTx, ctx: RequestContext, outletId: string): Promise<ErpOutletView> {
    const row = isErpRecordId(outletId)
        ? await db.erpOutlet.findFirst({ where: { tenantId: ctx.tenantId, id: outletId }, select: outletSelect })
        : null;
    if (!row) throw notFound('Outlet not found.');
    return outletView(row);
}

export interface ErpOutletFields {
    /** The e-shop's НАП number. */
    shopId?: string | null;
    /** The first and last day of the alternative regime; no last day while it runs. */
    alternativeRegimeFrom?: string | null;
    alternativeRegimeTo?: string | null;
}

function cleanShopId(raw: string | null): string | null {
    const shopId = raw === null ? null : raw.trim();
    if (shopId !== null && !ERP_SHOP_ID.test(shopId)) invalidStockField('shopId', 'A shop number is 1 to 40 Latin letters, digits or dashes.');
    return shopId;
}

/** The regime as it will read: whole days, in order, and only for a shop with a number. */
function assertRegime(shopId: string | null, from: string | null, to: string | null): void {
    if (from !== null && !isCalendarDay(from)) invalidStockField('alternativeRegimeFrom', 'A day is YYYY-MM-DD.');
    if (to !== null && !isCalendarDay(to)) invalidStockField('alternativeRegimeTo', 'A day is YYYY-MM-DD.');
    if (from !== null && shopId === null) invalidStockField('shopId', 'The alternative regime needs the shop’s number.');
    if (to !== null && (from === null || to < from)) invalidStockField('alternativeRegimeTo', 'The regime ends on or after the day it starts.');
}

async function refuseTaken(db: PrismaTx, ctx: RequestContext, where: { outletRef: string } | { shopId: string }): Promise<void> {
    const taken = await db.erpOutlet.findFirst({ where: { tenantId: ctx.tenantId, ...where }, select: { id: true } });
    if (!taken) return;
    if ('shopId' in where) throw new ConflictError('Another outlet has this shop number.', { reason: 'ERP_OUTLET_SHOP_ID_TAKEN', outletId: taken.id });
    throw new ConflictError('An outlet with this reference exists.', { reason: 'ERP_OUTLET_REF_TAKEN', outletId: taken.id });
}

export async function listErpOutlets(ctx: RequestContext, query: { status?: ErpRecordStatus; cursor?: string; limit?: number } = {}) {
    await assertErpInventory(ctx, 'view', 'ErpOutlet');
    const take = erpPageSize(query.limit);
    const rows = await runInTenantContext(ctx, (db) => db.erpOutlet.findMany({
        where: { tenantId: ctx.tenantId, ...(query.status ? { status: query.status } : {}) },
        orderBy: [{ outletRef: 'asc' }, { id: 'asc' }],
        ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        take: take + 1,
        select: outletSelect,
    }));
    const page = rows.slice(0, take);
    return { items: page.map(outletView), nextCursor: rows.length > take ? page[page.length - 1].id : null };
}

export async function getErpOutlet(ctx: RequestContext, outletId: string): Promise<ErpOutletView> {
    await assertErpInventory(ctx, 'view', 'ErpOutlet', outletId);
    return runInTenantContext(ctx, (db) => readOutletInTx(db, ctx, outletId));
}

export async function createErpOutlet(ctx: RequestContext, input: ErpOutletFields & { outletRef: string; outletLabel: string }): Promise<ErpOutletView> {
    await assertErpInventory(ctx, 'manage', 'ErpOutlet');
    const outletRef = input.outletRef.trim();
    if (!ERP_OUTLET_REF.test(outletRef)) {
        throw badRequest('An outlet’s reference is 1 to 60 Latin letters, digits, dots, dashes, colons, slashes or underscores.', { reason: 'ERP_FIELD_INVALID', field: 'outletRef' });
    }
    const outletLabel = erpInventoryText(input.outletLabel, 'outletLabel', 120);
    const shopId = cleanShopId(input.shopId ?? null);
    const from = input.alternativeRegimeFrom ?? null;
    const to = input.alternativeRegimeTo ?? null;
    assertRegime(shopId, from, to);
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        await refuseTaken(db, ctx, { outletRef });
        if (shopId !== null) await refuseTaken(db, ctx, { shopId });
        const row = await db.erpOutlet.create({
            data: {
                tenantId: ctx.tenantId, outletRef, outletLabel, shopId, createdByUserId: ctx.userId ?? null,
                alternativeRegimeFrom: from === null ? null : dayAsDate(from), alternativeRegimeTo: to === null ? null : dayAsDate(to),
            },
            select: outletSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_OUTLET_CREATED', entityType: 'ErpOutlet', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_outlet_created', outletRef, shopId, alternativeRegimeFrom: from, alternativeRegimeTo: to },
        });
        return outletView(row);
    });
}

export interface ErpOutletChange extends ErpOutletFields {
    expectedVersion: number;
    outletLabel?: string;
    status?: ErpRecordStatus;
}

/** Relabel, archive, give a shop its number once, or move the days of its regime. */
export async function updateErpOutlet(ctx: RequestContext, outletId: string, change: ErpOutletChange): Promise<ErpOutletView> {
    await assertErpInventory(ctx, 'manage', 'ErpOutlet', outletId);
    const outletLabel = change.outletLabel === undefined ? undefined : erpInventoryText(change.outletLabel, 'outletLabel', 120);
    const asked = change.shopId === undefined ? undefined : cleanShopId(change.shopId);
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const current = await readOutletInTx(db, ctx, outletId);
        if (current.version !== change.expectedVersion) throw erpStaleVersion('outlet', current);
        const shopId = asked === undefined ? current.shopId : asked;
        if (current.shopId !== null && shopId !== current.shopId) {
            throw new ConflictError('An outlet keeps its shop number. Add another outlet instead.', { reason: 'ERP_OUTLET_SHOP_ID_FIXED' });
        }
        const from = change.alternativeRegimeFrom === undefined ? current.alternativeRegimeFrom : change.alternativeRegimeFrom;
        const to = change.alternativeRegimeTo === undefined ? current.alternativeRegimeTo : change.alternativeRegimeTo;
        assertRegime(shopId, from, to);
        if (shopId !== null && shopId !== current.shopId) await refuseTaken(db, ctx, { shopId });
        const updated = await db.erpOutlet.updateMany({
            where: { tenantId: ctx.tenantId, id: outletId, version: change.expectedVersion },
            data: {
                outletLabel, status: change.status, shopId,
                alternativeRegimeFrom: from === null ? null : dayAsDate(from), alternativeRegimeTo: to === null ? null : dayAsDate(to),
                version: { increment: 1 },
            },
        });
        const latest = await readOutletInTx(db, ctx, outletId);
        if (updated.count !== 1) throw erpStaleVersion('outlet', latest);
        await logEvent(db, ctx, {
            action: 'ERP_OUTLET_UPDATED', entityType: 'ErpOutlet', entityId: outletId,
            detailsJson: {
                category: 'custom', event: 'erp_outlet_updated', status: latest.status, shopId: latest.shopId, version: latest.version,
                regimeBefore: { from: current.alternativeRegimeFrom, to: current.alternativeRegimeTo },
                regimeAfter: { from: latest.alternativeRegimeFrom, to: latest.alternativeRegimeTo },
            },
        });
        return latest;
    });
}
