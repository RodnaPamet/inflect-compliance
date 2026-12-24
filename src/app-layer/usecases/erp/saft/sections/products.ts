/**
 * The products and units a month's documents name (Inflect Business P19). Only
 * what the documents use goes in, and each needs a customs code and a unit of
 * НАП's lists that a person chose.
 */
import type { PrismaTx } from '@/lib/db-context';
import { SAFT_PIECE, SERVICE_COMMODITY_CODE } from '@/lib/erp/saft/codes';
import { saftUnitName } from '@/lib/erp/saft/codes-units.server';
import type { SaftProductRecord } from '@/lib/erp/saft/records';
import type { SaftCompany } from '../company';
import { newestSaftMappingsInTx } from '../mappings';

/** Items of one month's documents. A file naming more is stopped rather than cut. */
export const PRODUCTS_MAX = 20_000;

export async function loadProducts(db: PrismaTx, c: SaftCompany, itemIds: readonly string[]): Promise<SaftProductRecord[]> {
    if (itemIds.length === 0) return [];
    const items = await db.erpItem.findMany({
        where: { tenantId: c.tenantId, id: { in: [...itemIds] } }, orderBy: { sku: 'asc' }, take: PRODUCTS_MAX,
        select: { sku: true, itemLabel: true, itemKind: true, unit: { select: { unitCode: true } } },
    });
    const commodities = await newestSaftMappingsInTx(db, c.tenantId, c.book.id, 'ITEM_COMMODITY', items.map((i) => i.sku));
    const units = await newestSaftMappingsInTx(db, c.tenantId, c.book.id, 'UNIT', [...new Set(items.map((i) => i.unit.unitCode))]);
    return items.map((item) => {
        const service = item.itemKind === 'SERVICE';
        const commodity = commodities.get(item.sku)?.targetCode ?? (service ? SERVICE_COMMODITY_CODE : null);
        if (commodity === null) c.findings.block('ITEM_UNMAPPED', item.sku);
        const unit = units.get(item.unit.unitCode)?.targetCode ?? null;
        if (unit === null) c.findings.block('UNIT_UNMAPPED', item.unit.unitCode);
        return { code: item.sku, service, name: item.itemLabel, commodityCode: commodity ?? SERVICE_COMMODITY_CODE, unit: unit ?? SAFT_PIECE };
    });
}

/** The units the file uses: those of its products, and the piece every line is counted in. */
export function unitsOf(products: readonly SaftProductRecord[]): Array<{ code: string; name: string }> {
    return [...new Set([SAFT_PIECE, ...products.map((p) => p.unit)])].sort().map((code) => ({ code, name: saftUnitName(code) ?? code }));
}
