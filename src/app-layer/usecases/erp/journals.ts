/**
 * Journals: drafting, posting, discarding and reversing balanced entries in
 * an ERP book (Inflect Business P15.2a).
 *
 * Every journal names its source. A manual one is its own source
 * (`MANUAL / JOURNAL / <journal id>`); a reversal names the journal it
 * reverses (`REVERSAL`); a document from another part of ERP posts through
 * `postErpSourceEvent`, keyed on source system, document type, source id,
 * revision and effect, so the same business effect posts once whatever event
 * id carries it, and a key repeated with changed content is refused.
 *
 * What the database holds (triggers, migration `20261222110000_erp_journals`):
 * a draft moves once, to posted or discarded; posting needs the period open
 * (read under a share lock, so it serialises with a close), the lines
 * balanced and equal to the draft's total, every account a posting account of
 * the book open on the entry day, a source, a restricted journal approved by
 * somebody other than its drafter, and no control account touched but by its
 * own subledger. Lines, sources and open items are written once. A cash box's
 * account takes only cash vouchers, counts, bank matches, an opening and a
 * reviewed reversal (migration `20261224180400_erp_cash_desk_fixes`).
 *
 * Every write here also takes the book's advisory lock (`erp-book:<id>`, the
 * key the period close takes), so a posting and a close never interleave.
 *
 * @module usecases/erp/journals
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay, periodOfDay } from '@/lib/erp/books';
import { ERP_STOCK_COST_SOURCE } from '@/lib/erp/costing/contract';
import { ERP_BILL_TAX_SOURCE_SYSTEM, ERP_BILLS_SOURCE_SYSTEM } from '@/lib/erp/document-posting';
import { ERP_POSTING_ACTIVE } from '@/lib/erp/posting-brake';
import {
    convertMinor,
    CURRENCY_CODE,
    DIMENSION_CODE,
    ERP_CONTROL_KINDS,
    ERP_MAX_JOURNAL_LINES,
    ERP_MAX_OPENING_LINES,
    ERP_MAX_MINOR,
    isRateText,
    journalTotals,
    minorAsText,
    normaliseAccountCode,
    openingMismatches,
    parseAmountMinor,
    parseSignedMinor,
    RESERVED_SOURCE_SYSTEMS,
    SOURCE_CODE,
    type ErpControlKindValue,
} from '@/lib/erp/ledger';
import {
    assertErp,
    assertErpCommandId,
    assertErpPerson,
    erpFingerprint,
    erpPageSize,
    erpStaleVersion,
    isErpRecordId,
    recordErpDenial,
} from './policy';
import { taxKeptByAssetsInTx } from './bill-tax';
import { lockErpBook } from './book-lock';

// ─── Shapes ───────────────────────────────────────────────────────────────

export interface ErpJournalLineInput {
    accountCode: string;
    side: 'DEBIT' | 'CREDIT';
    /** Decimal text, at most two decimals, in `currency`. */
    amount: string;
    /** Defaults to the period's currency. */
    currency?: string;
    /** Period-currency units per one `currency` unit; required when it differs. */
    rate?: string;
    costCenter?: string | null;
    project?: string | null;
    department?: string | null;
    /** An ERP customer: only on a receivable control account. */
    customerId?: string | null;
    /** An ERP supplier: only on a payable control account. */
    supplierId?: string | null;
    documentRef?: string | null;
    memo?: string | null;
}

export interface ErpJournalContent {
    entryDate: string;
    documentDate?: string;
    memo?: string | null;
    lines: ErpJournalLineInput[];
}

const journalSelect = {
    id: true, bookId: true, periodId: true, number: true, kind: true, status: true, entryDate: true, documentDate: true,
    currency: true, memo: true, restricted: true, totalMinor: true, lineCount: true, reversesJournalId: true,
    correctsJournalId: true, controlTotalsJson: true, draftedByUserId: true, postedByUserId: true, approvedByUserId: true,
    discardedByUserId: true, postedAt: true, discardedAt: true, version: true, createdAt: true,
    period: { select: { periodCode: true, status: true } },
    source: { select: { eventId: true, sourceSystem: true, documentType: true, sourceId: true, revision: true, effectType: true, subledger: true } },
} satisfies Prisma.ErpJournalSelect;

const lineSelect = {
    id: true, lineNo: true, accountId: true, debitMinor: true, creditMinor: true, amountMinor: true, lineCurrency: true,
    rate: true, costCenterId: true, projectId: true, departmentId: true, counterpartyKind: true, customerId: true,
    supplierId: true, documentRef: true, memo: true,
    account: { select: { code: true, label: true, controlKind: true } },
    costCenter: { select: { code: true } },
    project: { select: { code: true } },
    department: { select: { code: true } },
} satisfies Prisma.ErpJournalLineSelect;

type JournalRow = Prisma.ErpJournalGetPayload<{ select: typeof journalSelect }>;
type LineRow = Prisma.ErpJournalLineGetPayload<{ select: typeof lineSelect }>;

export function journalView(j: JournalRow) {
    return {
        id: j.id, bookId: j.bookId, periodId: j.periodId, periodCode: j.period.periodCode, number: j.number,
        kind: j.kind, status: j.status, entryDate: dateAsDay(j.entryDate), documentDate: dateAsDay(j.documentDate),
        currency: j.currency, memo: j.memo, restricted: j.restricted, total: minorAsText(j.totalMinor), totalMinor: j.totalMinor,
        lineCount: j.lineCount, reversesJournalId: j.reversesJournalId, correctsJournalId: j.correctsJournalId,
        controlTotals: j.controlTotalsJson ?? null, draftedByUserId: j.draftedByUserId, postedByUserId: j.postedByUserId,
        approvedByUserId: j.approvedByUserId, discardedByUserId: j.discardedByUserId, postedAt: j.postedAt,
        discardedAt: j.discardedAt, version: j.version, createdAt: j.createdAt, source: j.source,
    };
}
export type ErpJournalView = ReturnType<typeof journalView>;

function lineView(l: LineRow) {
    return {
        id: l.id, lineNo: l.lineNo, accountId: l.accountId, accountCode: l.account.code, accountLabel: l.account.label,
        controlKind: l.account.controlKind, debit: minorAsText(l.debitMinor), credit: minorAsText(l.creditMinor),
        debitMinor: l.debitMinor, creditMinor: l.creditMinor, amount: minorAsText(l.amountMinor), currency: l.lineCurrency,
        rate: l.rate, costCenter: l.costCenter?.code ?? null, project: l.project?.code ?? null,
        department: l.department?.code ?? null, counterpartyKind: l.counterpartyKind, customerId: l.customerId,
        supplierId: l.supplierId, documentRef: l.documentRef, memo: l.memo,
    };
}
export type ErpJournalLineView = ReturnType<typeof lineView>;

// ─── Refusals ─────────────────────────────────────────────────────────────

function invalid(field: string, message: string, reason = 'ERP_FIELD_INVALID', extra: Record<string, unknown> = {}): never {
    throw badRequest(message, { reason, field, ...extra });
}

/** The database's own refusal, as the reason the trigger raised. */
export function journalTriggerReason(err: unknown): string | null {
    const text = err instanceof Error ? err.message : String(err);
    const m = /(ERP_[A-Z_]+):/.exec(text);
    return m ? m[1] : null;
}

const TRIGGER_STATUS: Record<string, 'conflict' | 'bad'> = {
    ERP_PERIOD_CLOSED: 'conflict',
    ERP_JOURNAL_UNBALANCED: 'bad',
    ERP_ACCOUNT_NOT_POSTABLE: 'conflict',
    ERP_CONTROL_ACCOUNT_PROTECTED: 'conflict',
    ERP_JOURNAL_RESTRICTION: 'conflict',
    ERP_JOURNAL_SOURCE_MISSING: 'conflict',
    ERP_JOURNAL_FIXED: 'conflict',
    ERP_JOURNAL_PERIOD_MISMATCH: 'bad',
    ERP_JOURNAL_REVERSAL_INVALID: 'conflict',
    ERP_JOURNAL_CORRECTION_INVALID: 'conflict',
    ERP_DIMENSION_INVALID: 'bad',
    ERP_CASH_BOX_ACCOUNT: 'conflict',
};

/** Rethrow a trigger refusal as the typed error its reason means. */
function rethrowTrigger(err: unknown): never {
    const reason = journalTriggerReason(err);
    if (reason && TRIGGER_STATUS[reason]) {
        const message = 'The ledger refused this journal.';
        if (TRIGGER_STATUS[reason] === 'bad') throw badRequest(message, { reason });
        throw new ConflictError(message, { reason });
    }
    throw err;
}

/** An audit row's structured details. */
function auditDetails(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

/**
 * A journal's total as the trail keeps it. A payroll journal's can say what
 * somebody earns, and the trail is never erased, so it says only that one was withheld.
 */
const auditedTotal = (subledger: string | undefined, total: string) => (subledger === 'PAYROLL' ? { totalWithheld: true } : { total });

/** A reversal carries its original's total, so it is withheld with it. */
async function subledgerOf(db: PrismaTx, ctx: RequestContext, journal: { source: { subledger: string } | null; reversesJournalId: string | null }) {
    return journal.reversesJournalId === null ? journal.source?.subledger : (await readJournal(db, ctx, journal.reversesJournalId)).source?.subledger;
}

// ─── Reading the book ─────────────────────────────────────────────────────

/** An opening may carry thousands of lines, more than the ordinary transaction has time for. */
const OPENING_TX = { timeout: 60_000 };

async function readOpenBook(db: PrismaTx, ctx: RequestContext, bookId: string) {
    if (!isErpRecordId(bookId)) throw notFound('Book not found.');
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { id: true, status: true } });
    if (!book) throw notFound('Book not found.');
    if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
    return book;
}

async function readOpenPeriodOn(db: PrismaTx, ctx: RequestContext, bookId: string, day: string) {
    const period = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId, periodCode: periodOfDay(day) },
        select: { id: true, status: true, currency: true, periodCode: true },
    });
    if (!period) throw new ConflictError('No period is open for that day.', { reason: 'ERP_PERIOD_NOT_OPEN', periodCode: periodOfDay(day) });
    if (period.status !== 'OPEN') throw new ConflictError('The period is closed.', { reason: 'ERP_PERIOD_CLOSED', periodCode: period.periodCode });
    return period;
}

// ─── Planning a journal ───────────────────────────────────────────────────

interface PlannedLine {
    lineNo: number;
    accountId: string;
    accountCode: string;
    controlKind: ErpControlKindValue;
    restricted: boolean;
    debitMinor: number;
    creditMinor: number;
    amountMinor: number;
    lineCurrency: string;
    rate: string;
    costCenterId: string | null;
    projectId: string | null;
    departmentId: string | null;
    counterpartyKind: 'CUSTOMER' | 'SUPPLIER' | null;
    customerId: string | null;
    supplierId: string | null;
    documentRef: string | null;
    memo: string | null;
}

interface PlannedJournal {
    periodId: string;
    entryDate: string;
    documentDate: string;
    currency: string;
    memo: string | null;
    restricted: boolean;
    totalMinor: number;
    lines: PlannedLine[];
}

function cleanText(raw: unknown, field: string, max: number): string | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== 'string') invalid(field, `${field} is text.`);
    const text = sanitizePlainText(raw).trim();
    if (text.length === 0) return null;
    if (text.length > max) invalid(field, `${field} is at most ${max} characters.`);
    return text;
}

/** Which of these accounts an open cash box keeps its cash on (P21.1). */
async function cashBoxAccounts(db: PrismaTx, ctx: RequestContext, accountIds: readonly string[]): Promise<Set<string>> {
    if (accountIds.length === 0) return new Set();
    const boxes = await db.erpCashBox.findMany({
        where: { tenantId: ctx.tenantId, boxStatus: 'ACTIVE', ledgerAccountId: { in: [...accountIds] } },
        select: { ledgerAccountId: true },
        take: ERP_MAX_OPENING_LINES,
    });
    return new Set(boxes.map((b) => b.ledgerAccountId));
}

function refuseCashBoxAccount(code: string): never {
    throw new ConflictError(`Account ${code} is kept by a cash box. Record a cash voucher instead.`, { reason: 'ERP_CASH_BOX_ACCOUNT', accountCode: code });
}

/** Whether a source moves a cash box's account by its own reviewed step. */
const movesCashBoxes = (sourceSystem: string | undefined): boolean => sourceSystem === ERP_CASH_SOURCE_SYSTEM || sourceSystem === ERP_BANK_SOURCE_SYSTEM;

/** A box may have opened on an account after a draft was written on it. */
async function assertNoCashBoxLine(db: PrismaTx, ctx: RequestContext, journal: JournalRow): Promise<void> {
    if (journal.kind === 'OPENING' || journal.kind === 'REVERSAL' || movesCashBoxes(journal.source?.sourceSystem)) return;
    const lines = await db.erpJournalLine.findMany({
        where: { tenantId: ctx.tenantId, journalId: journal.id },
        select: { accountId: true, account: { select: { code: true } } },
        take: ERP_MAX_OPENING_LINES,
    });
    const drawers = await cashBoxAccounts(db, ctx, [...new Set(lines.map((l) => l.accountId))]);
    const kept = lines.find((l) => drawers.has(l.accountId));
    if (kept) refuseCashBoxAccount(kept.account.code);
}

/**
 * Validate a journal's content against the book as it is now and plan its
 * rows. `subledger` names the control accounts a source may post to; a
 * manual journal may post to none. `cashAllowed` admits a cash box's account,
 * which otherwise moves only by its vouchers and counts.
 */
async function planJournal(
    db: PrismaTx,
    ctx: RequestContext,
    bookId: string,
    content: ErpJournalContent,
    opts: { controlAllowed: (kind: ErpControlKindValue) => boolean; forceRestricted?: boolean; cashAllowed?: boolean; maxLines?: number },
): Promise<PlannedJournal> {
    const maxLines = opts.maxLines ?? ERP_MAX_JOURNAL_LINES;
    if (!isCalendarDay(content.entryDate)) invalid('entryDate', 'An entry day is YYYY-MM-DD.');
    const documentDate = content.documentDate ?? content.entryDate;
    if (!isCalendarDay(documentDate)) invalid('documentDate', 'A document day is YYYY-MM-DD.');
    const memo = cleanText(content.memo, 'memo', 500);
    if (!Array.isArray(content.lines) || content.lines.length < 2 || content.lines.length > maxLines) {
        invalid('lines', `A journal has 2 to ${maxLines} lines.`);
    }
    const period = await readOpenPeriodOn(db, ctx, bookId, content.entryDate);

    const codes = new Set<string>();
    for (const [i, line] of content.lines.entries()) {
        const code = normaliseAccountCode(line?.accountCode ?? '');
        if (!code) invalid(`lines.${i}.accountCode`, 'An account code is 2 to 8 digits, with up to two analytical parts.');
        codes.add(code);
    }
    const accounts = await db.erpAccount.findMany({
        where: { tenantId: ctx.tenantId, bookId, code: { in: [...codes] } },
        select: { id: true, code: true, kind: true, currency: true, controlKind: true, restricted: true, requiredDimensions: true, effectiveFrom: true, effectiveTo: true },
        take: ERP_MAX_OPENING_LINES,
    });
    const byCode = new Map(accounts.map((a) => [a.code, a]));
    const drawers = opts.cashAllowed ? new Set<string>() : await cashBoxAccounts(db, ctx, accounts.map((a) => a.id));

    const dimensionCodes = new Set<string>();
    for (const line of content.lines) {
        for (const c of [line.costCenter, line.project, line.department]) if (typeof c === 'string' && c) dimensionCodes.add(c.trim().toUpperCase());
    }
    const dimensionValues = dimensionCodes.size === 0 ? [] : await db.erpDimensionValue.findMany({
        where: { tenantId: ctx.tenantId, bookId, code: { in: [...dimensionCodes] } },
        select: { id: true, dimension: true, code: true, active: true },
        take: 3 * maxLines,
    });
    const valueOf = (dimension: string, code: string) => dimensionValues.find((v) => v.dimension === dimension && v.code === code);

    const customerIds = [...new Set(content.lines.map((l) => l.customerId).filter((v): v is string => typeof v === 'string'))];
    const supplierIds = [...new Set(content.lines.map((l) => l.supplierId).filter((v): v is string => typeof v === 'string'))];
    const [customers, suppliers] = await Promise.all([
        customerIds.length === 0 ? [] : db.erpCustomer.findMany({ where: { tenantId: ctx.tenantId, id: { in: customerIds.filter(isErpRecordId) } }, select: { id: true }, take: maxLines }),
        supplierIds.length === 0 ? [] : db.erpSupplier.findMany({ where: { tenantId: ctx.tenantId, id: { in: supplierIds.filter(isErpRecordId) } }, select: { id: true }, take: maxLines }),
    ]);
    const customerSet = new Set(customers.map((c) => c.id));
    const supplierSet = new Set(suppliers.map((s) => s.id));

    const lines: PlannedLine[] = content.lines.map((line, i) => {
        const field = (f: string) => `lines.${i}.${f}`;
        const code = normaliseAccountCode(line.accountCode) as string;
        const account = byCode.get(code);
        if (!account) invalid(field('accountCode'), `Account ${code} is not in this book.`, 'ERP_ACCOUNT_UNKNOWN', { accountCode: code });
        const effectiveTo = account.effectiveTo ? dateAsDay(account.effectiveTo) : null;
        if (account.kind !== 'POSTING' || dateAsDay(account.effectiveFrom) > content.entryDate || (effectiveTo !== null && effectiveTo < content.entryDate)) {
            throw new ConflictError(`Account ${code} takes no posting on that day.`, { reason: 'ERP_ACCOUNT_NOT_POSTABLE', accountCode: code });
        }
        if (account.controlKind !== 'NONE' && !opts.controlAllowed(account.controlKind)) {
            throw new ConflictError(`Account ${code} is kept by its subledger.`, { reason: 'ERP_CONTROL_ACCOUNT_PROTECTED', accountCode: code });
        }
        if (drawers.has(account.id)) refuseCashBoxAccount(code);
        if (line.side !== 'DEBIT' && line.side !== 'CREDIT') invalid(field('side'), 'A side is DEBIT or CREDIT.');
        const amountMinor = parseAmountMinor(line.amount);
        if (amountMinor === null) {
            invalid(field('amount'), 'An amount is positive decimal text with at most two decimals.', 'ERP_AMOUNT_PRECISION');
        }
        const lineCurrency = (line.currency ?? period.currency).trim().toUpperCase();
        if (!CURRENCY_CODE.test(lineCurrency)) invalid(field('currency'), 'A currency is a three-letter code.');
        if (account.currency && account.currency !== lineCurrency) {
            invalid(field('currency'), `Account ${code} is kept in ${account.currency}.`, 'ERP_ACCOUNT_CURRENCY');
        }
        let rate = '1';
        if (lineCurrency !== period.currency) {
            if (!isRateText(line.rate)) invalid(field('rate'), 'A line in another currency needs its rate: positive decimal text, at most nine decimals.');
            rate = line.rate;
        } else if (line.rate !== undefined && line.rate !== '1') {
            invalid(field('rate'), 'A line in the period\'s currency has rate 1.');
        }
        const functional = rate === '1' ? amountMinor : convertMinor(amountMinor, rate);
        if (functional < 1 || functional > ERP_MAX_MINOR) invalid(field('amount'), 'The converted amount is out of range.', 'ERP_AMOUNT_PRECISION');

        const resolve = (dimension: 'COST_CENTER' | 'PROJECT' | 'DEPARTMENT', raw: unknown, name: string): string | null => {
            if (raw === null || raw === undefined || raw === '') {
                if (account.requiredDimensions.includes(dimension)) {
                    invalid(field(name), `Account ${code} needs a ${name}.`, 'ERP_DIMENSION_REQUIRED', { dimension });
                }
                return null;
            }
            const c = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
            const value = DIMENSION_CODE.test(c) ? valueOf(dimension, c) : undefined;
            if (!value || !value.active) invalid(field(name), `${c || 'That'} is not an active ${name} of this book.`, 'ERP_DIMENSION_INVALID', { dimension });
            return value.id;
        };
        const costCenterId = resolve('COST_CENTER', line.costCenter, 'costCenter');
        const projectId = resolve('PROJECT', line.project, 'project');
        const departmentId = resolve('DEPARTMENT', line.department, 'department');

        const customerId = typeof line.customerId === 'string' ? line.customerId : null;
        const supplierId = typeof line.supplierId === 'string' ? line.supplierId : null;
        if (customerId && supplierId) invalid(field('customerId'), 'A line names one customer or one supplier.', 'ERP_PARTY_MISMATCH');
        if (customerId && !customerSet.has(customerId)) invalid(field('customerId'), 'No such customer.', 'ERP_PARTY_MISMATCH');
        if (supplierId && !supplierSet.has(supplierId)) invalid(field('supplierId'), 'No such supplier.', 'ERP_PARTY_MISMATCH');
        if (account.controlKind === 'RECEIVABLE' && !customerId) invalid(field('customerId'), `Account ${code} is a receivable: name the customer.`, 'ERP_PARTY_MISMATCH');
        if (account.controlKind === 'PAYABLE' && !supplierId) invalid(field('supplierId'), `Account ${code} is a payable: name the supplier.`, 'ERP_PARTY_MISMATCH');
        if (customerId && account.controlKind !== 'RECEIVABLE') invalid(field('customerId'), 'A customer is named only on a receivable account.', 'ERP_PARTY_MISMATCH');
        if (supplierId && account.controlKind !== 'PAYABLE') invalid(field('supplierId'), 'A supplier is named only on a payable account.', 'ERP_PARTY_MISMATCH');

        return {
            lineNo: i + 1, accountId: account.id, accountCode: code, controlKind: account.controlKind, restricted: account.restricted,
            debitMinor: line.side === 'DEBIT' ? functional : 0, creditMinor: line.side === 'CREDIT' ? functional : 0,
            amountMinor, lineCurrency, rate, costCenterId, projectId, departmentId,
            counterpartyKind: customerId ? 'CUSTOMER' : supplierId ? 'SUPPLIER' : null, customerId, supplierId,
            documentRef: cleanText(line.documentRef, field('documentRef'), 60),
            memo: cleanText(line.memo, field('memo'), 300),
        };
    });

    const totals = journalTotals(lines);
    if (!totals.balanced) {
        invalid('lines', 'Debits and credits differ.', 'ERP_JOURNAL_UNBALANCED', {
            debit: minorAsText(totals.debitMinor), credit: minorAsText(totals.creditMinor),
        });
    }
    if (totals.debitMinor > ERP_MAX_MINOR) invalid('lines', 'A journal totals at most 20,000,000.00.', 'ERP_AMOUNT_PRECISION');
    return {
        periodId: period.id, entryDate: content.entryDate, documentDate, currency: period.currency, memo,
        restricted: opts.forceRestricted === true || lines.some((l) => l.restricted), totalMinor: totals.debitMinor, lines,
    };
}

interface SourceKey {
    eventId: string;
    sourceSystem: string;
    documentType: string;
    sourceId: string;
    revision: number;
    effectType: string;
    subledger: ErpControlKindValue;
    alsoKeeps?: ErpControlKindValue[];
    payloadHash: string;
}

/** Insert a draft, its lines and its source. */
async function insertDraft(
    db: PrismaTx,
    ctx: RequestContext,
    bookId: string,
    plan: PlannedJournal,
    head: {
        id?: string; kind: 'MANUAL' | 'OPENING' | 'SOURCE' | 'REVERSAL'; commandKey: string; commandHash: string;
        reversesJournalId?: string | null; correctsJournalId?: string | null; controlTotalsJson?: Prisma.InputJsonValue;
        /** Who asked for it, when that is not the caller. */
        draftedByUserId?: string;
        /** A bank match one person undid, as the workspace allowed (P20). */
        approvedAlone?: boolean;
    },
    source: (journalId: string) => SourceKey,
): Promise<string> {
    try {
        const journal = await db.erpJournal.create({
            data: {
                ...(head.id ? { id: head.id } : {}),
                tenantId: ctx.tenantId, bookId, periodId: plan.periodId, kind: head.kind, entryDate: dayAsDate(plan.entryDate),
                documentDate: dayAsDate(plan.documentDate), currency: plan.currency, memo: plan.memo, restricted: plan.restricted,
                totalMinor: plan.totalMinor, lineCount: plan.lines.length, commandKey: head.commandKey, commandHash: head.commandHash,
                reversesJournalId: head.reversesJournalId ?? null, correctsJournalId: head.correctsJournalId ?? null,
                ...(head.controlTotalsJson !== undefined ? { controlTotalsJson: head.controlTotalsJson } : {}),
                draftedByUserId: head.draftedByUserId ?? ctx.userId ?? null, approvedAlone: head.approvedAlone ?? false,
            },
            select: { id: true },
        });
        await db.erpJournalLine.createMany({
            data: plan.lines.map((l) => ({
                tenantId: ctx.tenantId, bookId, journalId: journal.id, lineNo: l.lineNo, accountId: l.accountId,
                debitMinor: l.debitMinor, creditMinor: l.creditMinor, amountMinor: l.amountMinor, lineCurrency: l.lineCurrency,
                rate: l.rate, costCenterId: l.costCenterId, projectId: l.projectId, departmentId: l.departmentId,
                counterpartyKind: l.counterpartyKind, customerId: l.customerId, supplierId: l.supplierId,
                documentRef: l.documentRef, memo: l.memo,
            })),
        });
        await db.erpSourceEvent.create({
            data: { tenantId: ctx.tenantId, bookId, journalId: journal.id, createdByUserId: ctx.userId ?? null, ...source(journal.id) },
        });
        return journal.id;
    } catch (err) {
        rethrowTrigger(err);
    }
}

/** The posting brake is off: nothing new posts (`lib/erp/posting-brake.ts`). */
function postingPaused(): never {
    throw new ConflictError('Posting is paused while the books are recovered. Drafts and reports stay open.', { reason: 'ERP_POSTING_PAUSED' });
}

async function readJournal(db: PrismaTx, ctx: RequestContext, journalId: string) {
    if (!isErpRecordId(journalId)) throw notFound('Journal not found.');
    const journal = await db.erpJournal.findFirst({ where: { id: journalId, tenantId: ctx.tenantId }, select: journalSelect });
    if (!journal) throw notFound('Journal not found.');
    return journal;
}

async function readLines(db: PrismaTx, ctx: RequestContext, journalId: string) {
    return db.erpJournalLine.findMany({
        where: { tenantId: ctx.tenantId, journalId }, select: lineSelect, orderBy: { lineNo: 'asc' }, take: ERP_MAX_OPENING_LINES,
    });
}

async function fullView(db: PrismaTx, ctx: RequestContext, journalId: string) {
    const journal = await readJournal(db, ctx, journalId);
    const lines = await readLines(db, ctx, journalId);
    const reversal = await db.erpJournal.findFirst({
        where: { tenantId: ctx.tenantId, reversesJournalId: journalId, status: { not: 'DISCARDED' } },
        select: { id: true, status: true, number: true },
    });
    return { ...journalView(journal), lines: lines.map(lineView), reversal, openingReview: openingReview(journal, lines) };
}
export type ErpJournalDetail = Awaited<ReturnType<typeof fullView>>;

/**
 * Post a draft: number it, stamp it, and write the open items of its
 * receivable and payable lines. The caller holds the book's lock.
 */
async function postDraftInTx(db: PrismaTx, ctx: RequestContext, journal: JournalRow, approverUserId: string | null): Promise<void> {
    const last = await db.erpJournal.findFirst({
        where: { tenantId: ctx.tenantId, bookId: journal.bookId, number: { not: null } },
        orderBy: { number: 'desc' }, select: { number: true },
    });
    const number = (last?.number ?? 0) + 1;
    const moved = await db.erpJournal.updateMany({
        where: { id: journal.id, tenantId: ctx.tenantId, status: 'DRAFT', version: journal.version },
        data: {
            status: 'POSTED', number, postedAt: new Date(), postedByUserId: ctx.userId ?? null,
            approvedByUserId: approverUserId, version: journal.version + 1,
        },
    }).catch(rethrowTrigger);
    if (moved.count !== 1) throw erpStaleVersion('journal', journalView(journal));
    const lines = await db.erpJournalLine.findMany({
        where: { tenantId: ctx.tenantId, journalId: journal.id, counterpartyKind: { not: null }, account: { controlKind: { in: ['RECEIVABLE', 'PAYABLE'] } } },
        select: { id: true, accountId: true, debitMinor: true, creditMinor: true, counterpartyKind: true, customerId: true, supplierId: true, documentRef: true },
        take: ERP_MAX_OPENING_LINES,
    });
    if (lines.length > 0) {
        await db.erpOpenItem.createMany({
            data: lines.map((l) => ({
                tenantId: ctx.tenantId, bookId: journal.bookId, journalId: journal.id, lineId: l.id, accountId: l.accountId,
                counterpartyKind: l.counterpartyKind as 'CUSTOMER' | 'SUPPLIER', customerId: l.customerId, supplierId: l.supplierId,
                documentRef: l.documentRef, signedMinor: l.debitMinor - l.creditMinor, currency: journal.currency, entryDate: journal.entryDate,
            })),
        });
    }
}

// ─── Manual journals ──────────────────────────────────────────────────────

export interface ErpJournalDraftInput extends ErpJournalContent {
    commandId: string;
    /** A reversed journal this one corrects. */
    correctsJournalId?: string | null;
}

export async function draftErpJournal(ctx: RequestContext, bookId: string, input: ErpJournalDraftInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const commandKey = `cmd:${commandId}`;
    const commandHash = erpFingerprint({ by: ctx.userId ?? null, bookId, ...input, commandId: undefined });
    const result = await runInTenantContext(ctx, async (db) => {
        await readOpenBook(db, ctx, bookId);
        await lockErpBook(db, bookId);
        const existing = await db.erpJournal.findFirst({ where: { tenantId: ctx.tenantId, bookId, commandKey }, select: { id: true, commandHash: true } });
        if (existing) {
            if (existing.commandHash !== commandHash) {
                throw new ConflictError('That command id was used for another journal.', { reason: 'ERP_JOURNAL_COMMAND_REUSED' });
            }
            return { view: await fullView(db, ctx, existing.id), replayed: true };
        }
        if (input.correctsJournalId !== undefined && input.correctsJournalId !== null && !isErpRecordId(input.correctsJournalId)) {
            invalid('correctsJournalId', 'Not a journal id.');
        }
        const plan = await planJournal(db, ctx, bookId, input, { controlAllowed: () => false });
        const id = await insertDraft(db, ctx, bookId, plan, {
            kind: 'MANUAL', commandKey, commandHash, correctsJournalId: input.correctsJournalId ?? null,
        }, (journalId) => ({
            eventId: `manual:${journalId}`, sourceSystem: 'MANUAL', documentType: 'JOURNAL', sourceId: journalId,
            revision: 1, effectType: 'ENTRY', subledger: 'NONE', payloadHash: commandHash,
        }));
        const view = await fullView(db, ctx, id);
        await logEvent(db, ctx, { action: 'ERP_JOURNAL_DRAFTED', entityType: 'ErpJournal', entityId: id, detailsJson: auditDetails('erp_journal_drafted', {
            bookId, kind: 'MANUAL', lineCount: view.lineCount, restricted: view.restricted, total: view.total, currency: view.currency,
        }) });
        return { view, replayed: false };
    });
    return { ...result.view, replayed: result.replayed };
}

/**
 * Post a draft. A restricted journal is posted only by a person holding
 * `accounting_approve` who did not draft it; posting it again after it was
 * posted with this version returns it.
 */
export async function postErpJournal(ctx: RequestContext, journalId: string, input: { expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpJournal', journalId);
    const outcome = await runInTenantContext(ctx, async (db) => {
        const first = await readJournal(db, ctx, journalId);
        await lockErpBook(db, first.bookId);
        const journal = await readJournal(db, ctx, journalId);
        if (journal.status === 'POSTED' && journal.version === input.expectedVersion + 1) {
            return { view: await fullView(db, ctx, journalId), replayed: true };
        }
        if (journal.status !== 'DRAFT') {
            throw new ConflictError('This journal is no longer a draft.', { reason: 'ERP_JOURNAL_NOT_DRAFT', status: journal.status });
        }
        if (journal.version !== input.expectedVersion) throw erpStaleVersion('journal', journalView(journal));
        if (!ERP_POSTING_ACTIVE) postingPaused();
        let approver: string | null = null;
        if (journal.restricted) {
            await assertErpPerson(ctx, 'accounting_approve', 'ErpJournal', journalId);
            if (journal.draftedByUserId !== null && journal.draftedByUserId === ctx.userId) {
                return { refused: 'ERP_JOURNAL_SELF_APPROVAL' as const };
            }
            approver = ctx.userId as string;
        }
        if (journal.kind === 'OPENING') await assertOpeningMatches(db, ctx, journal);
        await assertNoCashBoxLine(db, ctx, journal);
        await postDraftInTx(db, ctx, journal, approver);
        const view = await fullView(db, ctx, journalId);
        await logEvent(db, ctx, { action: 'ERP_JOURNAL_POSTED', entityType: 'ErpJournal', entityId: journalId, detailsJson: auditDetails('erp_journal_posted', {
            bookId: view.bookId, kind: view.kind, number: view.number, ...auditedTotal(await subledgerOf(db, ctx, journal), view.total), currency: view.currency,
            restricted: view.restricted, approvedByUserId: view.approvedByUserId,
        }) });
        return { view, replayed: false };
    }, OPENING_TX);
    if ('refused' in outcome) {
        await recordErpDenial(ctx, 'ErpJournal', journalId, 'ERP_JOURNAL_SELF_APPROVAL');
        throw forbidden('A restricted journal is posted by somebody other than its drafter.', { reason: 'ERP_JOURNAL_SELF_APPROVAL' });
    }
    return { ...outcome.view, replayed: outcome.replayed };
}

export async function discardErpJournal(ctx: RequestContext, journalId: string, input: { expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpJournal', journalId);
    const outcome = await runInTenantContext(ctx, async (db) => {
        const first = await readJournal(db, ctx, journalId);
        await lockErpBook(db, first.bookId);
        const journal = await readJournal(db, ctx, journalId);
        if (journal.status === 'DISCARDED' && journal.version === input.expectedVersion + 1) {
            return { view: await fullView(db, ctx, journalId), replayed: true };
        }
        if (journal.status !== 'DRAFT') {
            throw new ConflictError('This journal is no longer a draft.', { reason: 'ERP_JOURNAL_NOT_DRAFT', status: journal.status });
        }
        if (journal.version !== input.expectedVersion) throw erpStaleVersion('journal', journalView(journal));
        const moved = await db.erpJournal.updateMany({
            where: { id: journalId, tenantId: ctx.tenantId, status: 'DRAFT', version: journal.version },
            data: { status: 'DISCARDED', discardedAt: new Date(), discardedByUserId: ctx.userId ?? null, version: journal.version + 1 },
        }).catch(rethrowTrigger);
        if (moved.count !== 1) throw erpStaleVersion('journal', journalView(journal));
        await logEvent(db, ctx, { action: 'ERP_JOURNAL_DISCARDED', entityType: 'ErpJournal', entityId: journalId, detailsJson: auditDetails('erp_journal_discarded', { bookId: journal.bookId, kind: journal.kind }) });
        return { view: await fullView(db, ctx, journalId), replayed: false };
    }, OPENING_TX);
    return { ...outcome.view, replayed: outcome.replayed };
}

/** The source system a bank match's journal is posted under (P20.3). */
export const ERP_BANK_SOURCE_SYSTEM = 'ERP_BANK';
/** The source system a cash voucher's and a drawer count's journals are posted under (P21.1). */
export const ERP_CASH_SOURCE_SYSTEM = 'ERP_CASH';

/** Insert the reversal of a posted journal as a draft: the same lines, sides swapped. */
async function insertReversal(
    db: PrismaTx,
    ctx: RequestContext,
    original: JournalRow,
    periodId: string,
    head: { commandKey: string; commandHash: string; entryDate: string; memo: string | null; draftedByUserId?: string; approvedAlone?: boolean },
): Promise<string> {
    const lines = await readLines(db, ctx, original.id);
    // Each reversal draft of the journal is its own revision, so a
    // discarded draft does not hold the reversal's key.
    const earlier = await db.erpJournal.count({ where: { tenantId: ctx.tenantId, reversesJournalId: original.id } });
    const plan: PlannedJournal = {
        periodId, entryDate: head.entryDate, documentDate: head.entryDate, currency: original.currency,
        memo: head.memo, restricted: true, totalMinor: original.totalMinor,
        lines: lines.map((l) => ({
            lineNo: l.lineNo, accountId: l.accountId, accountCode: l.account.code, controlKind: l.account.controlKind, restricted: true,
            debitMinor: l.creditMinor, creditMinor: l.debitMinor, amountMinor: l.amountMinor, lineCurrency: l.lineCurrency, rate: l.rate,
            costCenterId: l.costCenterId, projectId: l.projectId, departmentId: l.departmentId,
            counterpartyKind: l.counterpartyKind, customerId: l.customerId, supplierId: l.supplierId, documentRef: l.documentRef, memo: l.memo,
        })),
    };
    return insertDraft(db, ctx, original.bookId, plan, {
        kind: 'REVERSAL', commandKey: head.commandKey, commandHash: head.commandHash, reversesJournalId: original.id, draftedByUserId: head.draftedByUserId,
        approvedAlone: head.approvedAlone,
    }, (rid) => ({
        eventId: `reversal:${rid}`, sourceSystem: 'REVERSAL', documentType: 'JOURNAL', sourceId: original.id,
        revision: earlier + 1, effectType: 'REVERSE', subledger: 'NONE', payloadHash: head.commandHash,
    }));
}

/**
 * Reverse a bank match's journal and post the reversal at once (P20.3): one
 * person asked for it (its drafter) and the caller, another, approves it, or
 * the same one where the workspace lets one person do both (`alone`). The
 * caller holds the book's lock and settles the open items in the same
 * transaction. Not a usecase: `bank-match-posting.ts` alone calls it.
 */
export async function postBankReversalInTx(
    db: PrismaTx,
    ctx: RequestContext,
    journalId: string,
    input: { matchId: string; entryDate: string; requestedByUserId: string; alone: boolean },
): Promise<string> {
    if (!ERP_POSTING_ACTIVE) postingPaused();
    const original = await readJournal(db, ctx, journalId);
    if (original.status !== 'POSTED' || original.source?.sourceSystem !== ERP_BANK_SOURCE_SYSTEM || original.source.sourceId !== input.matchId) {
        throw new ConflictError('That is not this match\'s journal.', { reason: 'ERP_JOURNAL_REVERSAL_INVALID' });
    }
    if (input.requestedByUserId === ctx.userId && !input.alone) throw forbidden('A restricted journal is posted by somebody other than its drafter.', { reason: 'ERP_JOURNAL_SELF_APPROVAL' });
    const period = await readOpenPeriodOn(db, ctx, original.bookId, input.entryDate);
    if (period.currency !== original.currency) {
        throw new ConflictError('The reversal\'s period keeps another currency.', { reason: 'ERP_JOURNAL_PERIOD_MISMATCH' });
    }
    const id = await insertReversal(db, ctx, original, period.id, {
        commandKey: `bank-unmatch:${input.matchId}`, commandHash: erpFingerprint({ reverses: journalId, matchId: input.matchId, entryDate: input.entryDate }),
        entryDate: input.entryDate, memo: 'Bank match undone', draftedByUserId: input.requestedByUserId, approvedAlone: input.alone,
    });
    await postDraftInTx(db, ctx, await readJournal(db, ctx, id), ctx.userId as string);
    await logEvent(db, ctx, { action: 'ERP_JOURNAL_POSTED', entityType: 'ErpJournal', entityId: id, detailsJson: auditDetails('erp_journal_posted', {
        bookId: original.bookId, kind: 'REVERSAL', reversesJournalId: journalId, total: minorAsText(original.totalMinor), currency: original.currency, restricted: true, approvedByUserId: ctx.userId, approvedAlone: input.alone,
    }) });
    return id;
}

/**
 * A bill's posting and the entry that moved its tax to cost leave the books in
 * the opposite order they came: the second stands on the first. Nor is tax
 * taken out of a cost that a fixed asset already carries.
 */
async function assertTaxToCostAllowsReversal(db: PrismaTx, ctx: RequestContext, bookId: string, source: { sourceSystem: string; sourceId: string }): Promise<void> {
    if (source.sourceSystem === ERP_BILLS_SOURCE_SYSTEM) {
        const move = await db.erpSourceEvent.findFirst({
            where: {
                tenantId: ctx.tenantId, bookId, sourceSystem: ERP_BILL_TAX_SOURCE_SYSTEM, sourceId: source.sourceId,
                journal: { status: { not: 'DISCARDED' }, reversals: { none: { status: 'POSTED' } } },
            },
            select: { journalId: true },
        });
        if (move) throw new ConflictError('VAT of this bill was moved to its cost. Reverse that entry first.', { reason: 'ERP_TAX_TO_COST_STANDS', journalId: move.journalId });
    }
    if (source.sourceSystem === ERP_BILL_TAX_SOURCE_SYSTEM) {
        if ((await taxKeptByAssetsInTx(db, { tenantId: ctx.tenantId, bookId }, [source.sourceId])).size > 0) {
            throw new ConflictError('A fixed asset carries this VAT in its cost, so it stays there.', { reason: 'ERP_TAX_TO_COST_IN_ASSET' });
        }
    }
}

/**
 * Tax is taken out of a cost in the first open month from that entry on. Later,
 * an open month between them, or its year, would be closed with a cost that is
 * known to be wrong.
 */
async function assertFirstOpenMonth(db: PrismaTx, ctx: RequestContext, original: { bookId: string; entryDate: Date }, periodCode: string): Promise<void> {
    const first = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId: original.bookId, status: 'OPEN', periodCode: { gte: periodOfDay(dateAsDay(original.entryDate)) } }, orderBy: { periodCode: 'asc' }, select: { periodCode: true },
    });
    if (first && first.periodCode !== periodCode) {
        throw new ConflictError('Reverse this entry in the first open month from its own on, so that no month in between keeps a wrong cost.', { reason: 'ERP_TAX_TO_COST_REVERSE_MONTH', periodCode: first.periodCode });
    }
}

/**
 * Draft the reversal of a posted journal: the same lines, sides swapped, on
 * a day in an open period not before the original. A reversal is always
 * restricted (posted by a second person), and a journal has one reversal
 * that is not discarded.
 */
export async function reverseErpJournal(
    ctx: RequestContext,
    journalId: string,
    input: { commandId: string; entryDate: string; memo?: string | null },
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpJournal', journalId);
    const commandId = assertErpCommandId(input.commandId);
    if (!isCalendarDay(input.entryDate)) invalid('entryDate', 'An entry day is YYYY-MM-DD.');
    const result = await runInTenantContext(ctx, async (db) => {
        const original = await readJournal(db, ctx, journalId);
        if (original.source?.documentType === 'PAY_RUN') {
            throw new ConflictError('A pay run\'s journal is corrected by a correction of the pay run, never reversed by hand.', { reason: 'ERP_PAYROLL_JOURNAL_USE_CORRECTION' });
        }
        await readOpenBook(db, ctx, original.bookId);
        await lockErpBook(db, original.bookId);
        const commandKey = `cmd:${commandId}`;
        const commandHash = erpFingerprint({ by: ctx.userId ?? null, reverses: journalId, entryDate: input.entryDate, memo: input.memo ?? null });
        const existing = await db.erpJournal.findFirst({ where: { tenantId: ctx.tenantId, bookId: original.bookId, commandKey }, select: { id: true, commandHash: true } });
        if (existing) {
            if (existing.commandHash !== commandHash) throw new ConflictError('That command id was used for another journal.', { reason: 'ERP_JOURNAL_COMMAND_REUSED' });
            return { view: await fullView(db, ctx, existing.id), replayed: true };
        }
        if (original.status !== 'POSTED' || original.kind === 'REVERSAL') {
            throw new ConflictError('Only a posted journal that is not itself a reversal is reversed.', { reason: 'ERP_JOURNAL_REVERSAL_INVALID' });
        }
        // A cash journal's reversal would move the drawer without a voucher (P21.1).
        if (original.source?.sourceSystem === ERP_CASH_SOURCE_SYSTEM) {
            throw new ConflictError('This journal records cash in a cash box. Record the opposite voucher instead, so the box and the books agree.', { reason: 'ERP_CASH_JOURNAL_REVERSAL' });
        }
        // Its reversal must also reopen what the match settled (P20.3).
        if (original.source?.sourceSystem === ERP_BANK_SOURCE_SYSTEM) {
            throw new ConflictError('This journal records a bank match. Unmatch it instead, which reverses it and reopens what it settled.', { reason: 'ERP_BANK_JOURNAL_UNMATCH', matchId: original.source.sourceId });
        }
        if (await db.erpSourceEvent.findFirst({ where: { tenantId: ctx.tenantId, journalId, sourceSystem: ERP_STOCK_COST_SOURCE }, select: { id: true } })) {
            throw new ConflictError('What stock posted is corrected in stock, never by a reversal.', { reason: 'ERP_JOURNAL_KEPT_BY_STOCK' });
        }
        if (original.source) await assertTaxToCostAllowsReversal(db, ctx, original.bookId, original.source);
        if (input.entryDate < dateAsDay(original.entryDate)) invalid('entryDate', 'A reversal is booked on or after the original\'s day.', 'ERP_JOURNAL_REVERSAL_INVALID');
        const live = await db.erpJournal.findFirst({ where: { tenantId: ctx.tenantId, reversesJournalId: journalId, status: { not: 'DISCARDED' } }, select: { id: true } });
        if (live) throw new ConflictError('This journal already has a reversal.', { reason: 'ERP_JOURNAL_ALREADY_REVERSED', reversalId: live.id });
        const period = await readOpenPeriodOn(db, ctx, original.bookId, input.entryDate);
        if (period.currency !== original.currency) {
            throw new ConflictError('The reversal\'s period keeps another currency.', { reason: 'ERP_JOURNAL_PERIOD_MISMATCH' });
        }
        if (original.source?.sourceSystem === ERP_BILL_TAX_SOURCE_SYSTEM) await assertFirstOpenMonth(db, ctx, original, period.periodCode);
        const id = await insertReversal(db, ctx, original, period.id, { commandKey, commandHash, entryDate: input.entryDate, memo: cleanText(input.memo, 'memo', 500) });
        await logEvent(db, ctx, { action: 'ERP_JOURNAL_REVERSAL_DRAFTED', entityType: 'ErpJournal', entityId: id, detailsJson: auditDetails('erp_journal_reversal_drafted', {
            bookId: original.bookId, reversesJournalId: journalId, ...auditedTotal(original.source?.subledger, minorAsText(original.totalMinor)), currency: original.currency,
        }) });
        return { view: await fullView(db, ctx, id), replayed: false };
    }, OPENING_TX);
    return { ...result.view, replayed: result.replayed };
}

// ─── Openings (P15.1b) ────────────────────────────────────────────────────

/** An opening's control totals: per control account code, its balance in minor units, a debit positive. */
type OpeningControlTotals = Record<string, number>;

function openingReview(journal: { kind: string; controlTotalsJson: unknown }, lines: readonly LineRow[]) {
    if (journal.kind !== 'OPENING') return null;
    const declared = (journal.controlTotalsJson ?? {}) as OpeningControlTotals;
    const mismatches = openingMismatches(
        lines.map((l) => ({ accountCode: l.account.code, controlKind: l.account.controlKind, debitMinor: l.debitMinor, creditMinor: l.creditMinor })),
        declared,
    );
    return { matched: mismatches.length === 0, mismatches };
}

/**
 * An opening posts only when its open receivables and payables sum, per
 * control account, to the balances the import declared: until then it stays
 * a draft in review.
 */
async function assertOpeningMatches(db: PrismaTx, ctx: RequestContext, journal: JournalRow): Promise<void> {
    const review = openingReview(journal, await readLines(db, ctx, journal.id));
    if (review && !review.matched) {
        throw new ConflictError('The opening\'s control lines do not match its control totals.', { reason: 'ERP_OPENING_UNMATCHED', mismatches: review.mismatches });
    }
}

export interface ErpOpeningInput extends ErpJournalContent {
    /**
     * The balance of every receivable and payable control account the opening
     * touches, as the prior books show it: signed decimal text, a debit
     * positive (`{"411": "240.00", "401": "-90.00"}`).
     */
    controlTotals?: Record<string, string>;
}

/**
 * Import a book's opening balances as an OPENING journal draft. Receivables
 * and payables come in as one line per open item (customer or supplier and
 * document); the import also declares each control account's balance, and a
 * draft whose open items do not sum to it stays in review (posting refuses
 * `ERP_OPENING_UNMATCHED`). The same opening imported again changes nothing;
 * a different one beside a live opening is refused. An opening is restricted:
 * a second person who may approve posts it.
 */
export async function importErpOpening(ctx: RequestContext, bookId: string, input: ErpOpeningInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const declared: OpeningControlTotals = {};
    for (const [rawCode, text] of Object.entries(input.controlTotals ?? {})) {
        const code = normaliseAccountCode(rawCode);
        const minor = parseSignedMinor(text);
        if (!code || minor === null) invalid(`controlTotals.${rawCode}`, 'A control total is an account code and signed decimal text with at most two decimals.');
        declared[code] = minor;
    }
    const payloadHash = erpFingerprint({ bookId, entryDate: input.entryDate, documentDate: input.documentDate ?? input.entryDate, memo: input.memo ?? null, lines: input.lines, controlTotals: declared });
    const result = await runInTenantContext(ctx, async (db) => {
        await readOpenBook(db, ctx, bookId);
        await lockErpBook(db, bookId);
        const live = await db.erpJournal.findFirst({
            where: { tenantId: ctx.tenantId, bookId, kind: 'OPENING', status: { not: 'DISCARDED' } },
            select: { id: true, status: true, commandHash: true },
            orderBy: { createdAt: 'desc' },
        });
        if (live) {
            if (live.commandHash === payloadHash) return { view: await fullView(db, ctx, live.id), replayed: true };
            if (live.status === 'POSTED') {
                throw new ConflictError('This book already has an opening.', { reason: 'ERP_OPENING_EXISTS', journalId: live.id });
            }
            throw new ConflictError('This book has an opening in review. Discard it before importing another.', { reason: 'ERP_OPENING_IN_REVIEW', journalId: live.id });
        }
        const earlier = await db.erpJournal.count({ where: { tenantId: ctx.tenantId, bookId, kind: 'OPENING' } });
        const plan = await planJournal(db, ctx, bookId, input, { controlAllowed: () => true, forceRestricted: true, cashAllowed: true, maxLines: ERP_MAX_OPENING_LINES });
        const id = await insertDraft(db, ctx, bookId, plan, {
            kind: 'OPENING', commandKey: `opening:${earlier + 1}`, commandHash: payloadHash, controlTotalsJson: declared,
        }, () => ({
            eventId: `opening:${bookId}:${earlier + 1}`, sourceSystem: 'OPENING', documentType: 'BALANCES', sourceId: bookId,
            revision: earlier + 1, effectType: 'OPENING', subledger: 'NONE', payloadHash,
        }));
        const view = await fullView(db, ctx, id);
        await logEvent(db, ctx, { action: 'ERP_OPENING_IMPORTED', entityType: 'ErpJournal', entityId: id, detailsJson: auditDetails('erp_opening_imported', {
            bookId, lineCount: view.lineCount, total: view.total, currency: view.currency, matched: view.openingReview?.matched ?? true,
        }) });
        return { view, replayed: false };
    }, OPENING_TX);
    return { ...result.view, replayed: result.replayed };
}

// ─── Source documents ─────────────────────────────────────────────────────

export interface ErpSourcePostingInput extends ErpJournalContent {
    eventId: string;
    sourceSystem: string;
    documentType: string;
    sourceId: string;
    revision: number;
    effectType: string;
    /** The control accounts this effect keeps (`NONE`: it keeps none). */
    subledger?: ErpControlKindValue;
    /**
     * The control accounts this effect also keeps: the VAT account of a sales
     * or purchase document (P16.3), or the receivables and payables a bank
     * match settles (P20.3), only beside the BANK subledger. Absent or empty
     * leaves a P15 event's fingerprint as it was.
     */
    alsoKeeps?: readonly ErpAlsoKept[];
    /**
     * Asked under the book's lock before a NEW journal is written (never on a
     * replay): the calling usecase refuses there when its document moved, so
     * a document voided meanwhile never gains a journal. Not part of the
     * fingerprint.
     */
    precondition?: (db: PrismaTx) => Promise<void>;
    /**
     * Runs in the same transaction once a NEW journal is posted, never on a
     * replay: what must commit with it or not at all (P20.3: a bank match's
     * allocations and its approval). A journal that would stay a draft for a
     * second person is refused instead (`ERP_SOURCE_NEEDS_SECOND_PERSON`).
     * Not part of the fingerprint.
     */
    settle?: (db: PrismaTx, journalId: string) => Promise<void>;
}

/** What a source effect may keep beside its own subledger. */
export type ErpAlsoKept = 'VAT' | 'RECEIVABLE' | 'PAYABLE';

/**
 * Post a document's effect (P15.2a's posting service; no route: other ERP
 * usecases call it). The same event id with the same content returns the
 * first journal; the same business key (source, document, id, revision,
 * effect) under another event id with the same content returns it too and is
 * audited as a duplicate; either with changed content is a 409. An effect
 * touching a restricted account stays a draft for a second person to post.
 */
export async function postErpSourceEvent(ctx: RequestContext, bookId: string, input: ErpSourcePostingInput) {
    await assertErp(ctx, 'accounting_manage', 'ErpBook', bookId);
    const eventId = typeof input.eventId === 'string' ? input.eventId.trim() : '';
    if (eventId.length < 1 || eventId.length > 200) invalid('eventId', 'An event id is 1 to 200 characters.');
    for (const f of ['sourceSystem', 'documentType', 'effectType'] as const) {
        if (typeof input[f] !== 'string' || !SOURCE_CODE.test(input[f])) invalid(f, `${f} is capitals, digits and _ (2 to 32).`);
    }
    if ((RESERVED_SOURCE_SYSTEMS as readonly string[]).includes(input.sourceSystem)) {
        invalid('sourceSystem', 'That source system is the ledger\'s own.', 'ERP_SOURCE_RESERVED');
    }
    const sourceId = typeof input.sourceId === 'string' ? input.sourceId.trim() : '';
    if (sourceId.length < 1 || sourceId.length > 120) invalid('sourceId', 'A source id is 1 to 120 characters.');
    if (!Number.isInteger(input.revision) || input.revision < 1) invalid('revision', 'A revision is a whole number from 1.');
    const subledger = input.subledger ?? 'NONE';
    if (!(ERP_CONTROL_KINDS as readonly unknown[]).includes(subledger)) invalid('subledger', 'Unknown subledger.');
    const alsoKeeps = [...new Set(input.alsoKeeps ?? [])].sort();
    if (alsoKeeps.some((k) => k !== 'VAT' && !(subledger === 'BANK' && (k === 'RECEIVABLE' || k === 'PAYABLE')))) {
        invalid('alsoKeeps', 'A document also keeps only VAT control accounts, and a bank match the receivables and payables it settles.');
    }
    if (alsoKeeps.length > 0 && (subledger === 'NONE' || subledger === 'VAT')) {
        invalid('alsoKeeps', 'Only a document kept by a subledger also keeps VAT.');
    }
    const payloadHash = erpFingerprint({
        bookId, sourceSystem: input.sourceSystem, documentType: input.documentType, sourceId, revision: input.revision,
        effectType: input.effectType, subledger, entryDate: input.entryDate, documentDate: input.documentDate ?? input.entryDate,
        memo: input.memo ?? null, lines: input.lines, ...(alsoKeeps.length > 0 ? { alsoKeeps } : {}),
    });
    const sourceDetails = { sourceSystem: input.sourceSystem, documentType: input.documentType, revision: input.revision, effectType: input.effectType };
    const outcome = await runInTenantContext(ctx, async (db) => {
        await readOpenBook(db, ctx, bookId);
        await lockErpBook(db, bookId);
        const byEvent = await db.erpSourceEvent.findFirst({ where: { tenantId: ctx.tenantId, bookId, eventId }, select: { journalId: true, payloadHash: true } });
        if (byEvent) {
            if (byEvent.payloadHash !== payloadHash) {
                await logEvent(db, ctx, { action: 'ERP_SOURCE_EVENT_REFUSED', entityType: 'ErpJournal', entityId: byEvent.journalId, detailsJson: auditDetails('erp_source_event_refused', { bookId, ...sourceDetails }) });
                return { refused: 'ERP_SOURCE_PAYLOAD_CHANGED' as const };
            }
            return { view: await fullView(db, ctx, byEvent.journalId), replayed: true, duplicate: false };
        }
        const byKey = await db.erpSourceEvent.findFirst({
            where: { tenantId: ctx.tenantId, bookId, sourceSystem: input.sourceSystem, documentType: input.documentType, sourceId, revision: input.revision, effectType: input.effectType },
            select: { journalId: true, payloadHash: true, eventId: true },
        });
        if (byKey) {
            if (byKey.payloadHash !== payloadHash) {
                await logEvent(db, ctx, { action: 'ERP_SOURCE_EVENT_REFUSED', entityType: 'ErpJournal', entityId: byKey.journalId, detailsJson: auditDetails('erp_source_event_refused', { bookId, ...sourceDetails }) });
                return { refused: 'ERP_SOURCE_PAYLOAD_CHANGED' as const };
            }
            await logEvent(db, ctx, { action: 'ERP_SOURCE_EVENT_DUPLICATE', entityType: 'ErpJournal', entityId: byKey.journalId, detailsJson: auditDetails('erp_source_event_duplicate', { bookId, ...sourceDetails }) });
            return { view: await fullView(db, ctx, byKey.journalId), replayed: true, duplicate: true };
        }
        // One revision of a document is in the books at a time (P15.H): a
        // later revision posts only once every earlier one is discarded or
        // reversed by a posted reversal, and an older revision arriving after
        // a later one is refused, so a revised document is never added twice.
        const siblings = await db.erpSourceEvent.findMany({
            where: {
                tenantId: ctx.tenantId, bookId, sourceSystem: input.sourceSystem, documentType: input.documentType, sourceId,
                effectType: input.effectType, revision: { not: input.revision }, journal: { status: { not: 'DISCARDED' } },
            },
            select: { revision: true, journalId: true, journal: { select: { status: true, reversals: { where: { status: 'POSTED' }, select: { id: true }, take: 1 } } } },
            orderBy: { revision: 'asc' },
            take: 100,
        });
        const later = siblings.find((x) => x.revision > input.revision);
        const live = siblings.find((x) => x.revision < input.revision && (x.journal.status !== 'POSTED' || x.journal.reversals.length === 0));
        const blocking = later ?? live;
        if (blocking) {
            const reason = later ? 'ERP_SOURCE_REVISION_SUPERSEDED' as const : 'ERP_SOURCE_EARLIER_REVISION_LIVE' as const;
            await logEvent(db, ctx, { action: 'ERP_SOURCE_EVENT_REFUSED', entityType: 'ErpJournal', entityId: blocking.journalId, detailsJson: auditDetails('erp_source_event_refused', { bookId, ...sourceDetails, refusal: reason, blockingRevision: blocking.revision }) });
            return { revisionRefused: reason, journalId: blocking.journalId, blockingRevision: blocking.revision };
        }
        if (!ERP_POSTING_ACTIVE) postingPaused();
        if (input.precondition) await input.precondition(db);
        const plan = await planJournal(db, ctx, bookId, input, {
            controlAllowed: (k) => k === subledger || (alsoKeeps as readonly string[]).includes(k),
            cashAllowed: movesCashBoxes(input.sourceSystem),
        });
        if (plan.restricted && input.settle) {
            throw new ConflictError('This touches a restricted account, which a second person posts on its own.', { reason: 'ERP_SOURCE_NEEDS_SECOND_PERSON' });
        }
        const id = await insertDraft(db, ctx, bookId, plan, { kind: 'SOURCE', commandKey: `source:${eventId}`, commandHash: payloadHash },
            () => ({ eventId, sourceSystem: input.sourceSystem, documentType: input.documentType, sourceId, revision: input.revision, effectType: input.effectType, subledger, alsoKeeps: [...alsoKeeps], payloadHash }));
        if (!plan.restricted) {
            const draft = await readJournal(db, ctx, id);
            await postDraftInTx(db, ctx, draft, null);
            if (input.settle) await input.settle(db, id);
        }
        const view = await fullView(db, ctx, id);
        const sourceAudit = { bookId, kind: 'SOURCE', number: view.number, ...auditedTotal(input.subledger, view.total), currency: view.currency, restricted: view.restricted, ...sourceDetails };
        if (view.status === 'POSTED') {
            await logEvent(db, ctx, { action: 'ERP_JOURNAL_POSTED', entityType: 'ErpJournal', entityId: id, detailsJson: auditDetails('erp_journal_posted', sourceAudit) });
        } else {
            await logEvent(db, ctx, { action: 'ERP_JOURNAL_DRAFTED', entityType: 'ErpJournal', entityId: id, detailsJson: auditDetails('erp_journal_drafted', sourceAudit) });
        }
        return { view, replayed: false, duplicate: false };
    });
    if ('refused' in outcome) {
        throw new ConflictError('This source document was posted with other content. Send a new revision.', { reason: outcome.refused });
    }
    if ('revisionRefused' in outcome) {
        const details = { reason: outcome.revisionRefused, journalId: outcome.journalId, revision: outcome.blockingRevision };
        if (outcome.revisionRefused === 'ERP_SOURCE_REVISION_SUPERSEDED') {
            throw new ConflictError('A later revision of this source document is already in the books.', details);
        }
        throw new ConflictError('An earlier revision of this source document is still in the books. Reverse it first.', details);
    }
    return { ...outcome.view, replayed: outcome.replayed, duplicate: outcome.duplicate };
}

// ─── Reads ────────────────────────────────────────────────────────────────

export async function getErpJournal(ctx: RequestContext, journalId: string) {
    await assertErp(ctx, 'view', 'ErpJournal', journalId);
    return runInTenantContext(ctx, (db) => fullView(db, ctx, journalId));
}

export interface ErpJournalListQuery {
    status?: 'DRAFT' | 'POSTED' | 'DISCARDED';
    kind?: 'MANUAL' | 'OPENING' | 'SOURCE' | 'REVERSAL';
    periodCode?: string;
    limit?: number;
    cursor?: string;
}

/** A book's journals, newest first, a page at a time. */
export async function listErpJournals(ctx: RequestContext, bookId: string, query: ErpJournalListQuery = {}) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    if (!isErpRecordId(bookId)) throw notFound('Book not found.');
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { id: true } });
        if (!book) throw notFound('Book not found.');
        const rows = await db.erpJournal.findMany({
            where: {
                tenantId: ctx.tenantId, bookId, ...(query.status ? { status: query.status } : {}), ...(query.kind ? { kind: query.kind } : {}),
                ...(query.periodCode ? { period: { periodCode: query.periodCode } } : {}),
            },
            select: journalSelect,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take).map(journalView);
        return { items: page, nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}
