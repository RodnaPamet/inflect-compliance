/**
 * An ERP book's chart of accounts and dimension values (Inflect Business
 * P15.1a).
 *
 * Every verb asks the ERP module gate and one `erp_accounting.*` key first.
 * Reading takes `view`; keeping the chart takes `accounting_manage`. Lifting
 * an account's restriction loosens a control, so it takes
 * `accounting_approve` and a person.
 *
 * What an account IS never changes once it exists (code, nature, kind,
 * parent, currency, control kind, first day; a trigger holds it): a wrong
 * account is closed with a last day and replaced. Creating an account whose
 * code exists with the same definition returns it (`replayed`); a different
 * definition under the code is a 409.
 *
 * @module usecases/erp/ledger-accounts
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import {
    CURRENCY_CODE,
    DIMENSION_CODE,
    ERP_ACCOUNT_KINDS,
    ERP_ACCOUNT_NATURES,
    ERP_CONTROL_KINDS,
    ERP_DIMENSIONS,
    normaliseAccountCode,
    sortDimensions,
    STATEMENT_LINE,
    type ErpAccountKindValue,
    type ErpAccountNatureValue,
    type ErpControlKindValue,
    type ErpDimensionValueKind,
} from '@/lib/erp/ledger';
import { ERP_STARTER_CHART } from '@/lib/erp/starter-chart';
import { assertErp, assertErpPerson, erpStaleVersion, isErpRecordId } from './policy';

/** The most accounts one list returns; one more is read to say `truncated`. */
export const ERP_CHART_LIST_MAX = 2000;

const accountSelect = {
    id: true, bookId: true, code: true, label: true, nature: true, kind: true, parentId: true,
    currency: true, controlKind: true, restricted: true, requiredDimensions: true, statementLine: true,
    effectiveFrom: true, effectiveTo: true, version: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpAccountSelect;

const dimensionSelect = {
    id: true, bookId: true, dimension: true, code: true, label: true, active: true, version: true,
    createdAt: true, updatedAt: true,
} satisfies Prisma.ErpDimensionValueSelect;

type AccountRow = Prisma.ErpAccountGetPayload<{ select: typeof accountSelect }>;

export function accountView(a: AccountRow) {
    return {
        ...a,
        effectiveFrom: dateAsDay(a.effectiveFrom),
        effectiveTo: a.effectiveTo ? dateAsDay(a.effectiveTo) : null,
    };
}
export type ErpAccountView = ReturnType<typeof accountView>;

function invalid(field: string, message: string): never {
    throw badRequest(message, { reason: 'ERP_FIELD_INVALID', field });
}

function cleanLabel(raw: unknown, max: number): string {
    const label = sanitizePlainText(typeof raw === 'string' ? raw : '').trim();
    if (label.length < 1 || label.length > max) invalid('label', `A label is 1 to ${max} characters.`);
    return label;
}

function cleanStatementLine(raw: unknown): string | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const line = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    if (!STATEMENT_LINE.test(line)) invalid('statementLine', 'A statement line is BS, PL or OB and a dotted path (BS.A.II.1).');
    return line;
}

function cleanDimensions(raw: unknown): ErpDimensionValueKind[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.some((d) => !(ERP_DIMENSIONS as readonly unknown[]).includes(d))) {
        invalid('requiredDimensions', 'Required dimensions are COST_CENTER, PROJECT or DEPARTMENT.');
    }
    return sortDimensions(raw as string[]);
}

async function readOpenBook(db: PrismaTx, ctx: RequestContext, bookId: string, write: boolean) {
    if (!isErpRecordId(bookId)) throw notFound('Book not found.');
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { id: true, status: true } });
    if (!book) throw notFound('Book not found.');
    if (write && book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
    return book;
}

// ─── Accounts ─────────────────────────────────────────────────────────────

export interface ErpAccountInput {
    code: string;
    label: string;
    nature: ErpAccountNatureValue;
    kind: ErpAccountKindValue;
    /** The code of a PARENT account of the same book. */
    parentCode?: string | null;
    currency?: string | null;
    controlKind?: ErpControlKindValue;
    restricted?: boolean;
    requiredDimensions?: ErpDimensionValueKind[];
    statementLine?: string | null;
    effectiveFrom: string;
    effectiveTo?: string | null;
}

function cleanAccountInput(input: ErpAccountInput) {
    const code = normaliseAccountCode(input.code);
    if (!code) invalid('code', 'An account code is 2 to 8 digits, with up to two analytical parts (411.01).');
    const label = cleanLabel(input.label, 200);
    if (!(ERP_ACCOUNT_NATURES as readonly unknown[]).includes(input.nature)) invalid('nature', 'A nature is DEBIT or CREDIT.');
    if (!(ERP_ACCOUNT_KINDS as readonly unknown[]).includes(input.kind)) invalid('kind', 'A kind is POSTING or PARENT.');
    const controlKind = input.controlKind ?? 'NONE';
    if (!(ERP_CONTROL_KINDS as readonly unknown[]).includes(controlKind)) invalid('controlKind', 'Unknown control kind.');
    const currency = input.currency ? input.currency.trim().toUpperCase() : null;
    if (currency !== null && !CURRENCY_CODE.test(currency)) invalid('currency', 'A currency is a three-letter code.');
    const parentCode = input.parentCode ? normaliseAccountCode(input.parentCode) : null;
    if (input.parentCode && !parentCode) invalid('parentCode', 'A parent code is an account code.');
    if (!isCalendarDay(input.effectiveFrom)) invalid('effectiveFrom', 'A first day is YYYY-MM-DD.');
    const effectiveTo = input.effectiveTo ?? null;
    if (effectiveTo !== null && (!isCalendarDay(effectiveTo) || effectiveTo < input.effectiveFrom)) {
        invalid('effectiveTo', 'A last day is YYYY-MM-DD, not before the first.');
    }
    const restricted = input.restricted === true;
    const requiredDimensions = cleanDimensions(input.requiredDimensions);
    if (input.kind === 'PARENT' && (controlKind !== 'NONE' || currency !== null || restricted || requiredDimensions.length > 0)) {
        invalid('kind', 'A parent account groups others: it has no control kind, currency, restriction or required dimension.');
    }
    return {
        code: code as string, label, nature: input.nature, kind: input.kind, parentCode, currency, controlKind,
        restricted, requiredDimensions, statementLine: cleanStatementLine(input.statementLine),
        effectiveFrom: input.effectiveFrom, effectiveTo,
    };
}

/** Whether a stored account has exactly the definition asked for. */
function sameDefinition(a: ErpAccountView, parentCode: string | null, c: ReturnType<typeof cleanAccountInput>, parentIdOfCode: string | null): boolean {
    return a.label === c.label && a.nature === c.nature && a.kind === c.kind && a.currency === c.currency
        && a.controlKind === c.controlKind && a.restricted === c.restricted
        && a.requiredDimensions.join(',') === c.requiredDimensions.join(',')
        && a.statementLine === c.statementLine && a.effectiveFrom === c.effectiveFrom && a.effectiveTo === c.effectiveTo
        && a.parentId === parentIdOfCode && (parentCode === null) === (parentIdOfCode === null);
}

/** Add an account to a book's chart. */
export async function createErpAccount(ctx: RequestContext, bookId: string, input: ErpAccountInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpAccount', bookId);
    const c = cleanAccountInput(input);
    return runInTenantContext(ctx, async (db) => {
        await readOpenBook(db, ctx, bookId, true);
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-chart:${bookId}`);
        let parentId: string | null = null;
        if (c.parentCode) {
            const parent = await db.erpAccount.findFirst({ where: { tenantId: ctx.tenantId, bookId, code: c.parentCode }, select: { id: true, kind: true } });
            if (!parent || parent.kind !== 'PARENT') {
                throw badRequest('A parent is a PARENT account of the same book.', { reason: 'ERP_ACCOUNT_PARENT_INVALID' });
            }
            parentId = parent.id;
        }
        const existing = await db.erpAccount.findFirst({ where: { tenantId: ctx.tenantId, bookId, code: c.code }, select: accountSelect });
        if (existing) {
            const view = accountView(existing);
            if (sameDefinition(view, c.parentCode, c, parentId)) return { ...view, replayed: true };
            throw new ConflictError('An account with this code exists.', { reason: 'ERP_ACCOUNT_CODE_TAKEN', accountId: existing.id });
        }
        const created = await db.erpAccount.create({
            data: {
                tenantId: ctx.tenantId, bookId, code: c.code, label: c.label, nature: c.nature, kind: c.kind, parentId,
                currency: c.currency, controlKind: c.controlKind, restricted: c.restricted,
                requiredDimensions: c.requiredDimensions, statementLine: c.statementLine,
                effectiveFrom: dayAsDate(c.effectiveFrom), effectiveTo: c.effectiveTo ? dayAsDate(c.effectiveTo) : null,
                createdByUserId: ctx.userId ?? null,
            },
            select: accountSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_ACCOUNT_CREATED', entityType: 'ErpAccount', entityId: created.id,
            detailsJson: {
                category: 'custom', event: 'erp_account_created', bookId, code: c.code, kind: c.kind,
                nature: c.nature, controlKind: c.controlKind, restricted: c.restricted,
            },
        });
        return { ...accountView(created), replayed: false };
    });
}

/**
 * Add the starter chart to a book: every account of it the book does not have
 * yet, open from the book's first day. Accounts already there are left alone.
 */
export async function installErpStarterChart(ctx: RequestContext, bookId: string) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpAccount', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readOpenBook(db, ctx, bookId, true);
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-chart:${bookId}`);
        const first = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId }, orderBy: { startsOn: 'asc' }, select: { startsOn: true } });
        if (!first) throw new ConflictError('Open the book\'s first month first.', { reason: 'ERP_PERIOD_NOT_OPEN' });
        const held = await db.erpAccount.findMany({
            where: { tenantId: ctx.tenantId, bookId, code: { in: ERP_STARTER_CHART.map((a) => a.code) } }, select: { code: true }, take: ERP_STARTER_CHART.length,
        });
        const has = new Set(held.map((a) => a.code));
        const missing = ERP_STARTER_CHART.filter((a) => !has.has(a.code));
        if (missing.length > 0) {
            await db.erpAccount.createMany({
                data: missing.map((a) => ({
                    tenantId: ctx.tenantId, bookId, ...a, kind: 'POSTING' as const, restricted: false, requiredDimensions: [], effectiveFrom: first.startsOn, createdByUserId: ctx.userId ?? null,
                })),
            });
            await logEvent(db, ctx, {
                action: 'ERP_CHART_STARTED', entityType: 'ErpBook', entityId: bookId,
                detailsJson: { category: 'custom', event: 'erp_chart_started', codes: missing.map((a) => a.code) },
            });
        }
        return { created: missing.length, kept: has.size };
    });
}

export interface ErpAccountChange {
    expectedVersion: number;
    label?: string;
    statementLine?: string | null;
    restricted?: boolean;
    requiredDimensions?: ErpDimensionValueKind[];
    effectiveTo?: string | null;
}

/**
 * Change an account's label, mapping, restriction, required dimensions or
 * last day. Lifting a restriction takes `accounting_approve` and a person.
 */
export async function updateErpAccount(ctx: RequestContext, accountId: string, change: ErpAccountChange) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpAccount', accountId);
    if (!isErpRecordId(accountId)) throw notFound('Account not found.');
    if (change.restricted === false) await assertErpPerson(ctx, 'accounting_approve', 'ErpAccount', accountId);
    return runInTenantContext(ctx, async (db) => {
        const current = await db.erpAccount.findFirst({ where: { id: accountId, tenantId: ctx.tenantId }, select: accountSelect });
        if (!current) throw notFound('Account not found.');
        await readOpenBook(db, ctx, current.bookId, true);
        if (current.version !== change.expectedVersion) throw erpStaleVersion('account', accountView(current));
        const data: Prisma.ErpAccountUpdateInput = {};
        const changed: string[] = [];
        if (change.label !== undefined) { data.label = cleanLabel(change.label, 200); changed.push('label'); }
        if (change.statementLine !== undefined) { data.statementLine = cleanStatementLine(change.statementLine); changed.push('statementLine'); }
        if (change.restricted !== undefined) {
            if (current.kind === 'PARENT' && change.restricted) invalid('restricted', 'A parent account takes no line to restrict.');
            data.restricted = change.restricted; changed.push('restricted');
        }
        if (change.requiredDimensions !== undefined) {
            const dims = cleanDimensions(change.requiredDimensions);
            if (current.kind === 'PARENT' && dims.length > 0) invalid('requiredDimensions', 'A parent account takes no line.');
            data.requiredDimensions = dims; changed.push('requiredDimensions');
        }
        if (change.effectiveTo !== undefined) {
            const to = change.effectiveTo;
            if (to !== null && (!isCalendarDay(to) || to < dateAsDay(current.effectiveFrom))) {
                invalid('effectiveTo', 'A last day is YYYY-MM-DD, not before the first.');
            }
            data.effectiveTo = to ? dayAsDate(to) : null; changed.push('effectiveTo');
        }
        if (changed.length === 0) return { ...accountView(current), replayed: true };
        data.version = current.version + 1;
        const updated = await db.erpAccount.update({ where: { id: current.id }, data, select: accountSelect });
        await logEvent(db, ctx, {
            action: 'ERP_ACCOUNT_CHANGED', entityType: 'ErpAccount', entityId: updated.id,
            detailsJson: { category: 'custom', event: 'erp_account_changed', bookId: updated.bookId, code: updated.code, changed, restricted: updated.restricted },
        });
        return { ...accountView(updated), replayed: false };
    });
}

/** One account. */
export async function getErpAccount(ctx: RequestContext, accountId: string) {
    await assertErp(ctx, 'view', 'ErpAccount', accountId);
    if (!isErpRecordId(accountId)) throw notFound('Account not found.');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.erpAccount.findFirst({ where: { id: accountId, tenantId: ctx.tenantId }, select: accountSelect });
        if (!row) throw notFound('Account not found.');
        return accountView(row);
    });
}

/** A book's chart, by code. Reads one past the cap to say `truncated`. */
export async function listErpAccounts(ctx: RequestContext, bookId: string, filter: { kind?: ErpAccountKindValue; controlKind?: ErpControlKindValue } = {}) {
    await assertErp(ctx, 'view', 'ErpAccount', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readOpenBook(db, ctx, bookId, false);
        const where: Prisma.ErpAccountWhereInput = { tenantId: ctx.tenantId, bookId };
        if (filter.kind) where.kind = filter.kind;
        if (filter.controlKind) where.controlKind = filter.controlKind;
        const rows = await db.erpAccount.findMany({ where, orderBy: { code: 'asc' }, take: ERP_CHART_LIST_MAX + 1, select: accountSelect });
        return { items: rows.slice(0, ERP_CHART_LIST_MAX).map(accountView), truncated: rows.length > ERP_CHART_LIST_MAX };
    });
}

// ─── Dimension values ─────────────────────────────────────────────────────

/** Add a value a dimension may take in a book. The same value again replays it. */
export async function createErpDimensionValue(ctx: RequestContext, bookId: string, input: { dimension: ErpDimensionValueKind; code: string; label: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpDimensionValue', bookId);
    if (!(ERP_DIMENSIONS as readonly unknown[]).includes(input.dimension)) invalid('dimension', 'A dimension is COST_CENTER, PROJECT or DEPARTMENT.');
    const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    if (!DIMENSION_CODE.test(code)) invalid('code', 'A value code is 1 to 20 capitals, digits, - or _.');
    const label = cleanLabel(input.label, 120);
    return runInTenantContext(ctx, async (db) => {
        await readOpenBook(db, ctx, bookId, true);
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-chart:${bookId}`);
        const existing = await db.erpDimensionValue.findFirst({ where: { tenantId: ctx.tenantId, bookId, dimension: input.dimension, code }, select: dimensionSelect });
        if (existing) {
            if (existing.label === label) return { ...existing, replayed: true };
            throw new ConflictError('This value exists with another label.', { reason: 'ERP_DIMENSION_VALUE_TAKEN', valueId: existing.id });
        }
        const created = await db.erpDimensionValue.create({
            data: { tenantId: ctx.tenantId, bookId, dimension: input.dimension, code, label, createdByUserId: ctx.userId ?? null },
            select: dimensionSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_DIMENSION_VALUE_CREATED', entityType: 'ErpDimensionValue', entityId: created.id,
            detailsJson: { category: 'custom', event: 'erp_dimension_value_created', bookId, dimension: input.dimension, code },
        });
        return { ...created, replayed: false };
    });
}

/** Rename a value, or switch it off for new lines (posted lines keep it). */
export async function updateErpDimensionValue(ctx: RequestContext, valueId: string, change: { expectedVersion: number; label?: string; active?: boolean }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpDimensionValue', valueId);
    if (!isErpRecordId(valueId)) throw notFound('Dimension value not found.');
    return runInTenantContext(ctx, async (db) => {
        const current = await db.erpDimensionValue.findFirst({ where: { id: valueId, tenantId: ctx.tenantId }, select: dimensionSelect });
        if (!current) throw notFound('Dimension value not found.');
        await readOpenBook(db, ctx, current.bookId, true);
        if (current.version !== change.expectedVersion) throw erpStaleVersion('dimension value', current);
        const data: Prisma.ErpDimensionValueUpdateInput = {};
        if (change.label !== undefined) data.label = cleanLabel(change.label, 120);
        if (change.active !== undefined) data.active = change.active;
        if (Object.keys(data).length === 0) return { ...current, replayed: true };
        data.version = current.version + 1;
        const updated = await db.erpDimensionValue.update({ where: { id: current.id }, data, select: dimensionSelect });
        await logEvent(db, ctx, {
            action: 'ERP_DIMENSION_VALUE_CHANGED', entityType: 'ErpDimensionValue', entityId: updated.id,
            detailsJson: { category: 'custom', event: 'erp_dimension_value_changed', bookId: updated.bookId, dimension: updated.dimension, code: updated.code, active: updated.active },
        });
        return { ...updated, replayed: false };
    });
}

/** A book's dimension values, by dimension and code. */
export async function listErpDimensionValues(ctx: RequestContext, bookId: string, filter: { dimension?: ErpDimensionValueKind } = {}) {
    await assertErp(ctx, 'view', 'ErpDimensionValue', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readOpenBook(db, ctx, bookId, false);
        const rows = await db.erpDimensionValue.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(filter.dimension ? { dimension: filter.dimension } : {}) },
            orderBy: [{ dimension: 'asc' }, { code: 'asc' }],
            take: ERP_CHART_LIST_MAX + 1,
            select: dimensionSelect,
        });
        return { items: rows.slice(0, ERP_CHART_LIST_MAX), truncated: rows.length > ERP_CHART_LIST_MAX };
    });
}
