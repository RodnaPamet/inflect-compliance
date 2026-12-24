/**
 * Helpers for the suites that bring another system's records into ERP
 * (Inflect Business P27.1): a pack staged, signed, loaded and approved through
 * the usecases, and a clean-up for tables whose rows are never deleted.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { nextPeriodCode, periodOfDay } from '@/lib/erp/books';
import { dayInZone } from '@/lib/erp/cash-forecast';
import type { MigrationKind } from '@/lib/erp/cutover/migration';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpAssetClass } from '@/app-layer/usecases/erp/assets/classes';
import { createErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { postErpJournal } from '@/app-layer/usecases/erp/journals';
import { createErpMigrationPack, previewErpMigrationManifest, signErpMigrationPack, stageErpMigrationRows } from '@/app-layer/usecases/erp/cutover/migration-packs';
import { refreshErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-refresh';
import { loadErpMigrationPart } from '@/app-layer/usecases/erp/cutover/migration-load';

export type SourceRow = { sourceId: string; content: Record<string, unknown> };
export type SourceBooks = Partial<Record<MigrationKind, SourceRow[]>>;
export type PackSettings = { roundingAccountCode?: string; stockCounterAccountCode?: string };

export const CUTOVER_DAY = '2026-01-01';
export const migrationCommand = (): string => `cmd-${randomUUID()}`;
/** Rows with ids made of a prefix and their place. */
export const sourceRows = (prefix: string, ...content: Array<Record<string, unknown>>): SourceRow[] => content.map((c, i) => ({ sourceId: `${prefix}${i + 1}`, content: c }));

export async function stagePack(ctx: RequestContext, bookId: string, books: SourceBooks, over: { sourceCurrency?: 'BGN' | 'EUR'; cutoverDay?: string } = {}): Promise<string> {
    const { id } = await createErpMigrationPack(ctx, bookId, {
        commandId: migrationCommand(), sourceLabel: 'Former books', sourceExportedAt: '2026-01-05T08:00:00.000Z', cutoverDay: CUTOVER_DAY, sourceCurrency: 'EUR', ...over,
    });
    for (const [rowKind, rows] of Object.entries(books) as Array<[MigrationKind, SourceRow[]]>) {
        for (let at = 0; at < rows.length; at += 500) await stageErpMigrationRows(ctx, id, { rowKind, fromLine: at + 1, rows: rows.slice(at, at + 500) });
    }
    return id;
}

/** Sign what the preview shows; a pack that does not prove itself is refused by the sign itself. */
export async function signPack(ctx: RequestContext, packId: string, settings: PackSettings = {}) {
    const p = await previewErpMigrationManifest(ctx, packId, settings);
    return signErpMigrationPack(ctx, packId, { expectedVersion: p.version, manifestHash: p.manifestHash, ...settings });
}

/** Load a kind until nothing is left to load. */
export async function loadKind(ctx: RequestContext, packId: string, rowKind: MigrationKind, over: { retryHeld?: boolean } = {}) {
    let last = await loadErpMigrationPart(ctx, packId, { rowKind, ...over });
    for (let i = 0; last.more && i < 200; i++) last = await loadErpMigrationPart(ctx, packId, { rowKind, ...over });
    return last;
}

/** A kind of the pack as it stands, once what people decided meanwhile is taken in. */
export async function partOf(ctx: RequestContext, packId: string, rowKind: MigrationKind) {
    const part = (await refreshErpMigrationPack(ctx, packId)).parts.find((p) => p.rowKind === rowKind);
    if (!part) throw new Error(`No ${rowKind} part`);
    return part;
}

/** Post the opening journal a pack drafted, as the second person. */
export async function postOpening(prisma: PrismaClient, ctx: RequestContext, bookId: string): Promise<string> {
    const j = await prisma.erpJournal.findFirstOrThrow({ where: { tenantId: ctx.tenantId, bookId, kind: 'OPENING', status: 'DRAFT' }, select: { id: true, version: true } });
    await postErpJournal(ctx, j.id, { expectedVersion: j.version });
    return j.id;
}

/** The posted balance of each account, debit less credit, in cents. */
export async function ledgerOf(prisma: PrismaClient, tenantId: string, bookId: string): Promise<Record<string, number>> {
    const rows = await prisma.$queryRaw<Array<{ code: string; net: bigint }>>`
        SELECT a."code", SUM(l."debitMinor" - l."creditMinor")::bigint AS net
        FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId" JOIN "ErpAccount" a ON a."id" = l."accountId"
        WHERE j."tenantId" = ${tenantId} AND j."bookId" = ${bookId} AND j."status" <> 'DRAFT' GROUP BY 1 ORDER BY 1`;
    return Object.fromEntries(rows.map((r) => [r.code, Number(r.net)]));
}

/** Remove every ERP row of these workspaces. Most of these tables refuse a delete, so their triggers are off for this one transaction. */
export async function clearErpTables(prisma: PrismaClient, tenantIds: string[]): Promise<void> {
    const tables = await prisma.$queryRaw<Array<{ name: string }>>`
        SELECT c.table_name AS name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' AND t.table_type = 'BASE TABLE'
          AND (c.table_name LIKE 'Erp%' OR c.table_name LIKE 'FixedAsset%' OR c.table_name LIKE 'Task%')`;
    await prisma.$transaction(async (db) => {
        await db.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        for (const { name } of tables) await db.$executeRawUnsafe(`DELETE FROM "${name}" WHERE "tenantId" = ANY($1)`, tenantIds);
    }, { timeout: 120_000 });
}

/** The accounts of a small company that begins with another system's records. */
const CHART: ReadonlyArray<readonly [code: string, nature: 'DEBIT' | 'CREDIT', controlKind?: string]> = [
    ['101', 'CREDIT'], ['123', 'CREDIT'], ['204', 'DEBIT'], ['2414', 'CREDIT'], ['304', 'DEBIT', 'INVENTORY'], ['401', 'CREDIT', 'PAYABLE'], ['411', 'DEBIT', 'RECEIVABLE'],
    ['503', 'DEBIT', 'BANK'], ['603', 'DEBIT'], ['608', 'DEBIT'], ['609', 'DEBIT'], ['709', 'CREDIT'],
];

/** A company with its chart, a class of computers and January 2026 open; with `untilToday`, every month up to this one. */
export async function openMigrationBook(ctx: RequestContext, code: string, opts: { taxpayerId?: string; untilToday?: boolean } = {}): Promise<string> {
    const { id } = await createErpBook(ctx, { code, entityLabel: `Company ${code}`, taxpayerId: opts.taxpayerId ?? '123456789', openingPeriod: '2026-01' });
    for (const [accountCode, nature, controlKind] of CHART) {
        await createErpAccount(ctx, id, { code: accountCode, label: `Account ${accountCode}`, nature, kind: 'POSTING', effectiveFrom: CUTOVER_DAY, ...(controlKind ? { controlKind } : {}) } as Parameters<typeof createErpAccount>[2]);
    }
    const last = opts.untilToday ? periodOfDay(dayInZone(new Date(), 'Europe/Sofia')) : '2026-01';
    for (let periodCode = '2026-01'; periodCode <= last; periodCode = nextPeriodCode(periodCode)) await openErpFiscalPeriod(ctx, id, { periodCode });
    await createErpAssetClass(ctx, id, {
        code: 'COMP', label: 'Computers', usefulLifeMonths: 24, taxCategory: 'IV',
        costAccount: '204', accumulatedAccount: '2414', expenseAccount: '603', impairmentAccount: '608', gainAccount: '709', lossAccount: '609',
    });
    return id;
}

/** A warehouse another system has kept since before the cutover, with one place. */
export async function openMigrationWarehouse(prisma: PrismaClient, tenantId: string, warehouseCode: string): Promise<string> {
    const { id } = await prisma.erpWarehouse.create({ data: { tenantId, warehouseCode, warehouseLabel: `Store ${warehouseCode}` } });
    await prisma.erpBin.create({ data: { tenantId, warehouseId: id, binCode: 'A1', binUse: 'STORAGE' } });
    await prisma.erpStockAuthority.create({ data: { tenantId, warehouseId: id, writer: 'EXTERNAL', externalSystem: 'Former stock system', validFrom: new Date('2025-01-01T00:00:00.000Z') } });
    return id;
}

const bal = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string) => ({ accountCode, side, amount });
const layer = (itemSourceId: string, quantity: string, layerValue: string, over: Record<string, unknown> = {}) => ({ warehouseCode: 'W1', binCode: 'A1', itemSourceId, quantity, layerValue, accountCode: '304', ...over });

/**
 * A small company with something of every kind but people. Its balances come
 * from its own former journal: 5,000.00 in the bank and in capital before the
 * year, and six entries after it.
 */
export function smallCompany(over: SourceBooks = {}): Required<Pick<SourceBooks, 'CUSTOMERS' | 'SUPPLIERS' | 'ITEMS' | 'OPENING_BALANCES' | 'OPEN_RECEIVABLES' | 'OPEN_PAYABLES' | 'JOURNAL_LINES' | 'ASSETS' | 'BANK_CUTOFFS' | 'STOCK_LAYERS'>> & SourceBooks {
    const entry = (entryRef: string, entryDay: string, ...lines: Array<ReturnType<typeof bal>>) => lines.map((l) => ({ lineKind: 'ENTRY', entryRef, entryDay, ...l }));
    return {
        CUSTOMERS: sourceRows('K', { legalName: 'Синтетичен клиент ЕООД', countryCode: 'BG' }, { legalName: 'Synthetic buyer OOD', countryCode: 'BG' }),
        SUPPLIERS: sourceRows('S', { legalName: 'Синтетичен доставчик ЕООД', countryCode: 'BG', paymentTermsDays: 30, notTheVendor: true }),
        ITEMS: sourceRows('I',
            { sku: 'BOLT', itemLabel: 'Bolt', unitCode: 'PCS', unitLabel: 'Piece', quantityDecimals: 0, listPrice: '2.00', vatRateBp: 2000 },
            { sku: 'CABLE', itemLabel: 'Cable', unitCode: 'M', unitLabel: 'Metre', quantityDecimals: 2, listPrice: '3.50', vatRateBp: 2000 }),
        OPENING_BALANCES: sourceRows('B',
            bal('411', 'DEBIT', '1283.34'), bal('204', 'DEBIT', '2400.00'), bal('304', 'DEBIT', '500.00'), bal('503', 'DEBIT', '5000.55'),
            bal('401', 'CREDIT', '799.99'), bal('2414', 'CREDIT', '600.00'), bal('101', 'CREDIT', '5000.00'), bal('123', 'CREDIT', '2783.90')),
        OPEN_RECEIVABLES: sourceRows('R',
            { ...bal('411', 'DEBIT', '1000.01'), partySourceId: 'K1', documentRef: '0000000101', documentDay: '2025-11-03', dueDay: '2025-12-03' },
            { ...bal('411', 'DEBIT', '333.33'), partySourceId: 'K2', documentRef: '0000000102', documentDay: '2025-12-20', dueDay: '2026-01-19' },
            { ...bal('411', 'CREDIT', '50.00'), partySourceId: 'K1', documentRef: 'KI-7', documentDay: '2025-12-21' }),
        OPEN_PAYABLES: sourceRows('P',
            { ...bal('401', 'CREDIT', '777.77'), partySourceId: 'S1', documentRef: 'D-1', documentDay: '2025-12-01', dueDay: '2025-12-31' },
            { ...bal('401', 'CREDIT', '22.22'), partySourceId: 'S1', documentRef: 'D-2', documentDay: '2025-12-02' }),
        JOURNAL_LINES: sourceRows('J',
            { lineKind: 'BALANCE', entryRef: 'START', entryDay: '2025-01-01', ...bal('503', 'DEBIT', '5000.00') }, { lineKind: 'BALANCE', entryRef: 'START', entryDay: '2025-01-01', ...bal('101', 'CREDIT', '5000.00') },
            ...entry('1', '2025-11-03', bal('411', 'DEBIT', '1283.34'), bal('123', 'CREDIT', '1283.34')),
            ...entry('2', '2025-12-01', bal('304', 'DEBIT', '500.00'), bal('401', 'CREDIT', '500.00')),
            ...entry('3', '2025-06-10', bal('204', 'DEBIT', '2400.00'), bal('503', 'CREDIT', '2400.00')),
            ...entry('4', '2025-12-31', bal('123', 'DEBIT', '600.00'), bal('2414', 'CREDIT', '600.00')),
            ...entry('5', '2025-12-02', bal('123', 'DEBIT', '299.99'), bal('401', 'CREDIT', '299.99')),
            ...entry('6', '2025-12-29', bal('503', 'DEBIT', '2400.55'), bal('123', 'CREDIT', '2400.55'))),
        ASSETS: sourceRows('A', {
            label: 'Server', classCode: 'COMP', reference: 'INV-0001', acquiredOn: '2025-06-10', inServiceOn: '2025-06-30',
            components: [{ label: 'Case', cost: '1600.03', lifeMonths: 24, priorBook: '400.01', priorTax: '400.01' }, { label: 'Disks', cost: '799.97', lifeMonths: 24, priorBook: '199.99' }],
        }),
        BANK_CUTOFFS: sourceRows('C', { identifierKind: 'IBAN', identifier: 'BG80BNBG96611020345678', accountCode: '503', currency: 'EUR', statementBalance: '5000.55', statementDay: '2025-12-31' }),
        STOCK_LAYERS: sourceRows('L', layer('I1', '100', '300.10'), layer('I2', '57.25', '199.90')),
        ...over,
    };
}
