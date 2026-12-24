/**
 * The dated VAT rules, who reviewed them, a year's credit coefficient and
 * the filer named in the files (Inflect Business P17.1).
 *
 * The rules are part of the build. An accountant's opinion on them is a
 * record here, written once: until the newest one approves the exact rules,
 * no package goes past draft.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { unencodable } from '@/lib/erp/vat/cp1251';
import { RETURN_BOXES } from '@/lib/erp/vat/ruleset';
import type { TaxFiler } from '@/lib/erp/vat/layouts';
import { taxDeadline } from '@/lib/erp/vat/deadline';
import { assertErp, assertErpPerson, holdsErpKey, isErpPerson } from './policy';
import { cleanPeriodCode, cleanTaxRef, lockTaxBook, oneOf, readTaxBook, rulesOfPeriod } from './tax-support';

const reviewSelect = {
    id: true, rulesetVersion: true, rulesetHash: true, reviewOutcome: true, opinionRef: true, reviewedByUserId: true, createdAt: true,
} as const;

/** The rules of a period, the newest opinion on them and the period's deadline. */
export async function getErpTaxRules(ctx: RequestContext, input: { bookId: string; periodCode: string }) {
    await assertErp(ctx, 'view', 'ErpTaxRulesetReview', input.bookId);
    const periodCode = cleanPeriodCode(input.periodCode);
    const { ruleset, hash } = rulesOfPeriod(periodCode);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const reviews = await db.erpTaxRulesetReview.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, rulesetVersion: ruleset.version }, orderBy: { createdAt: 'desc' }, take: 20, select: reviewSelect,
        });
        const current = reviews.find((r) => r.rulesetHash === hash) ?? null;
        return {
            bookId: book.id, periodCode, version: ruleset.version, hash, periodsFrom: ruleset.periodsFrom, periodsTo: ruleset.periodsTo,
            retrievedOn: ruleset.retrievedOn, rounding: ruleset.rounding, codes: ruleset.codes, sources: ruleset.sources,
            openQuestions: ruleset.openQuestions, boxes: RETURN_BOXES, deadline: taxDeadline(ruleset, periodCode),
            approved: current?.reviewOutcome === 'APPROVED', reviews,
            can: { review: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve') },
        };
    });
}

/** Record an accountant's opinion on the exact rules shown. */
export async function reviewErpTaxRules(
    ctx: RequestContext,
    input: { bookId: string; periodCode: string; rulesetHash: string; reviewOutcome: 'APPROVED' | 'REFUSED'; opinionRef: string },
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpTaxRulesetReview', input.bookId);
    const { ruleset, hash } = rulesOfPeriod(cleanPeriodCode(input.periodCode));
    const reviewOutcome = oneOf(input.reviewOutcome, ['APPROVED', 'REFUSED'] as const, 'reviewOutcome');
    const opinionRef = cleanTaxRef(input.opinionRef, 'opinionRef');
    if (input.rulesetHash !== hash) {
        throw new ConflictError('These are not the VAT rules in force. Read them again.', { reason: 'ERP_TAX_RULES_CHANGED', hash });
    }
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const last = await db.erpTaxRulesetReview.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, rulesetVersion: ruleset.version, rulesetHash: hash }, orderBy: { createdAt: 'desc' }, select: reviewSelect,
        });
        if (last && last.reviewOutcome === reviewOutcome && last.opinionRef === opinionRef && last.reviewedByUserId === ctx.userId) {
            return { ...last, replayed: true };
        }
        const row = await db.erpTaxRulesetReview.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, rulesetVersion: ruleset.version, rulesetHash: hash, reviewOutcome, opinionRef,
                reviewedByUserId: ctx.userId as string,
            },
            select: reviewSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_RULES_REVIEWED', entityType: 'ErpTaxRulesetReview', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_tax_rules_reviewed', bookId: book.id, rulesetVersion: ruleset.version, rulesetHash: hash, reviewOutcome },
        });
        return { ...row, replayed: false };
    });
}

// ─── The partial credit coefficient ───────────────────────────────────────

const coefficientSelect = {
    id: true, taxYear: true, revision: true, coefficientBp: true, calculationRef: true, recordedByUserId: true, createdAt: true,
} as const;

export async function listErpTaxCoefficients(ctx: RequestContext, input: { bookId: string }) {
    await assertErp(ctx, 'view', 'ErpTaxCoefficient', input.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const rows = await db.erpTaxCoefficient.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: [{ taxYear: 'desc' }, { revision: 'desc' }], take: 100, select: coefficientSelect,
        });
        return { rows, can: { record: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve') } };
    });
}

/** Record the coefficient a year's partial credit uses: a new revision each time. */
export async function recordErpTaxCoefficient(
    ctx: RequestContext,
    input: { bookId: string; taxYear: number; coefficientBp: number; calculationRef: string },
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpTaxCoefficient', input.bookId);
    if (!Number.isInteger(input.taxYear) || input.taxYear < 2025 || input.taxYear > 2100) throw badRequest('A tax year is a four-digit year from 2025.', { reason: 'ERP_FIELD_INVALID', field: 'taxYear' });
    if (!Number.isInteger(input.coefficientBp) || input.coefficientBp < 0 || input.coefficientBp > 10000 || input.coefficientBp % 100 !== 0) {
        throw badRequest('A coefficient is 0.00 to 1.00 with two decimals.', { reason: 'ERP_FIELD_INVALID', field: 'coefficientBp' });
    }
    const calculationRef = cleanTaxRef(input.calculationRef, 'calculationRef');
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const last = await db.erpTaxCoefficient.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, taxYear: input.taxYear }, orderBy: { revision: 'desc' }, select: coefficientSelect,
        });
        if (last && last.coefficientBp === input.coefficientBp && last.calculationRef === calculationRef) return { ...last, replayed: true };
        const row = await db.erpTaxCoefficient.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, taxYear: input.taxYear, revision: (last?.revision ?? 0) + 1,
                coefficientBp: input.coefficientBp, calculationRef, recordedByUserId: ctx.userId as string,
            },
            select: coefficientSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_COEFFICIENT_RECORDED', entityType: 'ErpTaxCoefficient', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_tax_coefficient_recorded', bookId: book.id, taxYear: row.taxYear, revision: row.revision, coefficientBp: row.coefficientBp },
        });
        return { ...row, replayed: false };
    });
}

// ─── The filer ────────────────────────────────────────────────────────────

export type ErpTaxFilerInput = Omit<TaxFiler, 'vatNumber'>;

function cleanLine(value: unknown, field: string, max: number): string {
    const v = typeof value === 'string' ? sanitizePlainText(value).replace(/\s+/g, ' ').trim() : '';
    if (v.length < 1 || v.length > max) throw badRequest('This text is required and has a maximum length.', { reason: 'ERP_FIELD_INVALID', field, max });
    if (unencodable(v).length > 0) throw badRequest('The files take Bulgarian and Latin letters only.', { reason: 'ERP_TAX_TEXT_NOT_ENCODABLE', field });
    return v;
}

function cleanFiler(vatNumber: string, input: ErpTaxFilerInput): TaxFiler {
    if (typeof input.submitterId !== 'string' || !/^[0-9]{10}$/.test(input.submitterId)) {
        throw badRequest('The submitter is identified by ten digits.', { reason: 'ERP_FIELD_INVALID', field: 'submitterId' });
    }
    if (typeof input.submitterPostcode !== 'string' || !/^[0-9]{4}$/.test(input.submitterPostcode)) {
        throw badRequest('A postcode is four digits.', { reason: 'ERP_FIELD_INVALID', field: 'submitterPostcode' });
    }
    return {
        vatNumber, legalName: cleanLine(input.legalName, 'legalName', 150), address: cleanLine(input.address, 'address', 200),
        submitterId: input.submitterId, submitterName: cleanLine(input.submitterName, 'submitterName', 150),
        submitterCity: cleanLine(input.submitterCity, 'submitterCity', 50), submitterPostcode: input.submitterPostcode,
        submitterAddress: cleanLine(input.submitterAddress, 'submitterAddress', 150),
        submitterCapacity: oneOf(input.submitterCapacity, ['A', 'R'] as const, 'submitterCapacity'),
    };
}

/** What a page shows of the filer: the personal number by its last four digits only. */
function filerView(row: { id: string; revision: number; taxFilerJson: string; createdAt: Date }) {
    const { submitterId, ...filer } = JSON.parse(row.taxFilerJson) as TaxFiler;
    return { id: row.id, revision: row.revision, createdAt: row.createdAt, ...filer, submitterIdEnding: submitterId.slice(-4) };
}

const filerSelect = { id: true, revision: true, taxFilerJson: true, createdAt: true } as const;

/** The filer named in the files. Read by the people who prepare or approve them. */
export async function getErpTaxFiler(ctx: RequestContext, input: { bookId: string }) {
    await assertErpPerson(ctx, holdsErpKey(ctx, 'accounting_approve') ? 'accounting_approve' : 'accounting_manage', 'ErpTaxFilerProfile', input.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const row = await db.erpTaxFilerProfile.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: { revision: 'desc' }, select: filerSelect,
        });
        return { bookVatNumber: book.vatNumber, filer: row ? filerView(row) : null, can: { edit: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') } };
    });
}

/** Write the filer's next revision. A package keeps the revision it was made with. */
export async function saveErpTaxFiler(ctx: RequestContext, input: { bookId: string; expectedRevision: number; filer: ErpTaxFilerInput }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpTaxFilerProfile', input.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        if (!book.vatNumber) throw new ConflictError('The book has no VAT number.', { reason: 'ERP_TAX_BOOK_VAT_NUMBER' });
        const taxFilerJson = JSON.stringify(cleanFiler(book.vatNumber, input.filer));
        await lockTaxBook(db, book.id);
        const last = await db.erpTaxFilerProfile.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id }, orderBy: { revision: 'desc' }, select: filerSelect,
        });
        if (last?.taxFilerJson === taxFilerJson) return { ...filerView(last), replayed: true };
        if ((last?.revision ?? 0) !== input.expectedRevision) {
            throw new ConflictError('The filer changed since it was read. Read it again and repeat the change.', { reason: 'ERP_STALE_VERSION', revision: last?.revision ?? 0 });
        }
        const row = await db.erpTaxFilerProfile.create({
            data: { tenantId: ctx.tenantId, bookId: book.id, revision: input.expectedRevision + 1, taxFilerJson, createdByUserId: ctx.userId as string },
            select: filerSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_FILER_SAVED', entityType: 'ErpTaxFilerProfile', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_tax_filer_saved', bookId: book.id, revision: row.revision },
        });
        return { ...filerView(row), replayed: false };
    });
}
