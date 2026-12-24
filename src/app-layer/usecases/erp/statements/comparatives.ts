/**
 * The prior year as it was filed outside ERP (Inflect Business P18.3). A
 * person enters the figures of the filed statements, in lev or euro, another
 * approves them against the filed copy, and they stay as filed for good. The
 * statements convert them; nothing here does.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { minorAsText } from '@/lib/erp/ledger';
import { readFiledFigures, type FiledFigures, type StatedIn, type StatementCurrency } from '@/lib/erp/statements/comparatives';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial } from '../policy';
import { asJson, cleanTaxRef, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { YEAR_RECORD_REJECT_CODES, type YearRecordDecision } from './profiles';
import { cleanFiscalYear } from './source';
import { approvedAloneInTx, oneClosePersonAllowedInTx } from '../close/approver';

const comparativeSelect = {
    id: true, bookId: true, fiscalYear: true, revision: true, sourceCurrency: true, linesJson: true, evidenceReference: true, contentHash: true, comparativeStatus: true,
    preparedByUserId: true, decidedByUserId: true, approvedAlone: true, decidedAt: true, closedCode: true, commandHash: true, version: true, createdAt: true,
} as const satisfies Prisma.ErpStatementComparativeSelect;
type ComparativeRow = Prisma.ErpStatementComparativeGetPayload<{ select: typeof comparativeSelect }>;

export function statementComparativeView(row: ComparativeRow) {
    const { commandHash: _commandHash, linesJson, ...rest } = row;
    const figures = linesJson as unknown as FiledFigures;
    return { ...rest, statedIn: figures.statedIn, lines: figures.lines.map((l) => ({ line: l.line, amount: minorAsText(BigInt(l.minor)) })) };
}
export type ErpStatementComparativeView = ReturnType<typeof statementComparativeView>;

async function readComparativeInTx(db: PrismaTx, ctx: RequestContext, bookId: string, id: string): Promise<ComparativeRow> {
    if (!isErpRecordId(bookId) || !isErpRecordId(id)) throw notFound('Prior year figures not found.');
    const row = await db.erpStatementComparative.findFirst({ where: { id, bookId, tenantId: ctx.tenantId }, select: comparativeSelect });
    if (!row) throw notFound('Prior year figures not found.');
    return row;
}

function audit(event: string, c: ComparativeRow, more: Record<string, unknown> = {}): AuditEventDetails {
    return {
        category: 'custom', event, bookId: c.bookId, fiscalYear: c.fiscalYear, revision: c.revision, sourceCurrency: c.sourceCurrency,
        comparativeStatus: c.comparativeStatus, contentHash: c.contentHash, ...more,
    };
}

function filedFigures(statedIn: StatedIn, lines: readonly { readonly line: string; readonly amount: string }[]): FiledFigures {
    const read = readFiledFigures(statedIn, lines);
    if ('figures' in read) return read.figures;
    const details = { reason: 'ERP_STATEMENT_COMPARATIVE_INVALID', problem: read.problem, line: read.line };
    if (read.problem === 'NOT_BALANCED') throw badRequest('The filed balance sheet does not balance. Check the figures against the filed copy.', details);
    if (read.problem === 'RESULT_DIFFERS') throw badRequest('The filed result differs between the income statement and the balance sheet.', details);
    if (read.problem === 'CASH_DIFFERS') throw badRequest('The filed cash flow does not end in the cash of the balance sheet.', details);
    throw badRequest('A figure of the filed statements is not usable.', details);
}

export interface ProposeErpStatementComparativeInput {
    readonly commandId: string;
    /** The year the filed statements are for. */
    readonly fiscalYear: number;
    readonly currency: StatementCurrency;
    readonly statedIn: StatedIn;
    readonly lines: readonly { readonly line: string; readonly amount: string }[];
    readonly evidenceReference: string;
}

export async function proposeErpStatementComparative(ctx: RequestContext, bookId: string, input: ProposeErpStatementComparativeInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const fiscalYear = cleanFiscalYear(input.fiscalYear);
    const sourceCurrency = oneOf(input.currency, ['BGN', 'EUR'] as const, 'currency');
    // Statements are filed in the currency of their year: lev to 2025, euro from 2026.
    if ((sourceCurrency === 'BGN') !== (fiscalYear < 2026)) {
        throw badRequest('Statements were filed in lev up to 2025 and are in euro from 2026.', { reason: 'ERP_FIELD_INVALID', field: 'currency' });
    }
    const figures = filedFigures(oneOf(input.statedIn, ['EXACT', 'THOUSANDS'] as const, 'statedIn'), input.lines);
    const evidenceReference = cleanTaxRef(input.evidenceReference, 'evidenceReference');
    const commandHash = erpFingerprint({ by: ctx.userId, bookId, fiscalYear, sourceCurrency, figures, evidenceReference });
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const earlier = await db.erpStatementComparative.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: comparativeSelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...statementComparativeView(earlier), replayed: true };
        }
        const last = await db.erpStatementComparative.findFirst({ where: { tenantId: ctx.tenantId, bookId, fiscalYear }, orderBy: { revision: 'desc' }, select: { revision: true } });
        const revision = (last?.revision ?? 0) + 1;
        const row = await db.erpStatementComparative.create({
            data: {
                tenantId: ctx.tenantId, bookId, fiscalYear, revision, sourceCurrency, linesJson: asJson(figures), evidenceReference,
                contentHash: contentHashOf({ bookId, fiscalYear, revision, sourceCurrency, figures, evidenceReference }), preparedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: comparativeSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_STATEMENT_COMPARATIVE_PROPOSED', entityType: 'ErpStatementComparative', entityId: row.id,
            detailsJson: audit('erp_statement_comparative_proposed', row, { lineCount: figures.lines.length }),
        });
        return { ...statementComparativeView(row), replayed: false };
    });
}

async function supersedeApproved(db: PrismaTx, ctx: RequestContext, by: ComparativeRow): Promise<string | null> {
    const old = await db.erpStatementComparative.findFirst({
        where: { tenantId: ctx.tenantId, bookId: by.bookId, fiscalYear: by.fiscalYear, comparativeStatus: 'APPROVED' }, select: { id: true, version: true },
    });
    if (!old) return null;
    await db.erpStatementComparative.updateMany({
        where: { id: old.id, tenantId: ctx.tenantId, version: old.version }, data: { comparativeStatus: 'SUPERSEDED', closedCode: 'REPLACED', version: old.version + 1 },
    });
    return old.id;
}

export async function decideErpStatementComparative(ctx: RequestContext, bookId: string, comparativeId: string, input: YearRecordDecision, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpStatementComparative', comparativeId);
    const decision = oneOf(input.decision, ['APPROVE', 'REJECT'] as const, 'decision');
    const closedCode = input.decision === 'REJECT' ? oneOf(input.code, YEAR_RECORD_REJECT_CODES, 'code') : null;
    const comparativeStatus = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const outcome = await runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readComparativeInTx(db, ctx, bookId, comparativeId)).bookId);
        const row = await readComparativeInTx(db, ctx, bookId, comparativeId);
        if (row.comparativeStatus === comparativeStatus && row.version === input.expectedVersion + 1 && row.decidedByUserId === ctx.userId && row.closedCode === closedCode) {
            return { row, replayed: true };
        }
        const alone = await approvedAloneInTx(db, ctx, bookId, row.preparedByUserId);
        if (alone === null) return null;
        const approvedAlone = alone && decision === 'APPROVE';
        if (row.comparativeStatus !== 'PROPOSED') {
            throw new ConflictError('These prior year figures are already decided.', { reason: 'ERP_STATEMENT_COMPARATIVE_DECIDED', comparativeStatus: row.comparativeStatus });
        }
        if (row.version !== input.expectedVersion) throw erpStaleVersion('set of prior year figures', statementComparativeView(row));
        const supersededId = decision === 'APPROVE' ? await supersedeApproved(db, ctx, row) : null;
        await db.erpStatementComparative.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, version: row.version },
            data: { comparativeStatus, decidedByUserId: ctx.userId, approvedAlone, decidedAt: now, closedCode, version: row.version + 1 },
        });
        const next = await readComparativeInTx(db, ctx, bookId, comparativeId);
        await logEvent(db, ctx, {
            action: `ERP_STATEMENT_COMPARATIVE_${comparativeStatus}`, entityType: 'ErpStatementComparative', entityId: next.id,
            detailsJson: audit(`erp_statement_comparative_${comparativeStatus.toLowerCase()}`, next, { closedCode, supersededId, ...(decision === 'APPROVE' ? { approvedAlone } : {}) }),
        });
        return { row: next, replayed: false };
    });
    if (!outcome) {
        await recordErpDenial(ctx, 'ErpStatementComparative', comparativeId, 'ERP_STATEMENT_COMPARATIVE_SELF_APPROVAL');
        throw forbidden('Another person decides the prior year figures you entered.', { reason: 'ERP_STATEMENT_COMPARATIVE_SELF_APPROVAL' });
    }
    return { ...statementComparativeView(outcome.row), replayed: outcome.replayed };
}

export async function listErpStatementComparatives(ctx: RequestContext, bookId: string, query: { readonly fiscalYear?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const rows = await db.erpStatementComparative.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(query.fiscalYear !== undefined ? { fiscalYear: cleanFiscalYear(query.fiscalYear) } : {}) },
            select: comparativeSelect, orderBy: [{ fiscalYear: 'desc' }, { revision: 'desc' }], take: 51,
        });
        const decides = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
        const onePerson = await oneClosePersonAllowedInTx(db, ctx, bookId);
        return {
            items: rows.slice(0, 50).map((r) => ({ ...statementComparativeView(r), can: { decide: decides && r.comparativeStatus === 'PROPOSED' && (onePerson || r.preparedByUserId !== ctx.userId) } })),
            truncated: rows.length > 50, onePersonAllowed: onePerson, can: { propose: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
        };
    });
}
