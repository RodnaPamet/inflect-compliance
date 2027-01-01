/**
 * What ERP's tax usecases share (Inflect Business P17): the book and its
 * lock, the ruleset of a period, and which periods are already filed.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { isPeriodCode } from '@/lib/erp/books';
import { looksLikeSecret } from '@/lib/erp/nap-authority';
import { rulesetForPeriod, type ErpTaxRuleset } from '@/lib/erp/vat/ruleset';
import { rulesetHash } from '@/lib/erp/vat/hash';
import { isErpRecordId } from './policy';

/** The states in which a package's figures have left the preparer's hands. */
export const FROZEN_PACKAGE_STATUSES = ['APPROVED', 'RECEIVED', 'ACCEPTED'] as const;
/** The states a change of a source sends back. */
export const OPEN_DRAFT_STATUSES = ['DRAFT', 'PENDING_APPROVAL'] as const;

const REF = /^[\p{L}\p{N}][\p{L}\p{N} ._:/#№-]{0,119}$/u;

export function asJson(value: unknown): Prisma.InputJsonValue {
    return value as Prisma.InputJsonValue;
}

/** One tax command per book at a time, with sales, bills and postings: the book's own lock. */
export { lockErpBook as lockTaxBook } from './book-lock';

export async function readTaxBook(db: PrismaTx, ctx: RequestContext, bookId: string) {
    if (!isErpRecordId(bookId)) throw notFound('Book not found.');
    const book = await db.erpBook.findFirst({
        where: { id: bookId, tenantId: ctx.tenantId },
        select: { id: true, code: true, entityLabel: true, taxpayerId: true, vatNumber: true },
    });
    if (!book) throw notFound('Book not found.');
    return book;
}

export function cleanPeriodCode(value: unknown, field = 'periodCode'): string {
    if (typeof value !== 'string' || !isPeriodCode(value)) throw badRequest('A period is written YYYY-MM.', { reason: 'ERP_FIELD_INVALID', field });
    return value;
}

/** The dated rules of a period, or a refusal: no rules, no package. */
export function rulesOfPeriod(periodCode: string): { ruleset: ErpTaxRuleset; hash: string } {
    const ruleset = rulesetForPeriod(periodCode);
    if (!ruleset) throw new ConflictError('No reviewed VAT rules cover this period.', { reason: 'ERP_TAX_NO_RULES', periodCode });
    return { ruleset, hash: rulesetHash(ruleset) };
}

export function cleanTaxRef(value: unknown, field: string): string {
    const v = typeof value === 'string' ? sanitizePlainText(value).trim() : '';
    if (looksLikeSecret(v)) throw badRequest('A secret is never stored here, only a reference to it.', { reason: 'ERP_SECRET_REFUSED', field });
    if (!REF.test(v)) throw badRequest('A reference is 1 to 120 letters, digits or ._:/#№-.', { reason: 'ERP_FIELD_INVALID', field });
    return v;
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
    if (!(allowed as readonly unknown[]).includes(value)) throw badRequest('This is not one of the listed codes.', { reason: 'ERP_FIELD_INVALID', field });
    return value as T;
}

/** A moment's calendar day in Sofia, where НАП's days are counted. */
export function sofiaDay(at: Date): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export interface FrozenPackage {
    readonly id: string;
    readonly periodCode: string;
    readonly taxService: string;
    readonly packageStatus: string;
    readonly approvedAt: Date | null;
}

/**
 * The book's packages whose figures are frozen, optionally of one period. The
 * order is total: an audit file hashes these ids in the order it reads them, so
 * a month's VAT return and VIES statement, both at revision 1, must never swap
 * places. The service comes after the revision, not before it, because every
 * month that already had one order keeps it, and so keeps its stored hash.
 */
export async function frozenPackagesInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode?: string): Promise<FrozenPackage[]> {
    return db.erpTaxPackage.findMany({
        where: { tenantId, bookId, packageStatus: { in: [...FROZEN_PACKAGE_STATUSES] }, ...(periodCode ? { periodCode } : {}) },
        select: { id: true, periodCode: true, taxService: true, packageStatus: true, approvedAt: true },
        orderBy: [{ periodCode: 'asc' }, { revision: 'asc' }, { taxService: 'asc' }, { id: 'asc' }],
        take: 1000,
    });
}

/**
 * Send back the drafts a changed source affects. The caller holds the book's
 * lock. A frozen package is never touched: its figures stay as filed.
 */
export async function invalidateDraftsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    bookId: string,
    where: Prisma.ErpTaxPackageWhereInput,
    now = new Date(),
): Promise<string[]> {
    const drafts = await db.erpTaxPackage.findMany({
        where: { ...where, tenantId: ctx.tenantId, bookId, packageStatus: { in: [...OPEN_DRAFT_STATUSES] } },
        select: { id: true, version: true, taxService: true, periodCode: true, revision: true },
        take: 200,
    });
    for (const draft of drafts) {
        await db.erpTaxPackage.updateMany({
            where: { id: draft.id, tenantId: ctx.tenantId, version: draft.version },
            data: {
                packageStatus: 'INVALIDATED', closedCode: 'SOURCE_CHANGED', closedAt: now, closedByUserId: ctx.userId ?? null, version: draft.version + 1,
            },
        });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_PACKAGE_INVALIDATED', entityType: 'ErpTaxPackage', entityId: draft.id,
            detailsJson: {
                category: 'custom', event: 'erp_tax_package_invalidated', bookId, service: draft.taxService,
                periodCode: draft.periodCode, revision: draft.revision, closedCode: 'SOURCE_CHANGED',
            },
        });
    }
    return drafts.map((d) => d.id);
}

/** Whether an approved, received or accepted package reports the document. */
export async function reportedInFrozenPackageInTx(
    db: PrismaTx, tenantId: string, bookId: string, sourceKind: 'SALES_DOCUMENT' | 'SUPPLIER_BILL', sourceId: string,
): Promise<boolean> {
    const entries = await db.erpTaxEntry.findMany({ where: { tenantId, bookId, sourceKind, sourceId }, select: { id: true }, orderBy: { id: 'asc' }, take: 200 });
    if (entries.length === 0) return false;
    const reported = await db.erpTaxPackage.findFirst({
        where: { tenantId, bookId, packageStatus: { in: [...FROZEN_PACKAGE_STATUSES] }, entryIds: { hasSome: entries.map((e) => e.id) } }, select: { id: true },
    });
    return reported !== null;
}
