/**
 * ERP's master records (Inflect Business P14.1): customers, suppliers, their
 * tax registrations, units and items, written directly here or by an import.
 *
 * Rules a careless edit undoes:
 * - A supplier is the Vendor register's counterparty, never a second register.
 *   `vendorId` names a live Vendor of this workspace and, once set, never
 *   moves (trigger). Creating an UNLINKED supplier whose name matches a live
 *   Vendor is refused (`ERP_SUPPLIER_VENDOR_MATCH`, naming the vendor) until
 *   the caller links it, or says in so many words that it is another party
 *   (`notTheVendor`). The Vendor register keeps risk, assessments and
 *   contacts; the supplier keeps the legal name as invoiced, its tax
 *   registrations, payment terms, currency and its ERP status.
 * - Numbers are allocated under an advisory lock per workspace and kind, and
 *   never change (trigger).
 * - A registration is never rewritten: it is ended (`validTo`) and a new one
 *   is written; one live registration per kind, country and number in the
 *   workspace (partial unique), so a second party claiming a VAT number is a
 *   409 naming the holder, never two records.
 * - Names are a person column (a sole trader's name is a person's): no audit
 *   row carries one.
 */
import type { ErpItemKind, ErpPartyKind, ErpRecordSource, ErpRecordStatus, ErpTaxRegistrationKind, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { erpCountryCode, erpCurrency, erpDecimal, erpNameKey, erpRegistrationNumber } from '@/lib/erp/normalize';
import { withPartyFactsInTx } from './party-facts';
import { assertErp, erpPageSize, erpStaleVersion, isErpRecordId } from './policy';
import { escapeLike } from '@/lib/db/like-text';

// ─── Shapes ──────────────────────────────────────────────────────────────

export interface ErpPartyInput {
    legalName: string;
    partyKind?: ErpPartyKind;
    countryCode: string;
    currency?: string;
}

export interface ErpSupplierInput extends ErpPartyInput {
    paymentTermsDays?: number;
    vendorId?: string | null;
    /** The caller confirms the supplier is not the matching Vendor. */
    notTheVendor?: boolean;
}

export interface ErpUnitInput {
    unitCode: string;
    unitLabel: string;
    quantityDecimals?: number;
}

export interface ErpItemInput {
    sku: string;
    itemLabel: string;
    itemKind?: ErpItemKind;
    unitId: string;
    listPrice: string;
    currency?: string;
    vatRateBp: number;
}

export interface ErpTaxRegistrationInput {
    registrationKind: ErpTaxRegistrationKind;
    countryCode: string;
    registrationNumber: string;
    validFrom: string;
}

const customerSelect = {
    id: true, customerNumber: true, legalName: true, partyKind: true, countryCode: true, currency: true,
    status: true, source: true, version: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpCustomerSelect;

const supplierSelect = {
    id: true, supplierNumber: true, legalName: true, partyKind: true, countryCode: true, currency: true,
    paymentTermsDays: true, vendorId: true, status: true, source: true, version: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpSupplierSelect;

const registrationSelect = {
    id: true, customerId: true, supplierId: true, registrationKind: true, countryCode: true,
    registrationNumber: true, validFrom: true, validTo: true, createdAt: true,
} satisfies Prisma.ErpTaxRegistrationSelect;

const unitSelect = {
    id: true, unitCode: true, unitLabel: true, quantityDecimals: true, active: true, version: true,
} satisfies Prisma.ErpUnitSelect;

const itemSelect = {
    id: true, sku: true, itemLabel: true, itemKind: true, unitId: true, listPrice: true, currency: true,
    vatRateBp: true, status: true, source: true, version: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpItemSelect;

export type ErpCustomerView = Prisma.ErpCustomerGetPayload<{ select: typeof customerSelect }>;
export type ErpSupplierView = Prisma.ErpSupplierGetPayload<{ select: typeof supplierSelect }>;
export type ErpItemView = Prisma.ErpItemGetPayload<{ select: typeof itemSelect }>;

// ─── Validation ─────────────────────────────────────────────────────────────

function cleanName(value: unknown, field: string, max = 300): string {
    const text = typeof value === 'string' ? sanitizePlainText(value).replace(/\s+/g, ' ').trim() : '';
    if (text.length < 1 || text.length > max) {
        throw badRequest(`${field} must be 1 to ${max} characters.`, { reason: 'ERP_FIELD_INVALID', field });
    }
    return text;
}

function country(value: unknown): string {
    const code = erpCountryCode(typeof value === 'string' ? value : null);
    if (!code) throw badRequest('A two-letter country code is required.', { reason: 'ERP_FIELD_INVALID', field: 'countryCode' });
    return code;
}

function currency(value: unknown): string {
    const code = erpCurrency(typeof value === 'string' ? value : 'EUR');
    if (!code) throw badRequest('A three-letter currency code is required.', { reason: 'ERP_FIELD_INVALID', field: 'currency' });
    return code;
}

/** A calendar date `YYYY-MM-DD` as its UTC midnight. */
export function erpDateOnly(value: unknown, field: string): Date {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw badRequest(`${field} must be a date (YYYY-MM-DD).`, { reason: 'ERP_FIELD_INVALID', field });
    }
    const date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        throw badRequest(`${field} is not a calendar date.`, { reason: 'ERP_FIELD_INVALID', field });
    }
    return date;
}

/** Normalised customer fields; exported for the import's plan. */
export function erpPartyFields(input: ErpPartyInput): { legalName: string; legalNameKey: string; partyKind: ErpPartyKind; countryCode: string; currency: string } {
    const legalName = cleanName(input.legalName, 'legalName');
    return {
        legalName,
        legalNameKey: erpNameKey(legalName),
        partyKind: input.partyKind ?? 'COMPANY',
        countryCode: country(input.countryCode),
        currency: currency(input.currency),
    };
}

function paymentTerms(value: unknown): number {
    const days = value === undefined ? 30 : value;
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > 365) {
        throw badRequest('Payment terms are 0 to 365 days.', { reason: 'ERP_FIELD_INVALID', field: 'paymentTermsDays' });
    }
    return days;
}

/** Normalised item fields (the unit is checked by the caller). */
export function erpItemFields(input: ErpItemInput): Omit<Prisma.ErpItemUncheckedCreateInput, 'tenantId'> {
    const sku = typeof input.sku === 'string' ? input.sku.trim() : '';
    if (!/^[A-Za-z0-9._/-]{1,40}$/.test(sku)) {
        throw badRequest('An SKU is 1 to 40 letters, digits, dots, dashes, slashes or underscores.', { reason: 'ERP_FIELD_INVALID', field: 'sku' });
    }
    const itemLabel = cleanName(input.itemLabel, 'itemLabel');
    const listPrice = erpDecimal(input.listPrice);
    if (listPrice === null) throw badRequest('A price is decimal text with up to six decimals.', { reason: 'ERP_FIELD_INVALID', field: 'listPrice' });
    if (!Number.isInteger(input.vatRateBp) || input.vatRateBp < 0 || input.vatRateBp > 10000) {
        throw badRequest('A VAT rate is 0 to 10000 basis points.', { reason: 'ERP_FIELD_INVALID', field: 'vatRateBp' });
    }
    if (!isErpRecordId(input.unitId)) throw badRequest('A unit is required.', { reason: 'ERP_FIELD_INVALID', field: 'unitId' });
    return {
        sku,
        itemLabel,
        itemLabelKey: erpNameKey(itemLabel),
        itemKind: input.itemKind ?? 'GOODS',
        unitId: input.unitId,
        listPrice,
        currency: currency(input.currency),
        vatRateBp: input.vatRateBp,
    };
}

// ─── Numbering ─────────────────────────────────────────────────────────────

/**
 * One writer at a time per workspace for what must be held by one record: a
 * live registration number, a linked vendor, a SKU, a unit code. Taken before
 * the read that decides, so the loser of a race is told who holds it. Every
 * path takes it before a number lock.
 */
export async function lockErpMasterRecords(db: PrismaTx, tenantId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-master-records:${tenantId}`);
}

async function nextNumber(db: PrismaTx, tenantId: string, kind: 'customer' | 'supplier'): Promise<number> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-${kind}-number:${tenantId}`);
    if (kind === 'customer') {
        const agg = await db.erpCustomer.aggregate({ where: { tenantId }, _max: { customerNumber: true } });
        return (agg._max.customerNumber ?? 0) + 1;
    }
    const agg = await db.erpSupplier.aggregate({ where: { tenantId }, _max: { supplierNumber: true } });
    return (agg._max.supplierNumber ?? 0) + 1;
}

// ─── Customers ─────────────────────────────────────────────────────────────

/** Write a customer inside the caller's transaction (direct or import). */
export async function insertErpCustomerInTx(
    db: PrismaTx, ctx: RequestContext, fields: ReturnType<typeof erpPartyFields>, source: ErpRecordSource,
): Promise<ErpCustomerView> {
    const customerNumber = await nextNumber(db, ctx.tenantId, 'customer');
    return db.erpCustomer.create({
        data: { tenantId: ctx.tenantId, customerNumber, ...fields, source, createdByUserId: ctx.userId ?? null },
        select: customerSelect,
    });
}

/** The numbers a new party is registered under, written with it or not at all. */
async function insertRegistrations(db: PrismaTx, ctx: RequestContext, party: ErpPartyRef, inputs: readonly ErpTaxRegistrationInput[] | undefined) {
    for (const f of (inputs ?? []).slice(0, 5).map(erpRegistrationFields)) await insertErpRegistrationInTx(db, ctx, party, f); // at most five
}

export async function createErpCustomer(ctx: RequestContext, input: ErpPartyInput & { registrations?: ErpTaxRegistrationInput[] }): Promise<ErpCustomerView> {
    await assertErp(ctx, 'records_manage', 'ErpCustomer');
    const fields = erpPartyFields(input);
    return runInTenantContext(ctx, async (db) => {
        const customer = await insertErpCustomerInTx(db, ctx, fields, 'DIRECT');
        await insertRegistrations(db, ctx, { customerId: customer.id }, input.registrations);
        await logEvent(db, ctx, {
            action: 'ERP_CUSTOMER_CREATED', entityType: 'ErpCustomer', entityId: customer.id,
            detailsJson: { category: 'custom', event: 'erp_customer_created', customerNumber: customer.customerNumber },
        });
        return customer;
    });
}

export interface ErpListQuery {
    q?: string;
    status?: ErpRecordStatus;
    cursor?: string;
    pageSize?: number;
}

/** A list of customers or suppliers. Naming a set of books adds each row's `facts` there. */
export interface ErpPartyListQuery extends ErpListQuery {
    bookId?: string;
}

function pageOf<T extends { id: string }>(rows: T[], take: number): { items: T[]; nextCursor: string | null } {
    const more = rows.length > take;
    const items = more ? rows.slice(0, take) : rows;
    return { items, nextCursor: more ? items[items.length - 1].id : null };
}

export async function listErpCustomers(ctx: RequestContext, query: ErpPartyListQuery = {}) {
    await assertErp(ctx, 'view', 'ErpCustomer');
    const take = erpPageSize(query.pageSize);
    const key = query.q ? erpNameKey(query.q) : '';
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpCustomer.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(query.status ? { status: query.status } : {}),
                ...(key ? { legalNameKey: { contains: escapeLike(key) } } : {}),
            },
            orderBy: [{ customerNumber: 'asc' }, { id: 'asc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: customerSelect,
        });
        const page = pageOf(rows, take);
        return { ...page, items: await withPartyFactsInTx(db, ctx, 'CUSTOMER', query.bookId, page.items) };
    });
}

export async function getErpCustomer(ctx: RequestContext, customerId: string) {
    await assertErp(ctx, 'view', 'ErpCustomer', customerId);
    if (!isErpRecordId(customerId)) throw notFound('Customer not found.');
    return runInTenantContext(ctx, async (db) => {
        const customer = await db.erpCustomer.findFirst({ where: { tenantId: ctx.tenantId, id: customerId }, select: customerSelect });
        if (!customer) throw notFound('Customer not found.');
        const registrations = await db.erpTaxRegistration.findMany({
            where: { tenantId: ctx.tenantId, customerId },
            orderBy: [{ validFrom: 'desc' }, { id: 'asc' }],
            take: 50,
            select: registrationSelect,
        });
        return { customer, registrations };
    });
}

export interface ErpPartyChange {
    expectedVersion: number;
    legalName?: string;
    countryCode?: string;
    currency?: string;
    status?: ErpRecordStatus;
}

export async function updateErpCustomer(ctx: RequestContext, customerId: string, change: ErpPartyChange): Promise<ErpCustomerView> {
    await assertErp(ctx, 'records_manage', 'ErpCustomer', customerId);
    if (!isErpRecordId(customerId)) throw notFound('Customer not found.');
    const data: Prisma.ErpCustomerUpdateManyMutationInput = {};
    if (change.legalName !== undefined) {
        data.legalName = cleanName(change.legalName, 'legalName');
        data.legalNameKey = erpNameKey(data.legalName as string);
    }
    if (change.countryCode !== undefined) data.countryCode = country(change.countryCode);
    if (change.currency !== undefined) data.currency = currency(change.currency);
    if (change.status !== undefined) data.status = change.status;
    return runInTenantContext(ctx, async (db) => {
        const updated = await db.erpCustomer.updateMany({
            where: { tenantId: ctx.tenantId, id: customerId, version: change.expectedVersion },
            data: { ...data, version: { increment: 1 } },
        });
        const latest = await db.erpCustomer.findFirst({ where: { tenantId: ctx.tenantId, id: customerId }, select: customerSelect });
        if (!latest) throw notFound('Customer not found.');
        if (updated.count !== 1) throw erpStaleVersion('customer', latest);
        await logEvent(db, ctx, {
            action: 'ERP_CUSTOMER_UPDATED', entityType: 'ErpCustomer', entityId: customerId,
            detailsJson: { category: 'custom', event: 'erp_customer_updated', changed: Object.keys(data), version: latest.version },
        });
        return latest;
    });
}

// ─── Suppliers ─────────────────────────────────────────────────────────────

/** The live Vendor of this workspace the supplier may name; 409 when there is none. */
async function readLinkableVendor(db: PrismaTx, ctx: RequestContext, vendorId: string): Promise<{ id: string }> {
    const vendor = isErpRecordId(vendorId)
        ? await db.vendor.findFirst({ where: { tenantId: ctx.tenantId, id: vendorId, deletedAt: null }, select: { id: true } })
        : null;
    if (!vendor) {
        throw new ConflictError('That vendor is not in the Vendor register.', { reason: 'ERP_SUPPLIER_VENDOR_UNKNOWN' });
    }
    const holder = await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, vendorId }, select: { id: true } });
    if (holder) {
        throw new ConflictError('Another supplier already names this vendor.', { reason: 'ERP_SUPPLIER_VENDOR_TAKEN', supplierId: holder.id });
    }
    return vendor;
}

/** Vendors read for the duplicate check; a register past this is matched on its oldest. */
const VENDOR_NAMES_READ_MAX = 10_000;

/** Live Vendor ids by the key of their name and of their legal name. */
export type ErpVendorNames = ReadonlyMap<string, readonly string[]>;

/**
 * The Vendor register by name key, for the duplicate check. The register holds
 * no key column, and a database match on the typed name misses an accent or a
 * doubled space, so the keys are compared here. An import reads it once.
 */
export async function readErpVendorNames(db: PrismaTx, ctx: RequestContext): Promise<ErpVendorNames> {
    const vendors = await db.vendor.findMany({
        where: { tenantId: ctx.tenantId, deletedAt: null },
        select: { id: true, name: true, legalName: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: VENDOR_NAMES_READ_MAX,
    });
    const names = new Map<string, string[]>();
    for (const vendor of vendors) {
        for (const key of new Set([erpNameKey(vendor.name), erpNameKey(vendor.legalName)])) {
            if (key) names.set(key, [...(names.get(key) ?? []), vendor.id]);
        }
    }
    return names;
}

/** Live Vendors whose name or legal name keys equal the supplier's: the duplicate check. */
export function matchingVendorIds(names: ErpVendorNames, legalName: string): readonly string[] {
    return names.get(erpNameKey(legalName)) ?? [];
}

/** Normalised supplier fields; the vendor link is decided by the caller. */
export function erpSupplierFields(input: ErpSupplierInput) {
    return { ...erpPartyFields(input), paymentTermsDays: paymentTerms(input.paymentTermsDays) };
}

/** Write a supplier inside the caller's transaction, enforcing the vendor rules. */
export async function insertErpSupplierInTx(
    db: PrismaTx, ctx: RequestContext, input: ErpSupplierInput, source: ErpRecordSource, vendorNames?: ErpVendorNames,
): Promise<ErpSupplierView> {
    const fields = erpSupplierFields(input);
    await lockErpMasterRecords(db, ctx.tenantId);
    let vendorId: string | null = null;
    if (input.vendorId) {
        vendorId = (await readLinkableVendor(db, ctx, input.vendorId)).id;
    } else if (!input.notTheVendor) {
        const matches = matchingVendorIds(vendorNames ?? (await readErpVendorNames(db, ctx)), fields.legalName);
        if (matches.length > 0) {
            throw new ConflictError('A vendor of this name is in the Vendor register. Link the supplier to it, or confirm it is another party.', {
                reason: 'ERP_SUPPLIER_VENDOR_MATCH',
                vendorIds: matches,
            });
        }
    }
    const supplierNumber = await nextNumber(db, ctx.tenantId, 'supplier');
    return db.erpSupplier.create({
        data: { tenantId: ctx.tenantId, supplierNumber, ...fields, vendorId, source, createdByUserId: ctx.userId ?? null },
        select: supplierSelect,
    });
}

export async function createErpSupplier(ctx: RequestContext, input: ErpSupplierInput & { registrations?: ErpTaxRegistrationInput[] }): Promise<ErpSupplierView> {
    await assertErp(ctx, 'records_manage', 'ErpSupplier');
    return runInTenantContext(ctx, async (db) => {
        const supplier = await insertErpSupplierInTx(db, ctx, input, 'DIRECT');
        await insertRegistrations(db, ctx, { supplierId: supplier.id }, input.registrations);
        await logEvent(db, ctx, {
            action: 'ERP_SUPPLIER_CREATED', entityType: 'ErpSupplier', entityId: supplier.id,
            detailsJson: { category: 'custom', event: 'erp_supplier_created', supplierNumber: supplier.supplierNumber, vendorId: supplier.vendorId },
        });
        return supplier;
    });
}

/** Link an unlinked supplier to a live Vendor; once linked it never moves. */
export async function linkErpSupplierToVendor(ctx: RequestContext, supplierId: string, vendorId: string, expectedVersion: number): Promise<ErpSupplierView> {
    await assertErp(ctx, 'records_manage', 'ErpSupplier', supplierId);
    if (!isErpRecordId(supplierId)) throw notFound('Supplier not found.');
    return runInTenantContext(ctx, async (db) => {
        await lockErpMasterRecords(db, ctx.tenantId);
        const current = await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, id: supplierId }, select: supplierSelect });
        if (!current) throw notFound('Supplier not found.');
        if (current.vendorId === vendorId) return current;
        if (current.vendorId) {
            throw new ConflictError('This supplier already names another vendor.', { reason: 'ERP_SUPPLIER_VENDOR_FIXED' });
        }
        await readLinkableVendor(db, ctx, vendorId);
        const updated = await db.erpSupplier.updateMany({
            where: { tenantId: ctx.tenantId, id: supplierId, version: expectedVersion, vendorId: null },
            data: { vendorId, version: { increment: 1 } },
        });
        const latest = await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, id: supplierId }, select: supplierSelect });
        if (!latest) throw notFound('Supplier not found.');
        if (updated.count !== 1) throw erpStaleVersion('supplier', latest);
        await logEvent(db, ctx, {
            action: 'ERP_SUPPLIER_VENDOR_LINKED', entityType: 'ErpSupplier', entityId: supplierId,
            detailsJson: { category: 'custom', event: 'erp_supplier_vendor_linked', vendorId },
        });
        return latest;
    });
}

export async function listErpSuppliers(ctx: RequestContext, query: ErpPartyListQuery = {}) {
    await assertErp(ctx, 'view', 'ErpSupplier');
    const take = erpPageSize(query.pageSize);
    const key = query.q ? erpNameKey(query.q) : '';
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpSupplier.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(query.status ? { status: query.status } : {}),
                ...(key ? { legalNameKey: { contains: escapeLike(key) } } : {}),
            },
            orderBy: [{ supplierNumber: 'asc' }, { id: 'asc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: supplierSelect,
        });
        const page = pageOf(rows, take);
        return { ...page, items: await withPartyFactsInTx(db, ctx, 'SUPPLIER', query.bookId, page.items) };
    });
}

export async function getErpSupplier(ctx: RequestContext, supplierId: string) {
    await assertErp(ctx, 'view', 'ErpSupplier', supplierId);
    if (!isErpRecordId(supplierId)) throw notFound('Supplier not found.');
    return runInTenantContext(ctx, async (db) => {
        const supplier = await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, id: supplierId }, select: supplierSelect });
        if (!supplier) throw notFound('Supplier not found.');
        const registrations = await db.erpTaxRegistration.findMany({
            where: { tenantId: ctx.tenantId, supplierId },
            orderBy: [{ validFrom: 'desc' }, { id: 'asc' }],
            take: 50,
            select: registrationSelect,
        });
        return { supplier, registrations };
    });
}

export async function updateErpSupplier(ctx: RequestContext, supplierId: string, change: ErpPartyChange & { paymentTermsDays?: number }): Promise<ErpSupplierView> {
    await assertErp(ctx, 'records_manage', 'ErpSupplier', supplierId);
    if (!isErpRecordId(supplierId)) throw notFound('Supplier not found.');
    const data: Prisma.ErpSupplierUpdateManyMutationInput = {};
    if (change.legalName !== undefined) {
        data.legalName = cleanName(change.legalName, 'legalName');
        data.legalNameKey = erpNameKey(data.legalName as string);
    }
    if (change.countryCode !== undefined) data.countryCode = country(change.countryCode);
    if (change.currency !== undefined) data.currency = currency(change.currency);
    if (change.paymentTermsDays !== undefined) data.paymentTermsDays = paymentTerms(change.paymentTermsDays);
    if (change.status !== undefined) data.status = change.status;
    return runInTenantContext(ctx, async (db) => {
        const updated = await db.erpSupplier.updateMany({
            where: { tenantId: ctx.tenantId, id: supplierId, version: change.expectedVersion },
            data: { ...data, version: { increment: 1 } },
        });
        const latest = await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, id: supplierId }, select: supplierSelect });
        if (!latest) throw notFound('Supplier not found.');
        if (updated.count !== 1) throw erpStaleVersion('supplier', latest);
        await logEvent(db, ctx, {
            action: 'ERP_SUPPLIER_UPDATED', entityType: 'ErpSupplier', entityId: supplierId,
            detailsJson: { category: 'custom', event: 'erp_supplier_updated', changed: Object.keys(data), version: latest.version },
        });
        return latest;
    });
}

// ─── Tax registrations ───────────────────────────────────────────────────────

export type ErpPartyRef = { customerId: string } | { supplierId: string };

/** Normalised registration fields; exported for the import's plan. */
export function erpRegistrationFields(input: ErpTaxRegistrationInput) {
    const countryCode = country(input.countryCode);
    const registrationNumber = erpRegistrationNumber(input.registrationNumber, countryCode);
    if (!registrationNumber) {
        throw badRequest('A registration number is 2 to 20 letters and digits.', { reason: 'ERP_FIELD_INVALID', field: 'registrationNumber' });
    }
    if (input.registrationKind !== 'VAT' && input.registrationKind !== 'COMPANY') {
        throw badRequest('A registration is VAT or COMPANY.', { reason: 'ERP_FIELD_INVALID', field: 'registrationKind' });
    }
    return { registrationKind: input.registrationKind, countryCode, registrationNumber, validFrom: erpDateOnly(input.validFrom, 'validFrom') };
}

/** The live registration holding a number, if any. */
export async function liveRegistrationHolder(db: PrismaTx, tenantId: string, f: ReturnType<typeof erpRegistrationFields>) {
    return db.erpTaxRegistration.findFirst({
        where: { tenantId, registrationKind: f.registrationKind, countryCode: f.countryCode, registrationNumber: f.registrationNumber, validTo: null },
        select: registrationSelect,
    });
}

/** Write a registration inside the caller's transaction; 409 when another party holds it live. */
export async function insertErpRegistrationInTx(db: PrismaTx, ctx: RequestContext, party: ErpPartyRef, f: ReturnType<typeof erpRegistrationFields>) {
    await lockErpMasterRecords(db, ctx.tenantId);
    const holder = await liveRegistrationHolder(db, ctx.tenantId, f);
    if (holder) {
        const sameParty = 'customerId' in party ? holder.customerId === party.customerId : holder.supplierId === party.supplierId;
        if (sameParty) return { registration: holder, created: false };
        throw new ConflictError('Another record holds this registration number.', {
            reason: 'ERP_TAX_REGISTRATION_TAKEN',
            customerId: holder.customerId,
            supplierId: holder.supplierId,
        });
    }
    const registration = await db.erpTaxRegistration.create({
        data: { tenantId: ctx.tenantId, ...party, ...f, createdByUserId: ctx.userId ?? null },
        select: registrationSelect,
    });
    return { registration, created: true };
}

export async function addErpTaxRegistration(ctx: RequestContext, party: ErpPartyRef, input: ErpTaxRegistrationInput) {
    const entity = 'customerId' in party ? 'ErpCustomer' : 'ErpSupplier';
    const partyId = 'customerId' in party ? party.customerId : party.supplierId;
    await assertErp(ctx, 'records_manage', entity, partyId);
    if (!isErpRecordId(partyId)) throw notFound('Record not found.');
    const fields = erpRegistrationFields(input);
    return runInTenantContext(ctx, async (db) => {
        const exists = 'customerId' in party
            ? await db.erpCustomer.findFirst({ where: { tenantId: ctx.tenantId, id: party.customerId }, select: { id: true } })
            : await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, id: party.supplierId }, select: { id: true } });
        if (!exists) throw notFound('Record not found.');
        const { registration, created } = await insertErpRegistrationInTx(db, ctx, party, fields);
        if (created) {
            await logEvent(db, ctx, {
                action: 'ERP_TAX_REGISTRATION_ADDED', entityType: 'ErpTaxRegistration', entityId: registration.id,
                detailsJson: { category: 'custom', event: 'erp_tax_registration_added', kind: registration.registrationKind, partyId },
            });
        }
        return { registration, created };
    });
}

/** End a live registration; it is never rewritten or ended twice (trigger). */
export async function endErpTaxRegistration(ctx: RequestContext, registrationId: string, validTo: string) {
    await assertErp(ctx, 'records_manage', 'ErpTaxRegistration', registrationId);
    if (!isErpRecordId(registrationId)) throw notFound('Registration not found.');
    const end = erpDateOnly(validTo, 'validTo');
    return runInTenantContext(ctx, async (db) => {
        const current = await db.erpTaxRegistration.findFirst({ where: { tenantId: ctx.tenantId, id: registrationId }, select: registrationSelect });
        if (!current) throw notFound('Registration not found.');
        if (current.validTo) throw new ConflictError('This registration has already ended.', { reason: 'ERP_TAX_REGISTRATION_ENDED' });
        if (end < current.validFrom) throw badRequest('A registration cannot end before it began.', { reason: 'ERP_FIELD_INVALID', field: 'validTo' });
        const updated = await db.erpTaxRegistration.updateMany({
            where: { tenantId: ctx.tenantId, id: registrationId, validTo: null },
            data: { validTo: end },
        });
        if (updated.count !== 1) throw new ConflictError('This registration has already ended.', { reason: 'ERP_TAX_REGISTRATION_ENDED' });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_REGISTRATION_ENDED', entityType: 'ErpTaxRegistration', entityId: registrationId,
            detailsJson: { category: 'custom', event: 'erp_tax_registration_ended', validTo },
        });
        return { ...current, validTo: end };
    });
}

// ─── Units and items ───────────────────────────────────────────────────────

export async function createErpUnit(ctx: RequestContext, input: ErpUnitInput) {
    await assertErp(ctx, 'records_manage', 'ErpUnit');
    const unitCode = typeof input.unitCode === 'string' ? input.unitCode.trim() : '';
    if (unitCode.length < 1 || unitCode.length > 10) {
        throw badRequest('A unit code is 1 to 10 characters.', { reason: 'ERP_FIELD_INVALID', field: 'unitCode' });
    }
    const unitLabel = cleanName(input.unitLabel, 'unitLabel', 60);
    const quantityDecimals = input.quantityDecimals ?? 0;
    if (!Number.isInteger(quantityDecimals) || quantityDecimals < 0 || quantityDecimals > 6) {
        throw badRequest('A unit has 0 to 6 decimals.', { reason: 'ERP_FIELD_INVALID', field: 'quantityDecimals' });
    }
    return runInTenantContext(ctx, async (db) => {
        await lockErpMasterRecords(db, ctx.tenantId);
        const existing = await db.erpUnit.findFirst({ where: { tenantId: ctx.tenantId, unitCode }, select: unitSelect });
        if (existing) throw new ConflictError('A unit with this code exists.', { reason: 'ERP_UNIT_CODE_TAKEN', unitId: existing.id });
        const unit = await db.erpUnit.create({
            data: { tenantId: ctx.tenantId, unitCode, unitLabel, quantityDecimals, createdByUserId: ctx.userId ?? null },
            select: unitSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_UNIT_CREATED', entityType: 'ErpUnit', entityId: unit.id,
            detailsJson: { category: 'custom', event: 'erp_unit_created', unitCode },
        });
        return unit;
    });
}

export async function listErpUnits(ctx: RequestContext) {
    await assertErp(ctx, 'view', 'ErpUnit');
    return runInTenantContext(ctx, (db) =>
        db.erpUnit.findMany({ where: { tenantId: ctx.tenantId }, orderBy: [{ unitCode: 'asc' }], take: 200, select: unitSelect }),
    );
}

/** Write an item inside the caller's transaction; the unit must be this workspace's and active. */
export async function insertErpItemInTx(db: PrismaTx, ctx: RequestContext, fields: ReturnType<typeof erpItemFields>, source: ErpRecordSource): Promise<ErpItemView> {
    const unit = await db.erpUnit.findFirst({ where: { tenantId: ctx.tenantId, id: fields.unitId as string, active: true }, select: { id: true } });
    if (!unit) throw badRequest('That unit is not an active unit of this workspace.', { reason: 'ERP_UNIT_UNKNOWN' });
    return db.erpItem.create({
        data: { tenantId: ctx.tenantId, ...fields, source, createdByUserId: ctx.userId ?? null },
        select: itemSelect,
    });
}

export async function createErpItem(ctx: RequestContext, input: ErpItemInput): Promise<ErpItemView> {
    await assertErp(ctx, 'records_manage', 'ErpItem');
    const fields = erpItemFields(input);
    return runInTenantContext(ctx, async (db) => {
        await lockErpMasterRecords(db, ctx.tenantId);
        const existing = await db.erpItem.findFirst({ where: { tenantId: ctx.tenantId, sku: fields.sku as string }, select: { id: true } });
        if (existing) throw new ConflictError('An item with this SKU exists.', { reason: 'ERP_ITEM_SKU_TAKEN', itemId: existing.id });
        const item = await insertErpItemInTx(db, ctx, fields, 'DIRECT');
        await logEvent(db, ctx, {
            action: 'ERP_ITEM_CREATED', entityType: 'ErpItem', entityId: item.id,
            detailsJson: { category: 'custom', event: 'erp_item_created', sku: item.sku },
        });
        return item;
    });
}

export async function listErpItems(ctx: RequestContext, query: ErpListQuery = {}) {
    await assertErp(ctx, 'view', 'ErpItem');
    const take = erpPageSize(query.pageSize);
    const key = query.q ? erpNameKey(query.q) : '';
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpItem.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(query.status ? { status: query.status } : {}),
                ...(key ? { OR: [{ itemLabelKey: { contains: escapeLike(key) } }, { sku: { contains: escapeLike(query.q?.trim() ?? ''), mode: 'insensitive' } }] } : {}),
            },
            orderBy: [{ sku: 'asc' }, { id: 'asc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: itemSelect,
        });
        return pageOf(rows, take);
    });
}

export async function updateErpItem(
    ctx: RequestContext, itemId: string,
    change: { expectedVersion: number; itemLabel?: string; listPrice?: string; vatRateBp?: number; status?: ErpRecordStatus },
): Promise<ErpItemView> {
    await assertErp(ctx, 'records_manage', 'ErpItem', itemId);
    if (!isErpRecordId(itemId)) throw notFound('Item not found.');
    const data: Prisma.ErpItemUpdateManyMutationInput = {};
    if (change.itemLabel !== undefined) {
        data.itemLabel = cleanName(change.itemLabel, 'itemLabel');
        data.itemLabelKey = erpNameKey(data.itemLabel as string);
    }
    if (change.listPrice !== undefined) {
        const price = erpDecimal(change.listPrice);
        if (price === null) throw badRequest('A price is decimal text with up to six decimals.', { reason: 'ERP_FIELD_INVALID', field: 'listPrice' });
        data.listPrice = price;
    }
    if (change.vatRateBp !== undefined) {
        if (!Number.isInteger(change.vatRateBp) || change.vatRateBp < 0 || change.vatRateBp > 10000) {
            throw badRequest('A VAT rate is 0 to 10000 basis points.', { reason: 'ERP_FIELD_INVALID', field: 'vatRateBp' });
        }
        data.vatRateBp = change.vatRateBp;
    }
    if (change.status !== undefined) data.status = change.status;
    return runInTenantContext(ctx, async (db) => {
        const updated = await db.erpItem.updateMany({
            where: { tenantId: ctx.tenantId, id: itemId, version: change.expectedVersion },
            data: { ...data, version: { increment: 1 } },
        });
        const latest = await db.erpItem.findFirst({ where: { tenantId: ctx.tenantId, id: itemId }, select: itemSelect });
        if (!latest) throw notFound('Item not found.');
        if (updated.count !== 1) throw erpStaleVersion('item', latest);
        await logEvent(db, ctx, {
            action: 'ERP_ITEM_UPDATED', entityType: 'ErpItem', entityId: itemId,
            detailsJson: { category: 'custom', event: 'erp_item_updated', changed: Object.keys(data), version: latest.version },
        });
        return latest;
    });
}
