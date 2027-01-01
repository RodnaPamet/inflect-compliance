/**
 * Customers, suppliers and items of a migration pack, through ERP's own import
 * (`importErpMasterRecords`). The import key is made of the rows, so a load that
 * stopped between the import and its record of it finds the same batch again.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { z } from 'zod';
import { storedJson } from '@/lib/erp/stored-documents';
import { MIGRATION_REGISTRATIONS_USED, sourceMinor, type ItemContent, type PartyContent } from '@/lib/erp/cutover/migration';
import { minorAsText } from '@/lib/erp/ledger';
import { erpDecimal } from '@/lib/erp/normalize';
import { importErpMasterRecords, type ErpImportOutcome } from '../../imports';
import { createErpUnit } from '../../master-records';
import { erpFingerprint } from '../../policy';
import { heldFor, loadedAs, refusalCode, toEuroFrom, type KindLoader, type LoadChunk, type RowOutcome, type StagedRow } from '../migration-support';

export const MASTER_TARGETS = { CUSTOMERS: 'ErpCustomer', SUPPLIERS: 'ErpSupplier', ITEMS: 'ErpItem' } as const;
type MasterKind = keyof typeof MASTER_TARGETS;

/** What an item costs in euro: a list price is converted like every other figure. */
export const itemPriceText = (pack: { sourceCurrency: string }, content: ItemContent): string =>
    minorAsText(toEuroFrom(pack.sourceCurrency)(sourceMinor(content.listPrice) ?? BigInt(0)));

/** What an import answered for each line, as it keeps it. */
const outcomes: z.ZodType<ErpImportOutcome[]> = z.array(z.looseObject({
    line: z.number().int(), outcome: z.enum(['CREATED', 'UNCHANGED', 'CONFLICT', 'REFUSED']), code: z.string().optional(), recordId: z.string().optional(),
}));

async function importLines(ctx: RequestContext, chunk: LoadChunk<MasterKind>, kind: MasterKind, rows: readonly StagedRow[], lines: readonly unknown[]): Promise<ErpImportOutcome[]> {
    // A row moves one version each time it is answered, so the versions tell a
    // second try, after the cause was put right, from the same try again.
    const importKey = `mig:${chunk.pack.id}:${kind}:${rows[0].lineNo}-${rows[rows.length - 1].lineNo}:${erpFingerprint(rows.map((r) => [r.id, r.version])).slice(0, 16)}`;
    // Somebody else may have started this chunk, and an import answers only the
    // person who sent it, so the stored outcomes are read first.
    const prior = await runInTenantContext(ctx, (db) => db.erpImportBatch.findFirst({ where: { tenantId: ctx.tenantId, importKey }, select: { outcomesJson: true } }));
    if (prior) return storedJson(outcomes, prior.outcomesJson);
    return (await importErpMasterRecords(ctx, { importKey, importKind: kind, lines: lines as Parameters<typeof importErpMasterRecords>[1]['lines'] })).outcomes;
}

/** Turn the import's answers into the rows' own, refusing one record for two rows. */
async function settle(ctx: RequestContext, chunk: LoadChunk<MasterKind>, kind: MasterKind, rows: readonly StagedRow[], outcomes: readonly ErpImportOutcome[]): Promise<RowOutcome[]> {
    const byLine = new Map(outcomes.map((o) => [o.line, o]));
    const known = outcomes.flatMap((o) => (o.outcome === 'UNCHANGED' && o.recordId ? [o.recordId] : []));
    const claimed = known.length === 0 ? [] : await runInTenantContext(ctx, (db) => db.erpMigrationRow.findMany({
        where: { tenantId: ctx.tenantId, bookId: chunk.pack.bookId, rowKind: kind, partId: chunk.part.id, targetId: { in: known } }, select: { targetId: true }, take: 1_000,
    }));
    const taken = new Set(claimed.map((r) => r.targetId));
    return rows.map((row, i) => {
        const o = byLine.get(i + 1);
        if (!o?.recordId || (o.outcome !== 'CREATED' && o.outcome !== 'UNCHANGED')) return heldFor(row, o?.code ?? 'ERP_IMPORT_LINE_UNREADABLE');
        if (taken.has(o.recordId)) return heldFor(row, 'ERP_MIGRATION_RECORD_SHARED');
        taken.add(o.recordId);
        return loadedAs(row, MASTER_TARGETS[kind], o.recordId);
    });
}

const loadParties = (kind: 'CUSTOMERS' | 'SUPPLIERS'): KindLoader<'CUSTOMERS' | 'SUPPLIERS'> => async (ctx, chunk) => {
    const rows = chunk.rows.filter((r) => ((r.content as PartyContent).registrations?.length ?? 0) <= MIGRATION_REGISTRATIONS_USED);
    const held = chunk.rows.filter((r) => !rows.includes(r)).map((r) => heldFor(r, 'ERP_MIGRATION_REGISTRATIONS_MAX'));
    if (rows.length === 0) return held;
    const outcomes = await importLines(ctx, chunk, kind, rows, rows.map((r) => r.content));
    return [...held, ...(await settle(ctx, chunk, kind, rows, outcomes))];
};
export const loadCustomers = loadParties('CUSTOMERS');
export const loadSuppliers = loadParties('SUPPLIERS');

export const loadItems: KindLoader<'ITEMS'> = async (ctx, chunk) => {
    const units = await unitsFor(ctx, chunk.rows.map((r) => r.content));
    const held: RowOutcome[] = [];
    const rows = chunk.rows.filter((r) => {
        const unit = units.get(r.content.unitCode);
        if (unit && 'id' in unit && unit.quantityDecimals === r.content.quantityDecimals) return true;
        held.push(heldFor(r, unit && 'refused' in unit ? unit.refused : 'ERP_MIGRATION_UNIT_DIFFERS'));
        return false;
    });
    if (rows.length === 0) return held;
    const lines = rows.map(({ content: c }) => ({
        sku: c.sku, itemLabel: c.itemLabel, ...(c.itemKind ? { itemKind: c.itemKind } : {}), unitId: (units.get(c.unitCode) as { id: string }).id,
        listPrice: itemPriceText(chunk.pack, c), currency: 'EUR', vatRateBp: c.vatRateBp,
    }));
    const outcomes = await settle(ctx, chunk, 'ITEMS', rows, await importLines(ctx, chunk, 'ITEMS', rows, lines));
    // The import calls an item unchanged when its label is the same. Its unit,
    // price and VAT rate may still be others, and those would be lost silently.
    const ids = outcomes.flatMap((o) => (o.to === 'LOADED' && o.targetId ? [o.targetId] : []));
    const stored = await runInTenantContext(ctx, (db) => db.erpItem.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids } }, select: { id: true, unitId: true, listPrice: true, currency: true, vatRateBp: true }, take: 1_000,
    }));
    const byId = new Map(stored.map((i) => [i.id, i]));
    return [...held, ...outcomes.map((o, i) => {
        const item = o.to === 'LOADED' && o.targetId ? byId.get(o.targetId) : undefined;
        if (!item) return o;
        const same = item.unitId === lines[i].unitId && item.currency === 'EUR' && item.vatRateBp === lines[i].vatRateBp && erpDecimal(item.listPrice) === erpDecimal(lines[i].listPrice);
        return same ? o : heldFor(rows[i], 'ERP_MIGRATION_ITEM_DIFFERS');
    })];
};

type UnitAnswer = { id: string; quantityDecimals: number } | { refused: string };

/** The units the items are kept in, made where they do not exist yet. */
async function unitsFor(ctx: RequestContext, items: readonly ItemContent[]): Promise<Map<string, UnitAnswer>> {
    const wanted = new Map(items.map((c) => [c.unitCode, c]));
    const there = await runInTenantContext(ctx, (db) => db.erpUnit.findMany({
        where: { tenantId: ctx.tenantId, unitCode: { in: [...wanted.keys()] } }, select: { id: true, unitCode: true, quantityDecimals: true }, take: 1_000,
    }));
    const out = new Map<string, UnitAnswer>(there.map((u) => [u.unitCode, { id: u.id, quantityDecimals: u.quantityDecimals }]));
    for (const [code, c] of wanted) {
        if (out.has(code)) continue;
        out.set(code, await createErpUnit(ctx, { unitCode: code, unitLabel: c.unitLabel, quantityDecimals: c.quantityDecimals })
            .then((u) => ({ id: u.id, quantityDecimals: u.quantityDecimals }), (err: unknown) => ({ refused: refusalCode(err) })));
    }
    return out;
}
