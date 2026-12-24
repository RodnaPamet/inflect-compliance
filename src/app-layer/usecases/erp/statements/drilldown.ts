/**
 * From a figure of the statements to the entries behind it, and the stored
 * statements as files (Inflect Business P18.3). Both read what was stored,
 * never what the ledger says today; the entries of an account come from the
 * ledger itself, over the year.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { REHEARSAL_MARK } from '@/lib/erp/cutover/test-mark';
import { statementLineOf, STATEMENT_LINES } from '@/lib/erp/statements/catalogue';
import type { StoredLine, StoredStatements } from '@/lib/erp/statements/content';
import { statementsCsv, type StatementLanguage } from '@/lib/erp/statements/export';
import { sha256Hex } from '@/lib/erp/vat/hash';
import { isErpRehearsalInTx } from '../cutover/authority';
import { getErpAccountLedger } from '../ledger-reports';
import { assertErp } from '../policy';
import { oneOf } from '../tax-support';
import { readStatementSetInTx, statementContentHash, statementSetView } from './sets';

export const STATEMENT_FILE_KINDS = ['csv', 'json'] as const;
export type StatementFileKind = (typeof STATEMENT_FILE_KINDS)[number];

function storedLine(statements: StoredStatements, code: string): StoredLine | null {
    return [...statements.balanceSheet, ...statements.incomeStatement, ...statements.cashFlow].find((l) => l.line === code) ?? null;
}

/** A line's accounts with what each brings; a total names the lines it adds up. */
export async function getErpStatementLine(ctx: RequestContext, bookId: string, setId: string, code: string) {
    await assertErp(ctx, 'view', 'ErpStatementSet', setId);
    if (!statementLineOf(code)) throw notFound('Statement line not found.');
    return runInTenantContext(ctx, async (db) => {
        const row = await readStatementSetInTx(db, ctx, bookId, setId);
        const line = storedLine(row.statementsJson as unknown as StoredStatements, code);
        if (!line) throw notFound('Statement line not found.');
        return { setId, fiscalYear: row.fiscalYear, currency: row.currency, line, parts: STATEMENT_LINES.filter((l) => l.parent === code).map((l) => l.code) };
    });
}

/** The ledger entries of one account named by a line, over the statements' year. */
export async function getErpStatementLineEntries(
    ctx: RequestContext, bookId: string, setId: string, code: string, accountId: string, query: { readonly limit?: number; readonly cursor?: string } = {},
) {
    const { line, fiscalYear } = await getErpStatementLine(ctx, bookId, setId, code);
    if (!line.accounts.some((a) => a.accountId === accountId)) throw notFound('This account is not part of the line.');
    return getErpAccountLedger(ctx, accountId, { ...query, from: `${fiscalYear}-01`, to: `${fiscalYear}-12` });
}

/** The stored statements as a file, once their fingerprint is checked. */
export async function readErpStatementFile(ctx: RequestContext, bookId: string, setId: string, kind: StatementFileKind, lang: StatementLanguage = 'bg') {
    await assertErp(ctx, 'view', 'ErpStatementSet', setId);
    oneOf(kind, STATEMENT_FILE_KINDS, 'fileKind');
    return runInTenantContext(ctx, async (db) => {
        const row = await readStatementSetInTx(db, ctx, bookId, setId);
        if (statementContentHash(row) !== row.contentHash) {
            throw new ConflictError('The stored statements are not the ones that were prepared. Do not use them.', { reason: 'ERP_STATEMENTS_ALTERED' });
        }
        const view = statementSetView(row);
        const rehearsal = await isErpRehearsalInTx(db, ctx.tenantId);
        const text = kind === 'csv' ? statementsCsv(view.statements, view.comparatives, view.currency, lang, rehearsal) : JSON.stringify({
            ...(rehearsal ? { rehearsal: REHEARSAL_MARK } : {}),
            bookId, fiscalYear: view.fiscalYear, revision: view.revision, basis: view.statementBasis, framework: view.framework, currency: view.currency, setStatus: view.setStatus,
            contentHash: view.contentHash, statements: view.statements, comparatives: view.comparatives, bridge: view.bridge, checks: view.checks, unmapped: view.unmapped, differences: view.differences,
        }, null, 2);
        const bytes = Buffer.from(text, 'utf8');
        const sha256 = sha256Hex(bytes);
        await logEvent(db, ctx, {
            action: 'ERP_STATEMENTS_DOWNLOADED', entityType: 'ErpStatementSet', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_statements_downloaded', bookId, fiscalYear: row.fiscalYear, revision: row.revision, setStatus: row.setStatus, fileKind: kind, contentHash: row.contentHash, sha256 },
        });
        return { bytes, sha256, contentHash: row.contentHash, fileName: `financial-statements-${row.fiscalYear}-r${row.revision}.${kind}`, contentType: kind === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8' };
    });
}
