/**
 * ERP books, fiscal periods and accounting policies (Inflect Business P14.2).
 *
 * Every verb asks the ERP module gate and one `erp_accounting.*` key first.
 * Opening a book and its periods and drafting a policy revision take
 * `accounting_manage`; closing a period and deciding a revision take
 * `accounting_approve` and a person, and a revision is never decided by its
 * drafter (usecase and CHECK).
 *
 * A period is opened in order, the month after the book's latest, so a book
 * has no gaps; opening one that exists returns it. A period closes for good,
 * and only after every earlier period closed. A policy revision is frozen at
 * insert; approval puts it on the timeline from its `effectiveFrom`, which
 * may not fall inside a closed period and may not repeat another approved
 * revision's day (usecase, trigger and partial unique).
 *
 * @module usecases/erp/books
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import {
    dateAsDay,
    dayAsDate,
    ERP_CONVERSION_RULE,
    ERP_DEFAULT_TIME_ZONE,
    isCalendarDay,
    isKnownTimeZone,
    isPeriodCode,
    nextPeriodCode,
    periodBounds,
    policyContentHash,
    policyInForce,
    sortSeries,
    type DocumentSeries,
} from '@/lib/erp/books';
import { readCloseScopeInTx } from './close/scope';
import { readCloseSourcesInTx } from './close/sources';
import { assertStockCostedInTx, leavingOpen } from './close/stock-costed';
import { lockErpRehearsalMarkInTx } from './cutover/authority';
import { assertErp, assertErpPerson, erpStaleVersion, isErpRecordId } from './policy';
import { lockErpBook } from './book-lock';

const BOOK_CODE = /^[A-Z0-9]{2,12}$/;
const TAXPAYER = /^[0-9]{9}([0-9]{4})?$/;
const VAT_NUMBER = /^BG[0-9]{9,10}$/;
const SERIES_KIND = /^[A-Z_]{2,32}$/;
const SERIES_PREFIX = /^[A-Z0-9]{0,10}$/;
/** The documents the VAT Act numbers: ten digits and nothing else (ЗДДС чл. 114 ал. 1 т. 2). A prefix is a range of them. */
export const ERP_DIGITS_ONLY_SERIES = ['INVOICE', 'PROTOCOL'] as const;
const DIGIT_PREFIX = /^[0-9]{0,9}$/;

/** Closed codes a rejection may carry. */
export const ERP_POLICY_REJECTION_CODES = ['WRONG_VAT_STATUS', 'WRONG_SERIES', 'WRONG_DATE', 'OTHER'] as const;
export type ErpPolicyRejectionCode = (typeof ERP_POLICY_REJECTION_CODES)[number];

const bookSelect = {
    id: true, code: true, entityLabel: true, taxpayerId: true, vatNumber: true, baseCurrency: true,
    timeZone: true, status: true, version: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpBookSelect;

const periodSelect = {
    id: true, bookId: true, periodCode: true, startsOn: true, endsOn: true, currency: true,
    status: true, version: true, closedAt: true, closedByUserId: true, createdAt: true,
} satisfies Prisma.ErpFiscalPeriodSelect;

const policySelect = {
    id: true, bookId: true, revision: true, effectiveFrom: true, vatStatus: true, conversionRule: true,
    documentSeriesJson: true, timeZone: true, contentHash: true, status: true, draftedByUserId: true,
    decidedByUserId: true, decidedAt: true, rejectionCode: true, createdAt: true,
} satisfies Prisma.ErpAccountingPolicySelect;

type PeriodRow = Prisma.ErpFiscalPeriodGetPayload<{ select: typeof periodSelect }>;
type PolicyRow = Prisma.ErpAccountingPolicyGetPayload<{ select: typeof policySelect }>;

function periodView(p: PeriodRow) {
    return { ...p, startsOn: dateAsDay(p.startsOn), endsOn: dateAsDay(p.endsOn) };
}

function policyView(p: PolicyRow, viewerUserId?: string) {
    const { documentSeriesJson: series, ...rest } = p;
    return {
        ...rest,
        effectiveFrom: dateAsDay(p.effectiveFrom),
        documentSeries: series as unknown as DocumentSeries[],
        canDecide: p.status === 'DRAFT' && !!viewerUserId && viewerUserId !== p.draftedByUserId,
    };
}

async function readBook(db: PrismaTx, ctx: RequestContext, bookId: string) {
    if (!isErpRecordId(bookId)) throw notFound('Book not found.');
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: bookSelect });
    if (!book) throw notFound('Book not found.');
    return book;
}

// ─── Books ────────────────────────────────────────────────────────────────

export interface ErpBookInput {
    code: string;
    entityLabel: string;
    taxpayerId: string;
    vatNumber?: string | null;
    timeZone?: string;
    /** The first period, `YYYY-MM`. */
    openingPeriod: string;
}

/** Open a book and its first period. A code already used is a 409. */
export async function createErpBook(ctx: RequestContext, input: ErpBookInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook');
    const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    if (!BOOK_CODE.test(code)) throw badRequest('A book code is 2 to 12 letters or digits.', { reason: 'ERP_FIELD_INVALID', field: 'code' });
    const entityLabel = sanitizePlainText(typeof input.entityLabel === 'string' ? input.entityLabel : '').trim();
    if (entityLabel.length < 1 || entityLabel.length > 200) throw badRequest('The entity name is 1 to 200 characters.', { reason: 'ERP_FIELD_INVALID', field: 'entityLabel' });
    const taxpayerId = typeof input.taxpayerId === 'string' ? input.taxpayerId.replace(/\s+/g, '') : '';
    if (!TAXPAYER.test(taxpayerId)) throw badRequest('A taxpayer id is 9 or 13 digits.', { reason: 'ERP_FIELD_INVALID', field: 'taxpayerId' });
    const vatNumber = input.vatNumber ? input.vatNumber.replace(/\s+/g, '').toUpperCase() : null;
    if (vatNumber !== null && !VAT_NUMBER.test(vatNumber)) throw badRequest('A VAT number is BG and 9 or 10 digits.', { reason: 'ERP_FIELD_INVALID', field: 'vatNumber' });
    const timeZone = input.timeZone ?? ERP_DEFAULT_TIME_ZONE;
    if (!isKnownTimeZone(timeZone)) throw badRequest('Unknown time zone.', { reason: 'ERP_FIELD_INVALID', field: 'timeZone' });
    if (!isPeriodCode(input.openingPeriod)) throw badRequest('The opening period is YYYY-MM.', { reason: 'ERP_FIELD_INVALID', field: 'openingPeriod' });
    const bounds = periodBounds(input.openingPeriod);

    return runInTenantContext(ctx, async (db) => {
        await lockErpRehearsalMarkInTx(db, ctx.tenantId);
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-book-code:${ctx.tenantId}:${code}`);
        const existing = await db.erpBook.findFirst({ where: { tenantId: ctx.tenantId, code }, select: { id: true } });
        if (existing) throw new ConflictError('A book with this code exists.', { reason: 'ERP_BOOK_CODE_TAKEN', bookId: existing.id });
        const book = await db.erpBook.create({
            data: { tenantId: ctx.tenantId, code, entityLabel, taxpayerId, vatNumber, timeZone, createdByUserId: ctx.userId ?? null },
            select: bookSelect,
        });
        const period = await db.erpFiscalPeriod.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, periodCode: bounds.periodCode,
                startsOn: dayAsDate(bounds.startsOn), endsOn: dayAsDate(bounds.endsOn), currency: bounds.currency,
                createdByUserId: ctx.userId ?? null,
            },
            select: periodSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_BOOK_OPENED', entityType: 'ErpBook', entityId: book.id,
            detailsJson: { category: 'custom', event: 'erp_book_opened', code, openingPeriod: bounds.periodCode },
        });
        return { ...book, periods: [periodView(period)], policies: [] };
    });
}

/** The workspace's books, newest first. */
export async function listErpBooks(ctx: RequestContext) {
    await assertErp(ctx, 'view', 'ErpBook');
    return runInTenantContext(ctx, (db) =>
        db.erpBook.findMany({ where: { tenantId: ctx.tenantId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 100, select: bookSelect }),
    );
}

/** One book with every period and policy revision, and the policy in force today. */
export async function getErpBook(ctx: RequestContext, bookId: string, today: string = new Date().toISOString().slice(0, 10)) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readBook(db, ctx, bookId);
        const [periods, policies] = await Promise.all([
            db.erpFiscalPeriod.findMany({ where: { tenantId: ctx.tenantId, bookId }, orderBy: { startsOn: 'asc' }, take: 1200, select: periodSelect }),
            db.erpAccountingPolicy.findMany({ where: { tenantId: ctx.tenantId, bookId }, orderBy: { revision: 'asc' }, take: 500, select: policySelect }),
        ]);
        const views = policies.map((p) => policyView(p, ctx.userId));
        return { ...book, periods: periods.map(periodView), policies: views, policyInForce: policyInForce(views, today)?.id ?? null };
    });
}

// ─── Periods ──────────────────────────────────────────────────────────────

/**
 * Open the next period of a book. It must be the month after the book's
 * latest; naming one that exists returns it (`replayed`).
 */
export async function openErpFiscalPeriod(ctx: RequestContext, bookId: string, input: { periodCode: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpFiscalPeriod', bookId);
    if (!isPeriodCode(input.periodCode)) throw badRequest('A period is YYYY-MM.', { reason: 'ERP_FIELD_INVALID', field: 'periodCode' });
    return runInTenantContext(ctx, async (db) => {
        const book = await readBook(db, ctx, bookId);
        if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        await lockErpBook(db, bookId);
        const existing = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId, periodCode: input.periodCode }, select: periodSelect });
        if (existing) return { ...periodView(existing), replayed: true };
        const latest = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId }, orderBy: { startsOn: 'desc' }, select: { periodCode: true } });
        const expected = latest ? nextPeriodCode(latest.periodCode) : input.periodCode;
        if (input.periodCode !== expected) {
            throw new ConflictError('Periods are opened in order, one month after the last.', { reason: 'ERP_PERIOD_OUT_OF_ORDER', expected });
        }
        const bounds = periodBounds(input.periodCode);
        const period = await db.erpFiscalPeriod.create({
            data: {
                tenantId: ctx.tenantId, bookId, periodCode: bounds.periodCode,
                startsOn: dayAsDate(bounds.startsOn), endsOn: dayAsDate(bounds.endsOn), currency: bounds.currency,
                createdByUserId: ctx.userId ?? null,
            },
            select: periodSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_PERIOD_OPENED', entityType: 'ErpFiscalPeriod', entityId: period.id,
            detailsJson: { category: 'custom', event: 'erp_period_opened', bookId, periodCode: bounds.periodCode, currency: bounds.currency },
        });
        return { ...periodView(period), replayed: false };
    });
}

/**
 * Whether a source of an empty month still asks something of it. A VAT month
 * no rules cover asks nothing anybody could answer, so it does not count.
 */
async function sourceStillWaitsInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<boolean> {
    const readings = await readCloseSourcesInTx(db, await readCloseScopeInTx(db, tenantId, bookId, periodCode));
    return readings.some((r) => r.applies && !r.agrees && !(r.code === 'VAT' && r.blockers.every((b) => b.code === 'VAT_RULES_MISSING')));
}

/**
 * Close a period nothing was posted in and nothing is owed to. A month with
 * postings, a December that ends a year with postings, and a month with a
 * close started all close through that close, which reads every source first.
 * So does an empty month a source still asks something of: a depreciation
 * charge nobody posted, a VAT return, a bank balance nobody confirmed. Every
 * earlier period must be closed already.
 */
export async function closeErpFiscalPeriod(ctx: RequestContext, periodId: string, input: { expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpFiscalPeriod', periodId);
    if (!isErpRecordId(periodId)) throw notFound('Period not found.');
    return runInTenantContext(ctx, async (db) => {
        const period = await db.erpFiscalPeriod.findFirst({ where: { id: periodId, tenantId: ctx.tenantId }, select: periodSelect });
        if (!period) throw notFound('Period not found.');
        await lockErpBook(db, period.bookId);
        const current = await db.erpFiscalPeriod.findFirst({ where: { id: periodId, tenantId: ctx.tenantId }, select: periodSelect });
        if (!current) throw notFound('Period not found.');
        if (current.status === 'CLOSED') {
            if (current.version === input.expectedVersion + 1) return { ...periodView(current), replayed: true };
            throw new ConflictError('This period is closed.', { reason: 'ERP_PERIOD_CLOSED' });
        }
        if (current.version !== input.expectedVersion) throw erpStaleVersion('period', periodView(current));
        const openEarlier = await db.erpFiscalPeriod.count({
            where: { tenantId: ctx.tenantId, bookId: current.bookId, status: 'OPEN', startsOn: { lt: current.startsOn } },
        });
        if (openEarlier > 0) throw new ConflictError('Close the earlier periods first.', { reason: 'ERP_PERIOD_EARLIER_OPEN' });
        await assertStockCostedInTx(db, ctx.tenantId, current.bookId, dateAsDay(current.endsOn));
        const [needs] = await db.$queryRaw<Array<{ needsRun: boolean }>>`
            SELECT erp_period_needs_close_run(p) OR erp_period_holds_bank_items(p) AS "needsRun" FROM "ErpFiscalPeriod" p WHERE p."id" = ${current.id}`;
        const waiting = needs?.needsRun !== false || await sourceStillWaitsInTx(db, ctx.tenantId, current.bookId, current.periodCode);
        if (waiting) {
            throw new ConflictError('This period has entries, something still to post or confirm, or a close under way. Close it through the period close.', { reason: 'ERP_PERIOD_NEEDS_CLOSE_RUN' });
        }
        const closed = await leavingOpen(() => db.erpFiscalPeriod.update({
            where: { id: current.id },
            data: { status: 'CLOSED', version: current.version + 1, closedAt: new Date(), closedByUserId: ctx.userId },
            select: periodSelect,
        }));
        await logEvent(db, ctx, {
            action: 'ERP_PERIOD_CLOSED', entityType: 'ErpFiscalPeriod', entityId: closed.id,
            detailsJson: { category: 'custom', event: 'erp_period_closed', bookId: closed.bookId, periodCode: closed.periodCode },
        });
        return { ...periodView(closed), replayed: false };
    });
}

// ─── Policies ─────────────────────────────────────────────────────────────

export interface ErpPolicyInput {
    effectiveFrom: string;
    vatStatus: 'REGISTERED' | 'NOT_REGISTERED';
    documentSeries: DocumentSeries[];
    timeZone?: string;
}

function cleanSeries(series: unknown): DocumentSeries[] {
    if (!Array.isArray(series) || series.length < 1 || series.length > 20) {
        throw badRequest('A policy names 1 to 20 document series.', { reason: 'ERP_FIELD_INVALID', field: 'documentSeries' });
    }
    const seen = new Set<string>();
    const out: DocumentSeries[] = [];
    for (const raw of series) {
        const s = raw as Partial<DocumentSeries>;
        if (typeof s.documentKind !== 'string' || !SERIES_KIND.test(s.documentKind)) throw badRequest('A document kind is 2 to 32 capitals.', { reason: 'ERP_FIELD_INVALID', field: 'documentSeries' });
        if (typeof s.prefix !== 'string' || !SERIES_PREFIX.test(s.prefix)) throw badRequest('A prefix is up to 10 capitals or digits.', { reason: 'ERP_FIELD_INVALID', field: 'documentSeries' });
        if ((ERP_DIGITS_ONLY_SERIES as readonly string[]).includes(s.documentKind) && !DIGIT_PREFIX.test(s.prefix)) {
            throw badRequest('Invoices, notes and protocols are numbered with digits only.', { reason: 'ERP_SERIES_DIGITS_ONLY', field: 'documentSeries' });
        }
        if (!Number.isSafeInteger(s.nextNumber) || (s.nextNumber as number) < 1 || (s.nextNumber as number) > 9_999_999_999) {
            throw badRequest('A next number is 1 to 9999999999.', { reason: 'ERP_FIELD_INVALID', field: 'documentSeries' });
        }
        if (seen.has(s.documentKind)) throw badRequest('A document kind is named once.', { reason: 'ERP_FIELD_INVALID', field: 'documentSeries' });
        seen.add(s.documentKind);
        out.push({ documentKind: s.documentKind, prefix: s.prefix, nextNumber: s.nextNumber as number });
    }
    return sortSeries(out);
}

/** Draft a new policy revision. Its content is frozen from here on. */
export async function draftErpAccountingPolicy(ctx: RequestContext, bookId: string, input: ErpPolicyInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpAccountingPolicy', bookId);
    if (!isCalendarDay(input.effectiveFrom)) throw badRequest('The effective date is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'effectiveFrom' });
    if (input.vatStatus !== 'REGISTERED' && input.vatStatus !== 'NOT_REGISTERED') throw badRequest('Unknown VAT status.', { reason: 'ERP_FIELD_INVALID', field: 'vatStatus' });
    const documentSeries = cleanSeries(input.documentSeries);
    return runInTenantContext(ctx, async (db) => {
        const book = await readBook(db, ctx, bookId);
        if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        const timeZone = input.timeZone ?? book.timeZone;
        if (!isKnownTimeZone(timeZone)) throw badRequest('Unknown time zone.', { reason: 'ERP_FIELD_INVALID', field: 'timeZone' });
        await lockErpBook(db, bookId);
        const last = await db.erpAccountingPolicy.findFirst({ where: { tenantId: ctx.tenantId, bookId }, orderBy: { revision: 'desc' }, select: { revision: true } });
        const revision = (last?.revision ?? 0) + 1;
        const contentHash = policyContentHash({
            bookId, revision, effectiveFrom: input.effectiveFrom, vatStatus: input.vatStatus,
            conversionRule: ERP_CONVERSION_RULE, documentSeries, timeZone,
        });
        const policy = await db.erpAccountingPolicy.create({
            data: {
                tenantId: ctx.tenantId, bookId, revision, effectiveFrom: dayAsDate(input.effectiveFrom), vatStatus: input.vatStatus,
                conversionRule: ERP_CONVERSION_RULE, documentSeriesJson: documentSeries as unknown as Prisma.InputJsonValue,
                timeZone, contentHash, draftedByUserId: ctx.userId as string,
            },
            select: policySelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_POLICY_DRAFTED', entityType: 'ErpAccountingPolicy', entityId: policy.id,
            detailsJson: { category: 'custom', event: 'erp_policy_drafted', bookId, revision, effectiveFrom: input.effectiveFrom, contentHash },
        });
        return policyView(policy, ctx.userId);
    });
}

export interface ErpPolicyDecisionInput {
    decision: 'APPROVE' | 'REJECT';
    /** The hash of the content the decider read. */
    contentHash: string;
    rejectionCode?: ErpPolicyRejectionCode;
}

/** Approve or reject a drafted revision. Never by its drafter. */
export async function decideErpAccountingPolicy(ctx: RequestContext, policyId: string, input: ErpPolicyDecisionInput) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpAccountingPolicy', policyId);
    if (!isErpRecordId(policyId)) throw notFound('Policy not found.');
    if (input.decision !== 'APPROVE' && input.decision !== 'REJECT') throw badRequest('Approve or reject.', { reason: 'ERP_FIELD_INVALID', field: 'decision' });
    if (input.decision === 'REJECT' && !ERP_POLICY_REJECTION_CODES.includes(input.rejectionCode as ErpPolicyRejectionCode)) {
        throw badRequest('A rejection names its code.', { reason: 'ERP_FIELD_INVALID', field: 'rejectionCode' });
    }
    return runInTenantContext(ctx, async (db) => {
        const found = await db.erpAccountingPolicy.findFirst({ where: { id: policyId, tenantId: ctx.tenantId }, select: policySelect });
        if (!found) throw notFound('Policy not found.');
        await lockErpBook(db, found.bookId);
        const policy = await db.erpAccountingPolicy.findFirst({ where: { id: policyId, tenantId: ctx.tenantId }, select: policySelect });
        if (!policy) throw notFound('Policy not found.');
        if (policy.contentHash !== input.contentHash) {
            throw new ConflictError('The decision names other content than this revision holds.', { reason: 'ERP_POLICY_HASH_MISMATCH' });
        }
        const wanted = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        if (policy.status !== 'DRAFT') {
            if (policy.status === wanted && policy.decidedByUserId === ctx.userId) return { ...policyView(policy, ctx.userId), replayed: true };
            throw new ConflictError('This revision was decided.', { reason: 'ERP_POLICY_DECIDED', latest: policyView(policy, ctx.userId) });
        }
        if (policy.draftedByUserId === ctx.userId) {
            throw new ConflictError('A revision is decided by somebody other than its drafter.', { reason: 'ERP_POLICY_SELF_DECISION' });
        }
        if (wanted === 'APPROVED') {
            const closedInside = await db.erpFiscalPeriod.count({
                where: { tenantId: ctx.tenantId, bookId: policy.bookId, status: 'CLOSED', endsOn: { gte: policy.effectiveFrom } },
            });
            if (closedInside > 0) {
                throw new ConflictError('A policy cannot take effect inside a closed period.', { reason: 'ERP_POLICY_IN_CLOSED_PERIOD' });
            }
            const sameDay = await db.erpAccountingPolicy.findFirst({
                where: { tenantId: ctx.tenantId, bookId: policy.bookId, status: 'APPROVED', effectiveFrom: policy.effectiveFrom },
                select: { id: true },
            });
            if (sameDay) throw new ConflictError('Another approved revision takes effect on this day.', { reason: 'ERP_POLICY_EFFECTIVE_TAKEN', policyId: sameDay.id });
        }
        const decided = await db.erpAccountingPolicy.update({
            where: { id: policy.id },
            data: {
                status: wanted, decidedByUserId: ctx.userId, decidedAt: new Date(),
                rejectionCode: wanted === 'REJECTED' ? (input.rejectionCode as string) : null,
            },
            select: policySelect,
        });
        await logEvent(db, ctx, {
            action: wanted === 'APPROVED' ? 'ERP_POLICY_APPROVED' : 'ERP_POLICY_REJECTED',
            entityType: 'ErpAccountingPolicy', entityId: decided.id,
            detailsJson: {
                category: 'custom', event: wanted === 'APPROVED' ? 'erp_policy_approved' : 'erp_policy_rejected',
                bookId: decided.bookId, revision: decided.revision, contentHash: decided.contentHash,
                ...(wanted === 'REJECTED' ? { rejectionCode: input.rejectionCode } : {}),
            },
        });
        return { ...policyView(decided, ctx.userId), replayed: false };
    });
}

/**
 * The approved policy in force on a day for a book, read in the caller's
 * transaction (P14.3 prices a preview journal under it). `null` when none.
 */
export async function readPolicyInForceInTx(db: PrismaTx, tenantId: string, bookId: string, day: string) {
    const policies = await db.erpAccountingPolicy.findMany({
        where: { tenantId, bookId, status: 'APPROVED', effectiveFrom: { lte: dayAsDate(day) } },
        orderBy: { effectiveFrom: 'desc' },
        take: 1,
        select: policySelect,
    });
    return policies[0] ? policyView(policies[0]) : null;
}
