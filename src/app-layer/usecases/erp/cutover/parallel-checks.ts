/**
 * Comparing one area of a parallel month (Inflect Business P27.2).
 *
 * ERP's side is always read from its live records, never typed, and an area
 * whose records are not finished answers what is missing, never a zero. The
 * former system's side is typed or pasted by a person, with where it came from.
 * A check is never edited: other figures are a new revision, and the same ones
 * again are the revision that is there.
 *
 * PAY. A payroll check reads both sides, compares them and forgets the
 * figures. What is kept is how many lines were compared, which of them differ,
 * and keyed digests: with so few people behind them, a plain hash of the
 * amounts could be guessed back.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import {
    compareParallel, hasNoDocuments, inOrder, isPayrollCheck, isRounding, isSecondPayrollCheck, PARALLEL_CAUSES, PARALLEL_CHECK_KINDS, PARALLEL_VAT_BOXES, parallelLineCodes,
    readFormerSide, type FormerRefusal, type ParallelCheckKind, type ParallelLine,
} from '@/lib/erp/cutover/parallel';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { reconcileAccount } from '../bank-reconciliation';
import { readCloseScopeInTx, type CloseScope } from '../close/scope';
import { readProvisionalCloseInTx } from '../close/snapshot';
import { assertVersion } from '../close/support';
import { stockAccountsInTx, stockIsLiveOn, stockIsNotCosted } from '../costing/month-stock';
import { recordPayRead } from '../hr/payroll/run-records';
import { assertPayrollView } from '../hr/policy';
import { assertErpBankPerson, assertErpPerson, erpStaleVersion, isErpRecordId } from '../policy';
import { asJson, cleanTaxRef, FROZEN_PACKAGE_STATUSES, oneOf } from '../tax-support';
import {
    assertParallelOpen, latestParallelChecksInTx, lockParallelRunInTx, PARALLEL_CHECKS_MAX, parallelAudit, parallelScopeInTx, parallelVarianceSelect, readParallelRunInTx,
    type LatestParallelCheck, type ParallelRunRow,
} from './parallel-runs';

// ─── ERP's side ───────────────────────────────────────────────────────────

/** What an area still misses before it can be compared. */
export type ParallelWaitCode =
    | 'PAY_RUN_NOT_APPROVED' | 'PAY_CORRECTION_NOT_APPROVED' | 'STOCK_NOT_LIVE' | 'STOCK_NOT_COSTED' | 'OTHER_CURRENCY_MOVED' | 'VAT_NOT_APPROVED'
    | 'BANK_ACCOUNT_MISSING' | 'BANK_STATEMENT_MISSING' | 'BANK_NOT_RECONCILED' | 'MONTH_NOT_LOCKED';

export interface ParallelErpSide {
    readonly lines: ParallelLine[];
    /** The records it was read from: ids, numbers and hashes. */
    readonly sources: Record<string, unknown>;
    readonly payRunId?: string;
}
type ErpSide = ParallelErpSide | { readonly waits: ParallelWaitCode; readonly refs?: string[] };

const line = (lineCode: string, amount: bigint | number): ParallelLine => ({ lineCode, amount: BigInt(amount).toString() });

interface DocumentGroup {
    readonly document: string;
    readonly currency: string;
    readonly _count: { readonly _all: number };
    readonly _sum: { readonly netMinor: number | null; readonly vatMinor: number | null; readonly grossMinor: number | null };
}

/** Counts and totals per document kind, those in another currency under their own lines. */
function documentLines(kind: 'SALES' | 'PURCHASES', currency: string, groups: readonly DocumentGroup[], more: ReadonlyMap<string, number> = new Map()): ParallelLine[] {
    const amounts = new Map<string, bigint>(parallelLineCodes(kind).map((c) => [c, BigInt(more.get(c) ?? 0)]));
    for (const g of groups) {
        const at = `${g.currency === currency ? '' : `${g.currency}.`}${g.document}`;
        amounts.set(`${at}.COUNT`, BigInt(g._count._all));
        amounts.set(`${at}.NET`, BigInt(g._sum.netMinor ?? 0));
        amounts.set(`${at}.VAT`, BigInt(g._sum.vatMinor ?? 0));
        amounts.set(`${at}.GROSS`, BigInt(g._sum.grossMinor ?? 0));
    }
    return [...amounts].map(([code, amount]) => line(code, amount));
}

async function salesSide(db: PrismaTx, s: CloseScope): Promise<ErpSide> {
    const month = { tenantId: s.tenantId, bookId: s.bookId, taxPointDay: { gte: s.startsOn, lte: s.endsOn } };
    const groups = await db.erpSalesDocument.groupBy({
        by: ['kind', 'currency'], where: { ...month, status: 'ISSUED' }, _count: { _all: true }, _sum: { netMinor: true, vatMinor: true, grossMinor: true }, orderBy: [{ kind: 'asc' }, { currency: 'asc' }],
    });
    const voided = await db.erpSalesDocument.count({ where: { ...month, status: 'VOIDED' } });
    return { lines: documentLines('SALES', s.currency, groups.map((g) => ({ ...g, document: g.kind })), new Map([['VOIDED.COUNT', voided]])), sources: {} };
}

async function purchasesSide(db: PrismaTx, s: CloseScope): Promise<ErpSide> {
    const groups = await db.erpSupplierBill.groupBy({
        by: ['currency'], where: { tenantId: s.tenantId, bookId: s.bookId, status: 'APPROVED', documentDay: { gte: s.startsOn, lte: s.endsOn } },
        _count: { _all: true }, _sum: { netMinor: true, vatMinor: true, grossMinor: true }, orderBy: { currency: 'asc' },
    });
    return { lines: documentLines('PURCHASES', s.currency, groups.map((g) => ({ ...g, currency: g.currency ?? s.currency, document: 'BILL' })), new Map()), sources: {} };
}

/** An approved pay run: the named one, or the month's newest of the kind the check is about. */
async function payrollSide(db: PrismaTx, s: CloseScope, kind: ParallelCheckKind, payRunId: string | null): Promise<ErpSide> {
    const runKind = kind === 'PAYROLL_CORRECTION' ? 'DELTA' as const : 'REGULAR' as const;
    const run = await db.erpPayRun.findFirst({
        where: { tenantId: s.tenantId, bookId: s.bookId, runKind, runStatus: 'APPROVED', ...(payRunId ? { id: payRunId } : { periodCode: s.periodCode }) }, orderBy: { sequence: 'desc' },
        select: { id: true, peopleCount: true, isolatedCount: true, obligations: { select: { liability: true, amountMinor: true }, orderBy: { liability: 'asc' }, take: 20 } },
    });
    if (!run) return { waits: runKind === 'DELTA' ? 'PAY_CORRECTION_NOT_APPROVED' : 'PAY_RUN_NOT_APPROVED' };
    // Approval writes every liability, the zero ones too.
    if (run.obligations.length === 0) throw internal('An approved pay run holds no liabilities.');
    return { payRunId: run.id, lines: [line('PEOPLE.COUNT', run.peopleCount - run.isolatedCount), ...run.obligations.map((o) => line(o.liability, o.amountMinor))], sources: {} };
}

async function stockSide(db: PrismaTx, s: CloseScope): Promise<ErpSide> {
    if (!(await stockIsLiveOn(db, s.tenantId, s.bookId, s.endDay))) return { waits: 'STOCK_NOT_LIVE' };
    if (await stockIsNotCosted(db, s.tenantId, s.bookId, s.endDay)) return { waits: 'STOCK_NOT_COSTED' };
    const byCode = new Map<string, bigint>();
    for (const a of await stockAccountsInTx(db, s.tenantId, s.bookId, s.endDay)) byCode.set(a.accountCode, (byCode.get(a.accountCode) ?? BigInt(0)) + a.valueMinor);
    return { lines: [...byCode].map(([code, value]) => line(code, value)), sources: {} };
}

function trialBalanceSide(s: CloseScope): ErpSide {
    const other = s.ledger.filter((l) => l.currency !== s.currency && (l.monthDebitMinor !== BigInt(0) || l.monthCreditMinor !== BigInt(0)));
    if (other.length > 0) return { waits: 'OTHER_CURRENCY_MOVED', refs: [...new Set(other.map((l) => l.currency))] };
    const own = s.ledger.filter((l) => l.currency === s.currency);
    const sum = (of: (l: (typeof own)[number]) => bigint) => own.reduce((total, l) => total + of(l), BigInt(0));
    return {
        lines: [line('TURNOVER.DEBIT', sum((l) => l.monthDebitMinor)), line('TURNOVER.CREDIT', sum((l) => l.monthCreditMinor)), ...own.map((l) => line(l.accountCode, l.debitMinor - l.creditMinor))],
        sources: {},
    };
}

async function vatSide(db: PrismaTx, s: CloseScope): Promise<ErpSide> {
    const p = await db.erpTaxPackage.findFirst({
        where: { tenantId: s.tenantId, bookId: s.bookId, periodCode: s.periodCode, taxService: 'VAT_RETURN', packageStatus: { in: [...FROZEN_PACKAGE_STATUSES] } }, orderBy: { revision: 'desc' },
        select: { id: true, revision: true, manifestHash: true, boxesJson: true },
    });
    if (!p) return { waits: 'VAT_NOT_APPROVED' };
    const boxes = p.boxesJson as Record<string, unknown>;
    const whole = (key: string): number => {
        const v = boxes[key];
        if (!Number.isSafeInteger(v)) throw internal('An approved VAT return does not hold every box.');
        return v as number;
    };
    return {
        lines: [...PARALLEL_VAT_BOXES.map((b) => line(`BOX.${b}`, whole(b))), line('COEFFICIENT.BP', whole('coefficientBp'))],
        sources: { packageId: p.id, revision: p.revision, manifestHash: p.manifestHash },
    };
}

/** The ledger's balance of each live bank account, taken only where the bank's own statement to the month's last day explains it. */
async function bankSide(db: PrismaTx, ctx: RequestContext, s: CloseScope): Promise<ErpSide> {
    const accounts = await db.erpBankAccount.findMany({
        where: { tenantId: s.tenantId, bookId: s.bookId, accountStatus: 'ACTIVE' }, orderBy: { id: 'asc' }, take: 50,
        select: { id: true, bookId: true, accountLabel: true, identifierKind: true, bankIdentifierTail: true, currency: true, ledgerAccountId: true, accountStatus: true, closedAt: true, closedByUserId: true, version: true, createdAt: true },
    });
    if (accounts.length === 0) return { waits: 'BANK_ACCOUNT_MISSING' };
    const codes = new Map((await db.erpAccount.findMany({ where: { tenantId: s.tenantId, id: { in: accounts.map((a) => a.ledgerAccountId) } }, select: { id: true, code: true }, take: accounts.length })).map((a) => [a.id, a.code]));
    const statements = await db.erpBankStatement.findMany({
        where: { tenantId: s.tenantId, bankAccountId: { in: accounts.map((a) => a.id) }, periodTo: s.endsOn }, orderBy: [{ bankAccountId: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }], distinct: ['bankAccountId'],
        select: { id: true, bankAccountId: true }, take: accounts.length,
    });
    const statementOf = new Map(statements.map((x) => [x.bankAccountId, x.id]));
    const codeOf = (a: (typeof accounts)[number]) => codes.get(a.ledgerAccountId) ?? '';
    const without = accounts.filter((a) => !statementOf.has(a.id));
    if (without.length > 0) return { waits: 'BANK_STATEMENT_MISSING', refs: without.map(codeOf) };
    const read = [];
    for (const a of accounts) { // guardrail-allow: n+1 — a few sums per live bank account; a book keeps at most 50.
        read.push({ code: codeOf(a), x: await reconcileAccount(db, ctx, a, { statementId: statementOf.get(a.id) }, false) });
    }
    const open = read.filter(({ x }) => (x.r.state !== 'RECONCILED' && x.r.state !== 'RECONCILED_WITH_ITEMS') || x.gaps.length > 0);
    if (open.length > 0) return { waits: 'BANK_NOT_RECONCILED', refs: open.map((o) => o.code) };
    return {
        lines: read.map(({ code, x }) => line(code, x.ledger.ledgerMinor)),
        sources: { statements: read.map(({ code, x }) => ({ accountCode: code, statementId: x.statement?.id ?? null, outstandingCount: x.outstandingCount })) },
    };
}

async function closeSide(db: PrismaTx, s: CloseScope): Promise<ErpSide> {
    const close = await readProvisionalCloseInTx(db, s.tenantId, s.bookId, s.periodCode);
    if (close?.closeStatus !== 'LOCKED') return { waits: 'MONTH_NOT_LOCKED' };
    const nets = close.frozen.trialBalance.filter((t) => t.currency === close.frozen.currency).map((t) => BigInt(t.debitMinor) - BigInt(t.creditMinor));
    const side = (sign: bigint) => nets.reduce((sum, n) => (n * sign > BigInt(0) ? sum + n * sign : sum), BigInt(0));
    return {
        lines: [line('CLOSING.DEBIT', side(BigInt(1))), line('CLOSING.CREDIT', side(BigInt(-1))), line('RESULT_BEFORE_TAX', BigInt(close.frozen.resultBeforeTaxMinor))],
        sources: { closeRunId: close.runId, frozenHash: close.frozenHash },
    };
}

/** ERP's figures of an area of the month as its records stand now, or what they wait for. */
export async function readParallelErpSideInTx(db: PrismaTx, ctx: RequestContext, scope: CloseScope, kind: ParallelCheckKind, payRunId: string | null = null): Promise<ErpSide> {
    switch (kind) {
        case 'SALES': return salesSide(db, scope);
        case 'PURCHASES': return purchasesSide(db, scope);
        case 'PAYROLL': case 'PAYROLL_SECOND': case 'PAYROLL_CORRECTION': return payrollSide(db, scope, kind, payRunId);
        case 'STOCK': return stockSide(db, scope);
        case 'TRIAL_BALANCE': return trialBalanceSide(scope);
        case 'VAT': return vatSide(db, scope);
        case 'BANK': return bankSide(db, ctx, scope);
        case 'CLOSE': return closeSide(db, scope);
    }
}

/** The digest a sign-off compares ERP's side with; keyed for pay. */
export function parallelSideDigest(kind: ParallelCheckKind, side: ParallelErpSide): string {
    const content = { kind, lines: inOrder(side.lines), sources: side.sources, payRunId: side.payRunId ?? null };
    return isPayrollCheck(kind) ? keyedChangeDigest('erp-parallel-payroll/1', canonicalJson(content)) : contentHashOf(content);
}

// ─── Recording ────────────────────────────────────────────────────────────

const FORMER_REFUSAL: Record<Exclude<FormerRefusal, 'NOT_NONE'>, { reason: string; sentence: string }> = {
    NONE: { reason: 'ERP_PARALLEL_NO_FORMER_FIGURES', sentence: 'Give the former system\'s figures. Without them nothing is compared.' },
    ALL_ZERO: { reason: 'ERP_PARALLEL_NO_FORMER_FIGURES', sentence: 'Every figure of the former system is zero, so nothing is compared.' },
    LINE_MISSING: { reason: 'ERP_PARALLEL_LINE_MISSING', sentence: 'State every line of this check, a zero too.' },
    LINE_UNKNOWN: { reason: 'ERP_PARALLEL_LINE_UNKNOWN', sentence: 'One of these lines is not part of this check.' },
    LINE_TWICE: { reason: 'ERP_PARALLEL_LINE_TWICE', sentence: 'A line is stated once.' },
    FIGURE_INVALID: { reason: 'ERP_PARALLEL_FIGURE_INVALID', sentence: 'An amount is plain decimal text with at most two decimals, and a count is a whole number.' },
    TOO_MANY: { reason: 'ERP_PARALLEL_TOO_MANY_LINES', sentence: 'This is more lines than one check compares.' },
};

export interface RecordParallelCheckInput {
    readonly checkKind: ParallelCheckKind;
    /** `{ lineCode, figure }`: decimal text for money, a whole number for a count. */
    readonly former: ReadonlyArray<{ readonly lineCode: string; readonly figure: string }>;
    /** Where the former system's figures are kept. */
    readonly evidenceReference: string;
    /** Sales or purchases only: the former system had none in the month. ERP must have none either. */
    readonly statedNone?: boolean;
    /** For a payroll check about another pay run than the month's own. */
    readonly payRunId?: string;
}

function checkReceipt(c: LatestParallelCheck, replayed: boolean) {
    const compared = c.erpFiguresJson as { linesCompared?: number };
    return {
        id: c.id, checkKind: c.checkKind as ParallelCheckKind, revision: c.revision, checkResult: c.checkResult, linesCompared: compared.linesCompared ?? 0, contentHash: c.contentHash, variances: c.variances, replayed,
    };
}
export type ErpParallelCheckReceipt = ReturnType<typeof checkReceipt>;

/** Compare an area of the month and keep what was found. */
export async function recordErpParallelCheck(ctx: RequestContext, runId: string, input: RecordParallelCheckInput): Promise<ErpParallelCheckReceipt> {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpParallelRun', runId);
    const kind = oneOf(input.checkKind, PARALLEL_CHECK_KINDS, 'checkKind');
    const payroll = isPayrollCheck(kind);
    if (payroll) await assertPayrollView(ctx, 'ErpParallelRun', runId);
    if (kind === 'BANK') await assertErpBankPerson(ctx, 'accounting_manage', 'ErpParallelRun', runId);
    const evidenceReference = cleanTaxRef(input.evidenceReference, 'evidenceReference');
    if (input.payRunId !== undefined && ((kind !== 'PAYROLL_SECOND' && kind !== 'PAYROLL_CORRECTION') || !isErpRecordId(input.payRunId))) {
        throw badRequest('Only the second payroll check and the correction name a pay run.', { reason: 'ERP_FIELD_INVALID', field: 'payRunId' });
    }
    const former = readFormerSide(kind, input.former, input.statedNone === true);
    if ('refused' in former) {
        if (former.refused === 'NOT_NONE') throw badRequest('Only sales or purchases can be stated as none, and then every figure is zero.', { reason: 'ERP_PARALLEL_NOT_NONE' });
        const { reason, sentence } = FORMER_REFUSAL[former.refused];
        throw badRequest(sentence, { reason, ...(former.lineCodes ? { lineCodes: former.lineCodes.slice(0, 50) } : {}) });
    }

    return runInTenantContext(ctx, async (db) => {
        const run = await lockParallelRunInTx(db, ctx, runId);
        assertParallelOpen(run);
        if (!(await parallelScopeInTx(db, ctx.tenantId, run)).includes(kind)) {
            throw new ConflictError('This book has nothing of this area in the month.', { reason: 'ERP_PARALLEL_NOT_IN_SCOPE', checkKind: kind });
        }
        const erp = await readParallelErpSideInTx(db, ctx, await readCloseScopeInTx(db, ctx.tenantId, run.bookId, run.periodCode), kind, input.payRunId ?? null);
        if ('waits' in erp) {
            throw new ConflictError('ERP is not finished with this area of the month, so it cannot be compared yet.', { reason: 'ERP_PARALLEL_ERP_NOT_READY', checkKind: kind, waits: erp.waits, ...(erp.refs ? { refs: erp.refs.slice(0, 20) } : {}) });
        }
        if (input.statedNone && !hasNoDocuments(erp.lines)) {
            throw new ConflictError('ERP has documents of this area in the month, so it was not empty. Enter the former system\'s figures.', { reason: 'ERP_PARALLEL_ERP_NOT_NONE', checkKind: kind });
        }
        const latest = await latestParallelChecksInTx(db, ctx.tenantId, run.id);
        if (kind === 'PAYROLL_SECOND') assertSecondCheck(ctx, latest, erp);

        const digest = parallelSideDigest(kind, erp);
        const stated = { kind, former: former.lines, erp: digest, evidenceReference };
        const contentHash = payroll ? keyedChangeDigest('erp-parallel-payroll/1', canonicalJson(stated)) : contentHashOf(stated);
        const before = latest.find((c) => c.checkKind === kind);
        // Who checked is part of a payroll check, because the second one may be the same run read by somebody else.
        if (before?.contentHash === contentHash && (!payroll || before.recordedByUserId === ctx.userId)) return checkReceipt(before, true);
        const revision = (before?.revision ?? 0) + 1;
        if (revision > Math.floor(PARALLEL_CHECKS_MAX / PARALLEL_CHECK_KINDS.length)) throw new ConflictError('This check was recorded too often. Give the month up and start again.', { reason: 'ERP_PARALLEL_TOO_MANY_CHECKS' });

        const found = compareParallel(kind, former.lines, erp.lines);
        if (payroll && erp.payRunId) await recordPayRead(db, ctx, 'ErpPayRun', erp.payRunId);
        const counts = { linesCompared: found.linesCompared, linesDiffering: found.differences.length };
        const check = await db.erpParallelCheck.create({
            data: {
                tenantId: ctx.tenantId, runId: run.id, bookId: run.bookId, checkKind: kind, revision, checkResult: found.result, contentHash, evidenceReference, recordedByUserId: ctx.userId as string,
                formerFiguresJson: asJson(payroll ? { linesStated: former.lines.length } : { lines: former.lines, ...(input.statedNone ? { statedNone: true } : {}) }),
                erpFiguresJson: asJson(payroll ? { digest, payRunId: erp.payRunId, ...counts } : { digest, lines: inOrder(erp.lines), sources: erp.sources, ...counts }),
            },
            select: { id: true },
        });
        if (found.differences.length > 0) {
            await db.erpParallelVariance.createMany({
                data: found.differences.map((d) => ({
                    tenantId: ctx.tenantId, runId: run.id, checkId: check.id, lineCode: d.lineCode,
                    formerAmount: payroll ? null : d.formerAmount, erpAmount: payroll ? null : d.erpAmount, differenceAmount: payroll ? null : d.differenceAmount,
                })),
            });
        }
        await logEvent(db, ctx, {
            action: 'ERP_PARALLEL_CHECK_RECORDED', entityType: 'ErpParallelRun', entityId: run.id,
            detailsJson: parallelAudit('erp_parallel_check_recorded', run, { checkId: check.id, checkKind: kind, checkRevision: revision, checkResult: found.result, ...counts, ...(input.statedNone ? { statedNone: true } : {}) }),
        });
        const recorded = (await latestParallelChecksInTx(db, ctx.tenantId, run.id)).find((c) => c.id === check.id);
        if (!recorded) throw internal('The check was not read back.');
        return checkReceipt(recorded, false);
    });
}

/** The second payroll check is a second look: another pay run, or another person at the same one. */
function assertSecondCheck(ctx: RequestContext, latest: readonly LatestParallelCheck[], erp: ParallelErpSide): void {
    const first = latest.find((c) => c.checkKind === 'PAYROLL');
    if (!first) throw new ConflictError('Record the first payroll check before the second.', { reason: 'ERP_PARALLEL_FIRST_PAYROLL_MISSING' });
    const firstRun = (first.erpFiguresJson as { payRunId?: string }).payRunId ?? null;
    if (!isSecondPayrollCheck({ recordedByUserId: first.recordedByUserId, payRunId: firstRun }, { recordedByUserId: ctx.userId as string, payRunId: erp.payRunId ?? null })) {
        throw new ConflictError('The second payroll check is about another pay run, or is made by another person.', { reason: 'ERP_PARALLEL_SECOND_NOT_SEPARATE' });
    }
}

// ─── Explaining ───────────────────────────────────────────────────────────

/** Say why a difference is there, once, with proof. Only a difference of the newest check is explained. */
export async function explainErpParallelVariance(ctx: RequestContext, varianceId: string, input: { causeCode: string; evidenceReference: string; expectedVersion: number; runId?: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpParallelVariance', varianceId);
    const causeCode = oneOf(input.causeCode, PARALLEL_CAUSES, 'causeCode');
    const evidenceReference = cleanTaxRef(input.evidenceReference, 'evidenceReference');
    const expectedVersion = assertVersion(input.expectedVersion);
    const { runId, check: { checkKind } } = await runInTenantContext(ctx, (db) => readVarianceInTx(db, ctx, varianceId));
    if (input.runId !== undefined && input.runId !== runId) throw notFound('Difference not found.');
    const kindOf = checkKind as ParallelCheckKind;
    if (isPayrollCheck(kindOf)) await assertPayrollView(ctx, 'ErpParallelVariance', varianceId);
    return runInTenantContext(ctx, async (db) => {
        const run: ParallelRunRow = await lockParallelRunInTx(db, ctx, (await readVarianceInTx(db, ctx, varianceId)).runId);
        const { check, runId: _run, ...variance } = await readVarianceInTx(db, ctx, varianceId);
        if (variance.varianceStatus === 'EXPLAINED' && variance.version === expectedVersion + 1 && variance.causeCode === causeCode
            && variance.evidenceReference === evidenceReference && variance.explainedByUserId === ctx.userId) return { ...variance, replayed: true };
        assertParallelOpen(run);
        const latest = (await latestParallelChecksInTx(db, ctx.tenantId, run.id)).find((c) => c.checkKind === check.checkKind);
        if (latest?.id !== variance.checkId) throw new ConflictError('This area was checked again since. Explain the newest check.', { reason: 'ERP_PARALLEL_CHECK_REPLACED' });
        if (variance.varianceStatus !== 'OPEN') throw new ConflictError('This difference is already explained.', { reason: 'ERP_PARALLEL_ALREADY_EXPLAINED' });
        if (variance.version !== expectedVersion) throw erpStaleVersion('difference', variance);
        if (causeCode === 'ROUNDING' && !isRounding(variance.lineCode, variance.differenceAmount)) {
            throw new ConflictError('Rounding explains one cent on one line. This difference is something else.', { reason: 'ERP_PARALLEL_NOT_ROUNDING' });
        }
        const after = await db.erpParallelVariance.update({
            where: { id: variance.id },
            data: { varianceStatus: 'EXPLAINED', causeCode, evidenceReference, explainedByUserId: ctx.userId as string, explainedAt: new Date(), version: variance.version + 1 },
            select: parallelVarianceSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_PARALLEL_DIFFERENCE_EXPLAINED', entityType: 'ErpParallelRun', entityId: run.id,
            detailsJson: parallelAudit('erp_parallel_difference_explained', run, { varianceId: variance.id, checkKind: check.checkKind, lineCode: variance.lineCode, causeCode }),
        });
        return { ...after, replayed: false };
    });
}

async function readVarianceInTx(db: PrismaTx, ctx: RequestContext, varianceId: string) {
    const row = isErpRecordId(varianceId)
        ? await db.erpParallelVariance.findFirst({ where: { id: varianceId, tenantId: ctx.tenantId }, select: { ...parallelVarianceSelect, runId: true, check: { select: { checkKind: true } } } })
        : null;
    if (!row) throw notFound('Difference not found.');
    await readParallelRunInTx(db, ctx, row.runId);
    return row;
}
