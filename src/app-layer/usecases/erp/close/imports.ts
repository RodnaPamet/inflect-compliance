/**
 * Balances a system outside ERP states for a month (Inflect Business P18.2):
 * the bank, payroll or stock. One person sends them, another approves them,
 * and a newer revision sets the earlier one aside. Whatever the outside
 * system says it still has to deliver holds the month's lock. Nothing here
 * calls a bank, a payroll or a stock system.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_CLOSE_PENDING_CODES } from '@/lib/erp/close/codes';
import { ERP_EXTERNAL_CLOSE_SOURCES } from '@/lib/erp/close/contract';
import { parseBalanceMinor } from '@/lib/erp/close/codes';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { minorAsText, normaliseAccountCode } from '@/lib/erp/ledger';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, isErpRecordId, recordErpDenial } from '../policy';
import { asJson, cleanPeriodCode, cleanTaxRef, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { CLOSE_TX, refreshCloseRunInTx } from './items';
import { readConnectedBanksInTx } from './sources/bank';
import type { ImportedBalance, ImportedPendingItem } from './sources/external';
import { monthHasPayRunInTx } from './sources/payroll';
import { assertStockIsStatedInTx } from './stock-costed';
import { assertVersion, commandReused, workingRunOfPeriodInTx } from './support';
import { approvedAloneInTx } from './approver';

/** Bounds of one import. */
const BALANCES_MAX = 100;
const PENDING_MAX = 200;
const SHA256 = /^[a-f0-9]{64}$/;

/** Why a reviewer sends an import back. */
export const ERP_CLOSE_IMPORT_REJECTION_CODES = ['WRONG_FIGURES', 'WRONG_MONTH', 'EVIDENCE_MISSING'] as const;

const importSelect = {
    id: true, bookId: true, periodCode: true, sourceCode: true, revision: true, currency: true, balancesJson: true, pendingJson: true, pendingCount: true,
    evidenceReference: true, evidenceSha256: true, contentHash: true, importStatus: true, preparedByUserId: true, decidedByUserId: true, approvedAlone: true, decidedAt: true,
    closedCode: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpCloseImportSelect;
type ImportRow = Prisma.ErpCloseImportGetPayload<{ select: typeof importSelect }>;

function importView(row: ImportRow) {
    const { balancesJson, pendingJson, commandHash: _hash, ...rest } = row;
    return {
        ...rest,
        balances: (balancesJson as unknown as ImportedBalance[]).map((b) => ({ ...b, balance: minorAsText(BigInt(b.balanceMinor)) })),
        pending: pendingJson as unknown as ImportedPendingItem[],
    };
}

function importAudit(event: string, row: ImportRow, more: Record<string, unknown> = {}): AuditEventDetails {
    return { category: 'custom', event, bookId: row.bookId, periodCode: row.periodCode, sourceCode: row.sourceCode, revision: row.revision, contentHash: row.contentHash, ...more };
}

export interface CloseImportInput {
    bookId: string;
    periodCode: string;
    sourceCode: string;
    /** The day the balances were read as of: the month's last day. */
    asOfDay: string;
    /** Signed decimal text in the month's currency, a debit positive. */
    balances: ReadonlyArray<{ accountCode: string; balance: string }>;
    pending: ReadonlyArray<{ pendingCode: string; reference: string }>;
    evidenceReference: string;
    evidenceSha256?: string;
    commandId: string;
}

function cleanBalances(balances: CloseImportInput['balances']): ImportedBalance[] {
    if (!Array.isArray(balances) || balances.length < 1 || balances.length > BALANCES_MAX) {
        throw badRequest('State between 1 and 100 balances.', { reason: 'ERP_FIELD_INVALID', field: 'balances' });
    }
    const out = balances.map((b) => {
        const accountCode = normaliseAccountCode(b.accountCode);
        const minor = parseBalanceMinor(b.balance);
        if (!accountCode) throw badRequest('Name the account of each balance by its code.', { reason: 'ERP_FIELD_INVALID', field: 'accountCode' });
        if (minor === null) throw badRequest('Write a balance as a number with up to two decimals.', { reason: 'ERP_AMOUNT_INVALID', field: 'balance' });
        return { accountCode, balanceMinor: minor.toString() };
    }).sort((a, b) => (a.accountCode < b.accountCode ? -1 : 1));
    if (new Set(out.map((b) => b.accountCode)).size !== out.length) throw badRequest('State each account once.', { reason: 'ERP_FIELD_INVALID', field: 'balances' });
    return out;
}

function cleanPending(pending: CloseImportInput['pending']): ImportedPendingItem[] {
    if (!Array.isArray(pending) || pending.length > PENDING_MAX) throw badRequest('Name at most 200 pending items.', { reason: 'ERP_FIELD_INVALID', field: 'pending' });
    return pending.map((p) => ({ pendingCode: oneOf(p.pendingCode, ERP_CLOSE_PENDING_CODES, 'pendingCode'), reference: cleanTaxRef(p.reference, 'reference') }));
}

/** The import may name only control accounts of its own source. */
async function assertAccountsOfSource(db: PrismaTx, ctx: RequestContext, bookId: string, sourceCode: string, balances: readonly ImportedBalance[]): Promise<void> {
    const codes = balances.map((b) => b.accountCode);
    const known = await db.erpAccount.findMany({
        where: { tenantId: ctx.tenantId, bookId, code: { in: codes }, controlKind: sourceCode as 'BANK' }, select: { code: true }, take: BALANCES_MAX,
    });
    const found = new Set(known.map((a) => a.code));
    const missing = codes.filter((c) => !found.has(c));
    if (missing.length > 0) {
        throw badRequest('These accounts are not control accounts of this source.', { reason: 'ERP_CLOSE_IMPORT_ACCOUNT', accountCodes: missing.slice(0, 20) });
    }
}

/** A bank account whose statements are in ERP is read from them, so nobody states its balance. */
async function assertNotReconciled(
    db: PrismaTx, ctx: RequestContext, bookId: string, period: { readonly endsOn: Date; readonly currency: string }, balances: readonly ImportedBalance[],
): Promise<void> {
    const { banks } = await readConnectedBanksInTx(db, { tenantId: ctx.tenantId, bookId, endsOn: period.endsOn, currency: period.currency });
    const connected = new Set(banks.map((b) => b.accountCode));
    const accountCodes = balances.map((b) => b.accountCode).filter((c) => connected.has(c));
    if (accountCodes.length > 0) {
        throw new ConflictError('The close reads these accounts from their bank statements. Leave them out.', { reason: 'ERP_CLOSE_IMPORT_RECONCILED', accountCodes });
    }
}

/** A month with a pay run in ERP is read from its runs, so nobody states or approves a payroll balance beside them. */
async function assertStatedOutside(
    db: PrismaTx, ctx: RequestContext, bookId: string, periodCode: string, sourceCode: string, period: { startsOn: Date; endsOn: Date },
): Promise<void> {
    if (sourceCode === 'PAYROLL' && (await monthHasPayRunInTx(db, { tenantId: ctx.tenantId, bookId, periodCode, startsOn: period.startsOn, endsOn: period.endsOn }))) {
        throw new ConflictError('ERP runs the payroll of this month, so its balance is read from the pay runs.', { reason: 'ERP_CLOSE_PAYROLL_IN_ERP' });
    }
}

/** State the outside balances of a month. An earlier revision still waiting for review is replaced. */
export async function importErpCloseBalances(ctx: RequestContext, input: CloseImportInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCloseImport', input.bookId);
    const commandId = assertErpCommandId(input.commandId);
    const periodCode = cleanPeriodCode(input.periodCode);
    const sourceCode = oneOf(input.sourceCode, ERP_EXTERNAL_CLOSE_SOURCES, 'sourceCode');
    const balances = cleanBalances(input.balances);
    const pending = cleanPending(input.pending);
    const evidenceReference = cleanTaxRef(input.evidenceReference, 'evidenceReference');
    if (input.evidenceSha256 !== undefined && !SHA256.test(input.evidenceSha256)) throw badRequest('A SHA-256 is 64 hexadecimal characters.', { reason: 'ERP_FIELD_INVALID', field: 'evidenceSha256' });
    const contentHash = contentHashOf({ sourceCode, periodCode, asOfDay: input.asOfDay, balances, pending, evidenceReference, evidenceSha256: input.evidenceSha256 ?? null });
    const commandHash = erpFingerprint({ bookId: input.bookId, contentHash, by: ctx.userId });
    const result = await runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const before = await db.erpCloseImport.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: importSelect });
        if (before) {
            if (before.commandHash !== commandHash) commandReused();
            return { ...importView(before), replayed: true };
        }
        const period = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, periodCode }, select: { status: true, startsOn: true, endsOn: true, currency: true } });
        if (!period) throw notFound('Period not found.');
        if (period.status !== 'OPEN') throw new ConflictError('This period is closed.', { reason: 'ERP_PERIOD_CLOSED' });
        if (input.asOfDay !== dateAsDay(period.endsOn)) {
            throw badRequest('The balances are read as of the last day of the month.', { reason: 'ERP_CLOSE_IMPORT_DAY', asOfDay: dateAsDay(period.endsOn) });
        }
        await assertStatedOutside(db, ctx, book.id, periodCode, sourceCode, period);
        await assertStockIsStatedInTx(db, ctx.tenantId, book.id, sourceCode, dateAsDay(period.endsOn));
        await assertAccountsOfSource(db, ctx, book.id, sourceCode, balances);
        if (sourceCode === 'BANK') await assertNotReconciled(db, ctx, book.id, period, balances);
        const last = await db.erpCloseImport.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, periodCode, sourceCode }, orderBy: { revision: 'desc' }, select: { id: true, revision: true, importStatus: true, version: true },
        });
        const now = new Date();
        if (last?.importStatus === 'PENDING_REVIEW') {
            await db.erpCloseImport.update({
                where: { id: last.id }, data: { importStatus: 'REJECTED', closedCode: 'REPLACED', decidedByUserId: ctx.userId, decidedAt: now, version: last.version + 1 },
            });
        }
        const row = await db.erpCloseImport.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, periodCode, sourceCode, revision: (last?.revision ?? 0) + 1, currency: period.currency,
                balancesJson: asJson(balances), pendingJson: asJson(pending), pendingCount: pending.length, evidenceReference, evidenceSha256: input.evidenceSha256 ?? null,
                contentHash, preparedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: importSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_CLOSE_IMPORT_PREPARED', entityType: 'ErpCloseImport', entityId: row.id,
            detailsJson: importAudit('erp_close_import_prepared', row, { pendingCount: row.pendingCount }),
        });
        const run = await workingRunOfPeriodInTx(db, ctx, book.id, periodCode);
        if (run) await refreshCloseRunInTx(db, ctx, run, now);
        return { ...importView(row), replayed: false };
    }, CLOSE_TX);
    await moduleTasksChanged(ctx);
    return result;
}

/** Approve an import, or send it back. The preparer never approves their own. */
export async function decideErpCloseImport(
    ctx: RequestContext, bookId: string, importId: string, input: { decision: 'APPROVE' | 'REJECT'; rejectionCode?: string; expectedVersion: number },
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCloseImport', importId);
    const expectedVersion = assertVersion(input.expectedVersion);
    const approve = oneOf(input.decision, ['APPROVE', 'REJECT'] as const, 'decision') === 'APPROVE';
    const closedCode = approve ? null : oneOf(input.rejectionCode, ERP_CLOSE_IMPORT_REJECTION_CODES, 'rejectionCode');
    const target = approve ? 'APPROVED' : 'REJECTED';
    const outcome = await runInTenantContext(ctx, async (db) => {
        const read = async () => {
            const row = isErpRecordId(importId) && isErpRecordId(bookId)
                ? await db.erpCloseImport.findFirst({ where: { id: importId, bookId, tenantId: ctx.tenantId }, select: importSelect })
                : null;
            if (!row) throw notFound('Import not found.');
            return row;
        };
        await read();
        await lockTaxBook(db, bookId);
        const row = await read();
        if (row.importStatus === target && row.version === expectedVersion + 1 && row.decidedByUserId === ctx.userId) return { ...importView(row), replayed: true };
        if (row.importStatus !== 'PENDING_REVIEW') throw new ConflictError('This import was already decided.', { reason: 'ERP_CLOSE_IMPORT_STATE', importStatus: row.importStatus });
        if (row.version !== expectedVersion) throw erpStaleVersion('close import', importView(row));
        const approvedAlone = approve ? await approvedAloneInTx(db, ctx, bookId, row.preparedByUserId) : false;
        if (approvedAlone === null) return { selfApproval: true as const };
        const period = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId, periodCode: row.periodCode }, select: { status: true, startsOn: true, endsOn: true } });
        if (approve && period?.status !== 'OPEN') throw new ConflictError('This period is closed.', { reason: 'ERP_PERIOD_CLOSED' });
        if (approve && period) await assertStatedOutside(db, ctx, bookId, row.periodCode, row.sourceCode, period);
        if (approve && period) await assertStockIsStatedInTx(db, ctx.tenantId, bookId, row.sourceCode, dateAsDay(period.endsOn));
        const now = new Date();
        if (approve) {
            const earlier = await db.erpCloseImport.findFirst({
                where: { tenantId: ctx.tenantId, bookId, periodCode: row.periodCode, sourceCode: row.sourceCode, importStatus: 'APPROVED' }, select: { id: true, version: true },
            });
            if (earlier) {
                await db.erpCloseImport.update({ where: { id: earlier.id }, data: { importStatus: 'SUPERSEDED', closedCode: 'NEWER_REVISION', version: earlier.version + 1 } });
            }
        }
        const decided = await db.erpCloseImport.update({
            where: { id: row.id }, data: { importStatus: target, closedCode, decidedByUserId: ctx.userId, approvedAlone, decidedAt: now, version: row.version + 1 }, select: importSelect,
        });
        await logEvent(db, ctx, {
            action: approve ? 'ERP_CLOSE_IMPORT_APPROVED' : 'ERP_CLOSE_IMPORT_REJECTED', entityType: 'ErpCloseImport', entityId: row.id,
            detailsJson: importAudit(approve ? 'erp_close_import_approved' : 'erp_close_import_rejected', decided, { closedCode, ...(approve ? { approvedAlone } : {}) }),
        });
        const run = await workingRunOfPeriodInTx(db, ctx, bookId, row.periodCode);
        if (run) await refreshCloseRunInTx(db, ctx, run, now);
        return { ...importView(decided), replayed: false };
    }, CLOSE_TX);
    if ('selfApproval' in outcome) {
        await recordErpDenial(ctx, 'ErpCloseImport', importId, 'ERP_CLOSE_IMPORT_SELF_APPROVAL');
        throw forbidden('Somebody other than the person who prepared these balances approves them.', { reason: 'ERP_CLOSE_IMPORT_SELF_APPROVAL' });
    }
    await moduleTasksChanged(ctx);
    return outcome;
}

export async function listErpCloseImports(ctx: RequestContext, bookId: string, query: { periodCode?: string; sourceCode?: string; limit?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpCloseImport', bookId);
    const periodCode = query.periodCode === undefined ? undefined : cleanPeriodCode(query.periodCode);
    const sourceCode = query.sourceCode === undefined ? undefined : oneOf(query.sourceCode, ERP_EXTERNAL_CLOSE_SOURCES, 'sourceCode');
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const take = erpPageSize(query.limit);
        const rows = await db.erpCloseImport.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(periodCode ? { periodCode } : {}), ...(sourceCode ? { sourceCode } : {}) },
            orderBy: [{ periodCode: 'desc' }, { sourceCode: 'asc' }, { revision: 'desc' }], take: take + 1, select: importSelect,
        });
        return { imports: rows.slice(0, take).map(importView), truncated: rows.length > take };
    }, CLOSE_TX);
}
