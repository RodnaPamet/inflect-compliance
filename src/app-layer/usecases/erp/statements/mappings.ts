/**
 * Which cash-flow line and equity column an account's entries go to, where
 * the default by statement line is wrong for it (Inflect Business P18.3).
 * Each change is a new revision, written once. The statement line itself is
 * the account's own setting in the chart. An open set notices a change when
 * it is submitted or approved, because its hash covers the mappings.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import {
    CASH_FLOW_LINES, defaultCashFlowLine, EQUITY_COLUMNS, isCashLine, placementOf, STATEMENT_CATALOGUE_STATUS, STATEMENT_CATALOGUE_VERSION, STATEMENT_LINES, STATEMENT_NOTES,
} from '@/lib/erp/statements/catalogue';
import { assertErp, assertErpPerson, erpStaleVersion, holdsErpKey, isErpPerson } from '../policy';
import { lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { readMappingsInTx, STATEMENT_ACCOUNTS_MAX } from './source';

export interface SetErpStatementMappingInput {
    readonly accountCode: string;
    /** Null goes back to the default. */
    readonly cashFlowLine: string | null;
    readonly equityColumn: string | null;
    /** The revision read, or 0 when the account has none. */
    readonly expectedRevision: number;
}

export async function setErpStatementMapping(ctx: RequestContext, bookId: string, input: SetErpStatementMappingInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const cashFlowLine = input.cashFlowLine === null ? null : oneOf(input.cashFlowLine, CASH_FLOW_LINES, 'cashFlowLine');
    const equityColumn = input.equityColumn === null ? null : oneOf(input.equityColumn, EQUITY_COLUMNS, 'equityColumn');
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const account = await db.erpAccount.findFirst({
            where: { tenantId: ctx.tenantId, bookId, code: input.accountCode, kind: 'POSTING' }, select: { code: true, statementLine: true },
        });
        if (!account) throw notFound('Account not found.');
        if (cashFlowLine !== null && isCashLine(account.statementLine)) {
            throw badRequest('A cash account is what the cash flow explains, so it has no line of its own.', { reason: 'ERP_STATEMENT_MAPPING_INVALID', field: 'cashFlowLine' });
        }
        if (equityColumn !== null && !(account.statementLine ?? '').startsWith('BS.C.')) {
            throw badRequest('Only an equity account has an equity column.', { reason: 'ERP_STATEMENT_MAPPING_INVALID', field: 'equityColumn' });
        }
        const latest = await db.erpStatementMapping.findFirst({
            where: { tenantId: ctx.tenantId, bookId, accountCode: account.code }, orderBy: { revision: 'desc' },
            select: { id: true, accountCode: true, revision: true, cashFlowLine: true, equityColumn: true, createdByUserId: true, createdAt: true },
        });
        const current = latest?.revision ?? 0;
        if (latest && current === input.expectedRevision + 1 && latest.createdByUserId === ctx.userId && latest.cashFlowLine === cashFlowLine && latest.equityColumn === equityColumn) {
            return { ...latest, replayed: true };
        }
        if (current !== input.expectedRevision) throw erpStaleVersion('account mapping', latest);
        if ((latest?.cashFlowLine ?? null) === cashFlowLine && (latest?.equityColumn ?? null) === equityColumn) {
            throw new ConflictError('The account is mapped this way already.', { reason: 'ERP_STATEMENT_MAPPING_UNCHANGED' });
        }
        const row = await db.erpStatementMapping.create({
            data: { tenantId: ctx.tenantId, bookId, accountCode: account.code, revision: current + 1, cashFlowLine, equityColumn, createdByUserId: ctx.userId as string },
            select: { id: true, accountCode: true, revision: true, cashFlowLine: true, equityColumn: true, createdByUserId: true, createdAt: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_STATEMENT_MAPPING_SET', entityType: 'ErpStatementMapping', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_statement_mapping_set', bookId, accountCode: row.accountCode, revision: row.revision, cashFlowLine, equityColumn },
        });
        return { ...row, replayed: false };
    });
}

/** Every posting account with where it goes, and the unmapped ones named. */
export async function listErpStatementMappings(ctx: RequestContext, bookId: string) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const accounts = await db.erpAccount.findMany({
            where: { tenantId: ctx.tenantId, bookId, kind: 'POSTING' }, select: { id: true, code: true, label: true, statementLine: true, version: true }, orderBy: { code: 'asc' }, take: STATEMENT_ACCOUNTS_MAX + 1,
        });
        const mappings = await readMappingsInTx(db, ctx.tenantId, bookId);
        const items = accounts.slice(0, STATEMENT_ACCOUNTS_MAX).map((a) => {
            const m = mappings.get(a.code);
            const placement = placementOf(a.statementLine);
            const cash = isCashLine(a.statementLine);
            return {
                accountId: a.id, accountCode: a.code, label: a.label, statementLine: a.statementLine, accountVersion: a.version,
                placement: placement.at, unmappedWhy: placement.at === 'UNMAPPED' ? placement.why : null, revision: m?.revision ?? 0,
                cashFlowLine: cash || placement.at === 'OFF_BALANCE' ? null : m?.cashFlowLine ?? defaultCashFlowLine(a.statementLine), cashFlowSet: (m?.cashFlowLine ?? null) !== null,
                equityColumn: (a.statementLine ?? '').startsWith('BS.C.') ? m?.equityColumn ?? a.statementLine : null, equitySet: (m?.equityColumn ?? null) !== null,
            };
        });
        return {
            items, truncated: accounts.length > STATEMENT_ACCOUNTS_MAX, unmappedCount: items.filter((i) => i.placement === 'UNMAPPED').length,
            can: { manage: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
        };
    });
}

/** The lines themselves, with both languages' labels. */
export async function readErpStatementCatalogue(ctx: RequestContext, bookId: string) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    await runInTenantContext(ctx, (db) => readTaxBook(db, ctx, bookId));
    return {
        version: STATEMENT_CATALOGUE_VERSION, status: STATEMENT_CATALOGUE_STATUS, lines: STATEMENT_LINES, equityColumns: EQUITY_COLUMNS, cashFlowLines: CASH_FLOW_LINES, notes: STATEMENT_NOTES,
    };
}
