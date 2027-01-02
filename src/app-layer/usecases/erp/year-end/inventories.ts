/**
 * The yearly inventory count (Inflect Business P35.3): a person states that
 * everything the company has and owes was counted and what each area showed,
 * or that it is small enough to owe no count, and another confirms it.
 *
 * The counting lists stay where the company keeps them; here are their place,
 * their fingerprint and the outcome. A difference is posted as a journal of
 * its own: nothing here touches the books.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { storedMinors } from '@/lib/erp/statements/content';
import { inventoryAreas, inventoryExempt, INVENTORY_EXEMPT_SALES_MINOR, INVENTORY_FROM_YEAR, INVENTORY_KINDS, type InventoryKind } from '@/lib/erp/year-end/rules';
import { storedAreas, storedStatements } from '@/lib/erp/stored-json';
import { approvedAloneInTx, oneClosePersonAllowedInTx } from '../close/approver';
import { assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial } from '../policy';
import { cleanFiscalYear } from '../statements/source';
import { cleanEvidence, cleanPastDay } from '../statements/support';
import { asJson, lockTaxBook, oneOf, readTaxBook } from '../tax-support';

const inventorySelect = {
    id: true, bookId: true, fiscalYear: true, revision: true, inventoryKind: true, countedOn: true, countAreasJson: true, netSalesMinor: true, proofRef: true, proofSha256: true,
    inventoryStatus: true, statedByUserId: true, decidedByUserId: true, decidedAt: true, approvedAlone: true, commandHash: true, version: true, createdAt: true,
} as const satisfies Prisma.ErpYearInventorySelect;
type InventoryRow = Prisma.ErpYearInventoryGetPayload<{ select: typeof inventorySelect }>;

export function inventoryView(row: InventoryRow) {
    const { commandHash: _commandHash, countAreasJson, ...rest } = row;
    return { ...rest, countedOn: row.countedOn ? dateAsDay(row.countedOn) : null, areas: storedAreas(countAreasJson) };
}

const audit = (event: string, r: InventoryRow, more: Record<string, unknown> = {}): AuditEventDetails =>
    ({ category: 'custom', event, bookId: r.bookId, fiscalYear: r.fiscalYear, revision: r.revision, inventoryKind: r.inventoryKind, inventoryStatus: r.inventoryStatus, ...more });

/** The year's net sales in its newest statements that still stand, final ones first. */
export async function netSalesInTx(db: PrismaTx, tenantId: string, bookId: string, fiscalYear: number): Promise<bigint | null> {
    const set = await db.erpStatementSet.findFirst({
        where: { tenantId, bookId, fiscalYear, setStatus: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'] }, correctionRequiredAt: null },
        orderBy: [{ statementBasis: 'asc' }, { revision: 'desc' }], select: { statementsJson: true },
    });
    return set ? storedMinors(storedStatements(set.statementsJson)).get('PL.1') ?? BigInt(0) : null;
}

export type StateErpInventoryInput = {
    readonly commandId: string;
    readonly fiscalYear: number;
    readonly proof: { readonly evidenceReference: string; readonly sha256: string };
} & (
    | { readonly kind: 'COUNTED'; readonly countedOn: string; readonly areas: readonly { readonly area: string; readonly outcome: string; readonly adjustedMinor?: string | null }[] }
    | { readonly kind: 'EXEMPT_SMALL' }
);

function cleanStatement(input: StateErpInventoryInput, fiscalYear: number, now: Date) {
    const kind: InventoryKind = oneOf(input.kind, INVENTORY_KINDS, 'kind');
    const proof = cleanEvidence(input.proof, 'proof');
    if (input.kind !== 'COUNTED') return { kind, countedOn: null, areas: null, proof };
    const areas = inventoryAreas(input.areas);
    if ('wrong' in areas) throw badRequest('Say what the count showed for every area once. An area put right states by how much.', { reason: 'ERP_FIELD_INVALID', field: 'areas', area: areas.wrong });
    return { kind, countedOn: cleanPastDay(input.countedOn, 'countedOn', now, `${fiscalYear}-01-01`), areas, proof };
}

export async function stateErpYearInventory(ctx: RequestContext, bookId: string, input: StateErpInventoryInput, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpYearInventory', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const fiscalYear = cleanFiscalYear(input.fiscalYear);
    if (fiscalYear < INVENTORY_FROM_YEAR) throw badRequest('Inventory records are kept here from 2026 on.', { reason: 'ERP_FIELD_INVALID', field: 'fiscalYear' });
    const stated = cleanStatement(input, fiscalYear, now);
    const commandHash = erpFingerprint({ by: ctx.userId, bookId, fiscalYear, ...stated });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, book.id);
        const earlier = await db.erpYearInventory.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: inventorySelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...inventoryView(earlier), replayed: true };
        }
        const open = await db.erpYearInventory.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, fiscalYear, inventoryStatus: 'PROPOSED' }, select: { id: true } });
        if (open) throw new ConflictError('A record of this year\'s count waits for a decision.', { reason: 'ERP_INVENTORY_IN_REVIEW', inventoryId: open.id });
        const netSales = stated.kind === 'EXEMPT_SMALL' ? await exemptSalesInTx(db, ctx, book.id, fiscalYear) : null;
        const last = await db.erpYearInventory.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, fiscalYear }, orderBy: { revision: 'desc' }, select: { revision: true } });
        const row = await db.erpYearInventory.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, fiscalYear, revision: (last?.revision ?? 0) + 1, inventoryKind: stated.kind, countedOn: stated.countedOn ? dayAsDate(stated.countedOn) : null,
                ...(stated.areas ? { countAreasJson: asJson(stated.areas) } : {}), netSalesMinor: netSales?.toString() ?? null, proofRef: stated.proof.evidenceReference, proofSha256: stated.proof.sha256,
                statedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: inventorySelect,
        });
        await logEvent(db, ctx, { action: 'ERP_YEAR_INVENTORY_STATED', entityType: 'ErpYearInventory', entityId: row.id, detailsJson: audit('erp_year_inventory_stated', row) });
        return { ...inventoryView(row), replayed: false };
    });
}

/** The sales a company's exemption rests on, refused where they are unknown or above the limit. */
async function exemptSalesInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number): Promise<bigint> {
    const netSales = await netSalesInTx(db, ctx.tenantId, bookId, fiscalYear);
    if (netSales === null) throw new ConflictError('Prepare the year\'s statements first: the exemption is read against its net sales.', { reason: 'ERP_INVENTORY_SALES_UNKNOWN', fiscalYear });
    if (!inventoryExempt(netSales)) {
        throw new ConflictError('The year\'s net sales are above the limit, so the count is owed.', { reason: 'ERP_INVENTORY_NOT_EXEMPT', netSalesMinor: netSales.toString(), limitMinor: String(INVENTORY_EXEMPT_SALES_MINOR) });
    }
    return netSales;
}

export const INVENTORY_DECISIONS = ['APPROVE', 'DECLINE'] as const;

/** Another person confirms the record or declines it. A confirmed one replaces the year's earlier record. */
export async function decideErpYearInventory(
    ctx: RequestContext, bookId: string, inventoryId: string, input: { readonly expectedVersion: number; readonly decision: (typeof INVENTORY_DECISIONS)[number] }, now = new Date(),
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpYearInventory', inventoryId);
    const decision = oneOf(input.decision, INVENTORY_DECISIONS, 'decision');
    const to = decision === 'APPROVE' ? 'APPROVED' : 'DECLINED';
    const read = async (db: PrismaTx): Promise<InventoryRow> => {
        const row = isErpRecordId(bookId) && isErpRecordId(inventoryId)
            ? await db.erpYearInventory.findFirst({ where: { id: inventoryId, bookId, tenantId: ctx.tenantId }, select: inventorySelect }) : null;
        if (!row) throw notFound('Inventory record not found.');
        return row;
    };
    const done = await runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await read(db)).bookId);
        const row = await read(db);
        if (row.inventoryStatus === to && row.version === input.expectedVersion + 1 && row.decidedByUserId === ctx.userId) return { ...inventoryView(row), replayed: true };
        if (row.inventoryStatus !== 'PROPOSED') throw new ConflictError('This record was already decided.', { reason: 'ERP_INVENTORY_STATE', inventoryStatus: row.inventoryStatus });
        if (row.version !== input.expectedVersion) throw erpStaleVersion('inventory record', inventoryView(row));
        const alone = decision === 'APPROVE' ? await approvedAloneInTx(db, ctx, row.bookId, row.statedByUserId) : false;
        if (alone === null) return null;
        // The sales may have moved since it was stated.
        if (decision === 'APPROVE' && row.inventoryKind === 'EXEMPT_SMALL') await exemptSalesInTx(db, ctx, row.bookId, row.fiscalYear);
        if (decision === 'APPROVE') {
            const before = await db.erpYearInventory.findFirst({ where: { tenantId: ctx.tenantId, bookId: row.bookId, fiscalYear: row.fiscalYear, inventoryStatus: 'APPROVED' }, select: { id: true, version: true } });
            if (before) await db.erpYearInventory.updateMany({ where: { id: before.id, tenantId: ctx.tenantId, version: before.version }, data: { inventoryStatus: 'REPLACED', version: before.version + 1 } });
        }
        await db.erpYearInventory.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, version: row.version },
            data: { inventoryStatus: to, decidedByUserId: ctx.userId, decidedAt: now, approvedAlone: alone, version: row.version + 1 },
        });
        const next = await read(db);
        await logEvent(db, ctx, { action: `ERP_YEAR_INVENTORY_${to}`, entityType: 'ErpYearInventory', entityId: next.id, detailsJson: audit(`erp_year_inventory_${to.toLowerCase()}`, next, { approvedAlone: alone }) });
        return { ...inventoryView(next), replayed: false };
    });
    if (done) return done;
    await recordErpDenial(ctx, 'ErpYearInventory', inventoryId, 'ERP_INVENTORY_SELF_APPROVAL');
    throw forbidden('Another person confirms the count you recorded.', { reason: 'ERP_INVENTORY_SELF_APPROVAL' });
}

/** The year's records, the newest first, and what the caller may do. */
export async function readInventoryYearInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number) {
    const rows = await db.erpYearInventory.findMany({ where: { tenantId: ctx.tenantId, bookId, fiscalYear }, select: inventorySelect, orderBy: { revision: 'desc' }, take: 21 });
    const onePerson = await oneClosePersonAllowedInTx(db, ctx, bookId);
    const person = isErpPerson(ctx);
    const approves = person && holdsErpKey(ctx, 'accounting_approve');
    const sales = await netSalesInTx(db, ctx.tenantId, bookId, fiscalYear);
    return {
        items: rows.slice(0, 20).map((r) => {
            const waits = r.inventoryStatus === 'PROPOSED';
            return { ...inventoryView(r), can: { approve: approves && waits && (onePerson || r.statedByUserId !== ctx.userId), decline: approves && waits } };
        }),
        truncated: rows.length > 20, netSalesMinor: sales?.toString() ?? null, exemptLimitMinor: String(INVENTORY_EXEMPT_SALES_MINOR), exempt: sales === null ? null : inventoryExempt(sales),
        can: { state: person && holdsErpKey(ctx, 'accounting_manage') && fiscalYear >= INVENTORY_FROM_YEAR && rows.every((r) => r.inventoryStatus !== 'PROPOSED') },
    };
}
