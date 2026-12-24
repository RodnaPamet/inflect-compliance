/**
 * P14.1 — WHAT ERP'S MASTER RECORDS DECIDE (Inflect Business), against the
 * real database with row-level security live.
 *
 * `erp-master-records.test.ts` carries the main paths. This suite carries the
 * decisions beside them: every field refused by name with nothing written; a
 * record that is not this workspace's is a 404 for each act; a stale version
 * answers with the record as it stands; what an edit changed is in the trail
 * without the name; a supplier, its registrations and its vendor link; two
 * people ending one registration; and a mapping replaced, repeated and unlinked.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import {
    addErpTaxRegistration,
    createErpCustomer,
    createErpItem,
    createErpSupplier,
    createErpUnit,
    endErpTaxRegistration,
    getErpCustomer,
    getErpSupplier,
    linkErpSupplierToVendor,
    listErpCustomers,
    listErpItems,
    listErpSuppliers,
    listErpUnits,
    updateErpCustomer,
    updateErpItem,
    updateErpSupplier,
    type ErpItemInput,
    type ErpPartyInput,
    type ErpSupplierInput,
    type ErpTaxRegistrationInput,
    type ErpUnitInput,
} from '@/app-layer/usecases/erp/master-records';
import { erpRecordForCrmInTx, listErpCrmMappings, mapErpCrmRecord, unlinkErpCrmMapping, type ErpCrmMappingInput } from '@/app-layer/usecases/erp/record-mappings';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpmd');

let clerk: RequestContext;
let owner2: RequestContext;
let unitId = '';
/** T2's own unit, which T1 may not name. */
let foreignUnitId = '';
let seq = 0;

/** A token no other test's records carry, so a search finds this test's alone. */
const token = () => `tk${randomUUID().slice(0, 8)}`;
const cmd = () => `cmd-${randomUUID()}`;
/** A registration number of its own: digits only. */
const regNumber = () => String(700_000_000 + ++seq);

/** The field an `ERP_FIELD_INVALID` refusal names; any other answer as it came. */
async function refusedField(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string; field?: string } };
        if (e.status === 400 && e.details?.reason === 'ERP_FIELD_INVALID') return e.details.field ?? 'no-field';
        return `${e.status ?? 'none'}:${e.details?.reason ?? 'no-reason'}`;
    }
    return 'resolved';
}

/** What a conflict carries beside its reason. */
async function conflictOf(p: Promise<unknown>): Promise<Record<string, unknown>> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: Record<string, unknown> };
        return { status: e.status, ...e.details };
    }
    return { status: 'resolved' };
}

/** A body as it arrives, before anything has said its fields are text. */
const body = <T>(value: Record<string, unknown>): T => JSON.parse(JSON.stringify(value)) as T;

async function trailOf(entityId: string, action: string) {
    const rows = await prisma.auditLog.findMany({
        where: { tenantId: w.T1, entityId, action }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { detailsJson: true, userId: true },
    });
    return rows.map((r) => ({ userId: r.userId, details: r.detailsJson as Record<string, unknown> }));
}

/** Runs `write` in a transaction that commits only once `act` is waiting on its row. */
async function whileRowIsHeld<T>(write: (db: Pick<PrismaClient, 'erpTaxRegistration' | 'erpCrmMapping'>) => Promise<unknown>, act: () => Promise<T>): Promise<PromiseSettledResult<T>> {
    let acting: Promise<PromiseSettledResult<T>[]> | null = null;
    await prisma.$transaction(async (db) => {
        await write(db);
        const [{ pid }] = await db.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        acting = Promise.allSettled([act()]);
        for (let i = 0; ; i++) {
            const [{ waiting }] = await prisma.$queryRaw<Array<{ waiting: number }>>`
                SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE ${pid}::int = ANY (pg_blocking_pids(pid))`;
            if (waiting > 0) return;
            if (i > 400) throw new Error('nothing waited on the held row');
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
    }, { timeout: 30_000 });
    return (await acting!)[0];
}

beforeAll(async () => {
    await w.setUp();
    clerk = await w.ctxOf(w.T1, 'clerk');
    owner2 = await w.ctxOf(w.T2, 'owner2');
    unitId = (await createErpUnit(clerk, { unitCode: 'pc', unitLabel: 'piece' })).id;
    foreignUnitId = (await createErpUnit(owner2, { unitCode: 'pc', unitLabel: 'piece' })).id;
});

afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpCrmMapping.deleteMany(q),
        (q) => prisma.erpTaxRegistration.deleteMany(q),
        (q) => prisma.erpItem.deleteMany(q),
        (q) => prisma.erpUnit.deleteMany(q),
        (q) => prisma.erpSupplier.deleteMany(q),
        (q) => prisma.erpCustomer.deleteMany(q),
        (q) => prisma.vendor.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('customers', () => {
    it('refuses a field it cannot store, by name, and writes nothing', async () => {
        const t = token();
        const cases: Array<[string, Record<string, unknown>]> = [
            ['legalName', { legalName: '   ', countryCode: 'BG' }],
            ['legalName', { legalName: 42, countryCode: 'BG' }],
            ['legalName', { legalName: `${t} ${'x'.repeat(300)}`, countryCode: 'BG' }],
            ['countryCode', { legalName: t, countryCode: 'BGR' }],
            ['countryCode', { legalName: t, countryCode: 359 }],
            ['currency', { legalName: t, countryCode: 'BG', currency: 'EURO' }],
        ];
        for (const [field, input] of cases) expect(await refusedField(createErpCustomer(clerk, body<ErpPartyInput>(input)))).toBe(field);
        expect(await prisma.erpCustomer.count({ where: { tenantId: w.T1, legalName: { startsWith: t } } })).toBe(0);
    });

    it('stores the name as cleaned text, a person as a person, and names nobody in the trail', async () => {
        const t = token();
        const made = await createErpCustomer(clerk, { legalName: ` <b>${t}</b>   Trader `, partyKind: 'PERSON', countryCode: ' de ', currency: 'usd' });
        expect(made).toMatchObject({ legalName: `${t} Trader`, partyKind: 'PERSON', countryCode: 'DE', currency: 'USD', status: 'ACTIVE', source: 'DIRECT', version: 1 });
        const trail = await trailOf(made.id, 'ERP_CUSTOMER_CREATED');
        expect(trail).toEqual([{ userId: w.user.clerk, details: expect.objectContaining({ customerNumber: made.customerNumber }) }]);
        expect(JSON.stringify(trail)).not.toContain(t);
    });

    it('edits name what changed, archive, and answer a stale version with the record as it stands', async () => {
        const t = token();
        const made = await createErpCustomer(clerk, { legalName: `${t} Before`, countryCode: 'BG' });
        const changed = await updateErpCustomer(clerk, made.id, { expectedVersion: 1, legalName: `${t} Áfter`, countryCode: 'ro', status: 'ARCHIVED' });
        expect(changed).toMatchObject({ legalName: `${t} Áfter`, countryCode: 'RO', currency: 'EUR', status: 'ARCHIVED', version: 2 });
        // The search key moved with the name.
        expect((await listErpCustomers(clerk, { q: `${t} after` })).items.map((c) => c.id)).toEqual([made.id]);
        expect((await listErpCustomers(clerk, { q: `${t} before` })).items).toEqual([]);

        expect(await conflictOf(updateErpCustomer(clerk, made.id, { expectedVersion: 1, currency: 'USD' })))
            .toMatchObject({ status: 409, reason: 'ERP_STALE_VERSION', latest: { id: made.id, version: 2, currency: 'EUR' } });
        expect(await refusedField(updateErpCustomer(clerk, made.id, { expectedVersion: 2, legalName: '' }))).toBe('legalName');
        const trail = await trailOf(made.id, 'ERP_CUSTOMER_UPDATED');
        expect(trail.map((r) => [r.details.changed, r.details.version])).toEqual([[['legalName', 'legalNameKey', 'countryCode', 'status'], 2]]);
        expect(JSON.stringify(trail)).not.toContain(t);
    });

    it('lists a page at a time and by status, each customer once', async () => {
        const t = token();
        const ids: string[] = [];
        for (const n of [1, 2, 3]) ids.push((await createErpCustomer(clerk, { legalName: `${t} ${n}`, countryCode: 'BG' })).id);
        await updateErpCustomer(clerk, ids[1], { expectedVersion: 1, status: 'ARCHIVED' });
        const first = await listErpCustomers(clerk, { q: t, pageSize: 2 });
        expect(first).toMatchObject({ items: [{ id: ids[0] }, { id: ids[1] }], nextCursor: ids[1] });
        const rest = await listErpCustomers(clerk, { q: t, pageSize: 2, cursor: first.nextCursor! });
        expect(rest).toMatchObject({ items: [{ id: ids[2] }], nextCursor: null });
        expect((await listErpCustomers(clerk, { q: t, status: 'ARCHIVED' })).items.map((c) => c.id)).toEqual([ids[1]]);
        expect((await listErpCustomers(clerk, { q: t, status: 'ACTIVE' })).items.map((c) => c.id)).toEqual([ids[0], ids[2]]);
    });

    it('answers 404 for an id that is malformed, unknown or another workspace’s, and leaves theirs alone', async () => {
        const theirs = await createErpCustomer(owner2, { legalName: 'Theirs', countryCode: 'BG' });
        for (const id of ['', 'x'.repeat(65), 'no-such-customer', theirs.id]) {
            expect(await reasonOf(getErpCustomer(clerk, id))).toBe('status-404');
            expect(await reasonOf(updateErpCustomer(clerk, id, { expectedVersion: 1, currency: 'USD' }))).toBe('status-404');
        }
        expect((await getErpCustomer(owner2, theirs.id)).customer).toEqual(theirs);
    });
});

describe('suppliers and the Vendor register', () => {
    it('finds the vendor of the same name written with an accent or a doubled space', async () => {
        const t = token();
        const accent = await prisma.vendor.create({ data: { tenantId: w.T1, name: `${t} Cafe Supply` } });
        const spaced = await prisma.vendor.create({ data: { tenantId: w.T1, name: `Other ${t}`, legalName: `${t}  Double  Space ` } });
        const make = (legalName: string) => conflictOf(createErpSupplier(clerk, { legalName, countryCode: 'BG' }));
        expect(await make(`${t} Café Supply`)).toMatchObject({ reason: 'ERP_SUPPLIER_VENDOR_MATCH', vendorIds: [accent.id] });
        expect(await make(`${t} double space`)).toMatchObject({ reason: 'ERP_SUPPLIER_VENDOR_MATCH', vendorIds: [spaced.id] });
        await prisma.vendor.update({ where: { id: accent.id }, data: { deletedAt: new Date() } });
        expect(await make(`${t} Café Supply`)).toEqual({ status: 'resolved' });
    });

    it('numbers its own series, keeps terms within a year, and refuses other terms', async () => {
        const t = token();
        for (const days of [-1, 366, 1.5, '30']) {
            expect(await refusedField(createErpSupplier(clerk, body<ErpSupplierInput>({ legalName: t, countryCode: 'BG', paymentTermsDays: days })))).toBe('paymentTermsDays');
        }
        const a = await createErpSupplier(clerk, { legalName: `${t} A`, countryCode: 'BG' });
        const b = await createErpSupplier(clerk, { legalName: `${t} B`, countryCode: 'BG', paymentTermsDays: 0 });
        expect([a.paymentTermsDays, b.paymentTermsDays]).toEqual([30, 0]);
        expect(b.supplierNumber).toBe(a.supplierNumber + 1);
        expect((await trailOf(b.id, 'ERP_SUPPLIER_CREATED'))[0].details).toMatchObject({ supplierNumber: b.supplierNumber, vendorId: null });
    });

    it('meets a vendor by its legal name too, names it, and only by a whole name', async () => {
        const t = token();
        const vendor = await prisma.vendor.create({ data: { tenantId: w.T1, name: `${t} Trading`, legalName: `${t} Legal Ltd` } });
        expect(await conflictOf(createErpSupplier(clerk, { legalName: `${t} LEGAL ltd`, countryCode: 'BG' })))
            .toMatchObject({ status: 409, reason: 'ERP_SUPPLIER_VENDOR_MATCH', vendorIds: [vendor.id] });
        // `_` in a name is a character, never "any character".
        await prisma.vendor.create({ data: { tenantId: w.T1, name: `${t} Lot-7` } });
        expect(await createErpSupplier(clerk, { legalName: `${t} Lot_7`, countryCode: 'BG' })).toMatchObject({ vendorId: null });
        // Another workspace's vendor is no reason to refuse.
        expect(await createErpSupplier(owner2, { legalName: `${t} Legal Ltd`, countryCode: 'BG' })).toMatchObject({ vendorId: null });
    });

    it('links once: the same vendor again changes nothing, a stale version and a stranger link nothing', async () => {
        const t = token();
        const vendor = await prisma.vendor.create({ data: { tenantId: w.T1, name: `${t} Vendor` } });
        const theirs = await prisma.vendor.create({ data: { tenantId: w.T2, name: `${t} Foreign` } });
        const made = await createErpSupplier(clerk, { legalName: t, countryCode: 'BG' });
        expect(await conflictOf(linkErpSupplierToVendor(clerk, made.id, vendor.id, 7))).toMatchObject({ status: 409, reason: 'ERP_STALE_VERSION', latest: { vendorId: null, version: 1 } });
        expect(await reasonOf(linkErpSupplierToVendor(clerk, made.id, theirs.id, 1))).toBe('ERP_SUPPLIER_VENDOR_UNKNOWN');
        for (const id of ['', 'no-such-supplier']) expect(await reasonOf(linkErpSupplierToVendor(clerk, id, vendor.id, 1))).toBe('status-404');
        expect(await trailOf(made.id, 'ERP_SUPPLIER_VENDOR_LINKED')).toEqual([]);

        const linked = await linkErpSupplierToVendor(clerk, made.id, vendor.id, 1);
        expect(linked).toMatchObject({ vendorId: vendor.id, version: 2 });
        // A retry with the version it first read answers the linked supplier.
        expect(await linkErpSupplierToVendor(clerk, made.id, vendor.id, 1)).toEqual(linked);
        expect((await trailOf(made.id, 'ERP_SUPPLIER_VENDOR_LINKED')).map((r) => r.details.vendorId)).toEqual([vendor.id]);

        const second = await createErpSupplier(clerk, { legalName: `${t} Second`, countryCode: 'BG' });
        expect(await conflictOf(linkErpSupplierToVendor(clerk, second.id, vendor.id, 1))).toMatchObject({ reason: 'ERP_SUPPLIER_VENDOR_TAKEN', supplierId: made.id });
    });

    it('edits, archives and refuses as a customer does, with its terms', async () => {
        const t = token();
        const made = await createErpSupplier(clerk, { legalName: `${t} Before`, countryCode: 'BG' });
        const changed = await updateErpSupplier(clerk, made.id, {
            expectedVersion: 1, legalName: `${t} After`, countryCode: 'gr', currency: 'usd', paymentTermsDays: 365, status: 'ARCHIVED',
        });
        expect(changed).toMatchObject({ legalName: `${t} After`, countryCode: 'GR', currency: 'USD', paymentTermsDays: 365, status: 'ARCHIVED', version: 2, supplierNumber: made.supplierNumber });
        expect((await updateErpSupplier(clerk, made.id, { expectedVersion: 2, paymentTermsDays: 14 }))).toMatchObject({ currency: 'USD', status: 'ARCHIVED', paymentTermsDays: 14, version: 3 });
        expect(await conflictOf(updateErpSupplier(clerk, made.id, { expectedVersion: 2, currency: 'EUR' })))
            .toMatchObject({ status: 409, reason: 'ERP_STALE_VERSION', latest: { version: 3, currency: 'USD' } });
        expect(await refusedField(updateErpSupplier(clerk, made.id, { expectedVersion: 3, paymentTermsDays: 400 }))).toBe('paymentTermsDays');
        for (const id of ['', 'no-such-supplier']) expect(await reasonOf(updateErpSupplier(clerk, id, { expectedVersion: 1, currency: 'EUR' }))).toBe('status-404');
        const trail = await trailOf(made.id, 'ERP_SUPPLIER_UPDATED');
        expect(trail.map((r) => r.details.changed)).toEqual([
            ['legalName', 'legalNameKey', 'countryCode', 'currency', 'paymentTermsDays', 'status'], ['paymentTermsDays'],
        ]);
        expect(JSON.stringify(trail)).not.toContain(t);
    });

    it('lists a page at a time, by name and by status, in this workspace alone', async () => {
        const t = token();
        const ids: string[] = [];
        for (const n of [1, 2, 3]) ids.push((await createErpSupplier(clerk, { legalName: `${t} ${n}`, countryCode: 'BG' })).id);
        await updateErpSupplier(clerk, ids[2], { expectedVersion: 1, status: 'ARCHIVED' });
        const first = await listErpSuppliers(clerk, { q: t.toUpperCase(), pageSize: 2 });
        expect(first).toMatchObject({ items: [{ id: ids[0] }, { id: ids[1] }], nextCursor: ids[1] });
        expect(await listErpSuppliers(clerk, { q: t, pageSize: 2, cursor: first.nextCursor! })).toMatchObject({ items: [{ id: ids[2] }], nextCursor: null });
        expect((await listErpSuppliers(clerk, { q: t, status: 'ARCHIVED' })).items.map((s) => s.id)).toEqual([ids[2]]);
        const everything = (await listErpSuppliers(clerk)).items;
        expect(everything.map((s) => s.id)).toEqual(expect.arrayContaining(ids));
        expect((await listErpSuppliers(owner2)).items.map((s) => s.id)).not.toEqual(expect.arrayContaining([ids[0]]));
        expect(await reasonOf(getErpSupplier(owner2, ids[0]))).toBe('status-404');
        expect(await reasonOf(getErpSupplier(clerk, ''))).toBe('status-404');
    });
});

describe('tax registrations', () => {
    it('names the holder to the party that loses a race for one VAT number', async () => {
        const parties = await Promise.all([0, 1].map(() => createErpCustomer(clerk, { legalName: token(), countryCode: 'BG' })));
        const input = vat();
        const answers = await Promise.all(parties.map((p) => conflictOf(addErpTaxRegistration(clerk, { customerId: p.id }, input))));
        const holder = await prisma.erpTaxRegistration.findFirstOrThrow({
            where: { tenantId: w.T1, registrationNumber: input.registrationNumber }, orderBy: { id: 'asc' }, select: { customerId: true },
        });
        expect(answers.filter((r) => r.status === 409)).toEqual([
            { status: 409, reason: 'ERP_TAX_REGISTRATION_TAKEN', customerId: holder.customerId, supplierId: null },
        ]);
    });

    const vat = (over: Record<string, unknown> = {}) => body<ErpTaxRegistrationInput>({
        registrationKind: 'VAT', countryCode: 'BG', registrationNumber: regNumber(), validFrom: '2026-01-01', ...over,
    });

    it('belongs to a supplier as to a customer: repeated, it is the one held; claimed by another, it names the holder', async () => {
        const supplier = await createErpSupplier(clerk, { legalName: token(), countryCode: 'BG' });
        const other = await createErpSupplier(clerk, { legalName: token(), countryCode: 'BG' });
        const input = vat();
        const added = await addErpTaxRegistration(clerk, { supplierId: supplier.id }, input);
        expect(added).toMatchObject({ created: true, registration: { supplierId: supplier.id, customerId: null, validTo: null } });
        expect(await addErpTaxRegistration(clerk, { supplierId: supplier.id }, input)).toEqual({ created: false, registration: added.registration });
        expect(await conflictOf(addErpTaxRegistration(clerk, { supplierId: other.id }, input)))
            .toMatchObject({ status: 409, reason: 'ERP_TAX_REGISTRATION_TAKEN', supplierId: supplier.id, customerId: null });
        // A company number equal to a VAT number is another registration.
        expect((await addErpTaxRegistration(clerk, { supplierId: supplier.id }, { ...input, registrationKind: 'COMPANY', validFrom: '2026-02-01' })).created).toBe(true);
        const detail = await getErpSupplier(clerk, supplier.id);
        expect(detail.supplier.id).toBe(supplier.id);
        expect(detail.registrations.map((r) => r.registrationKind)).toEqual(['COMPANY', 'VAT']);
        // Only the write that wrote one is in the trail.
        expect((await trailOf(added.registration.id, 'ERP_TAX_REGISTRATION_ADDED')).map((r) => r.details)).toEqual([expect.objectContaining({ kind: 'VAT', partyId: supplier.id })]);
    });

    it('refuses a registration it cannot read, by field, and a party that is not here', async () => {
        const party = { customerId: (await createErpCustomer(clerk, { legalName: token(), countryCode: 'BG' })).id };
        const cases: Array<[string, Record<string, unknown>]> = [
            ['registrationNumber', { registrationNumber: '--' }],
            ['registrationNumber', { registrationNumber: '1'.repeat(21) }],
            ['registrationKind', { registrationKind: 'PASSPORT' }],
            ['countryCode', { countryCode: '' }],
            ['validFrom', { validFrom: '1.1.2026' }],
            ['validFrom', { validFrom: '2026-02-30' }],
            ['validFrom', { validFrom: '2026-13-01' }],
            ['validFrom', { validFrom: 20260101 }],
        ];
        for (const [field, over] of cases) expect(await refusedField(addErpTaxRegistration(clerk, party, vat(over)))).toBe(field);
        expect(await prisma.erpTaxRegistration.count({ where: { tenantId: w.T1, ...party } })).toBe(0);
        for (const stranger of [{ customerId: '' }, { customerId: 'no-such-customer' }, { supplierId: 'no-such-supplier' }, { supplierId: party.customerId }]) {
            expect(await reasonOf(addErpTaxRegistration(clerk, stranger, vat()))).toBe('status-404');
        }
    });

    it('ends on or after the day it began, and only here', async () => {
        const customer = await createErpCustomer(clerk, { legalName: token(), countryCode: 'BG' });
        const { registration } = await addErpTaxRegistration(clerk, { customerId: customer.id }, vat({ validFrom: '2026-03-01' }));
        expect(await refusedField(endErpTaxRegistration(clerk, registration.id, '2026-02-28'))).toBe('validTo');
        expect(await refusedField(endErpTaxRegistration(clerk, registration.id, '2026-04-31'))).toBe('validTo');
        for (const id of ['', 'no-such-registration']) expect(await reasonOf(endErpTaxRegistration(clerk, id, '2026-04-01'))).toBe('status-404');
        expect(await reasonOf(endErpTaxRegistration(owner2, registration.id, '2026-04-01'))).toBe('status-404');
        expect((await getErpCustomer(clerk, customer.id)).registrations[0].validTo).toBeNull();
        expect((await endErpTaxRegistration(clerk, registration.id, '2026-03-01')).validTo).toEqual(registration.validFrom);
        expect((await trailOf(registration.id, 'ERP_TAX_REGISTRATION_ENDED')).map((r) => r.details.validTo)).toEqual(['2026-03-01']);
    });

    it('two people ending one registration: the first day stands, the second is told, and the trail has no second end', async () => {
        const customer = await createErpCustomer(clerk, { legalName: token(), countryCode: 'BG' });
        const { registration } = await addErpTaxRegistration(clerk, { customerId: customer.id }, vat());
        const second = await whileRowIsHeld(
            (db) => db.erpTaxRegistration.update({ where: { id: registration.id }, data: { validTo: new Date('2026-05-31T00:00:00.000Z') } }),
            () => endErpTaxRegistration(clerk, registration.id, '2026-06-30'),
        );
        expect(second).toMatchObject({ status: 'rejected', reason: { status: 409, details: { reason: 'ERP_TAX_REGISTRATION_ENDED' } } });
        const kept = await prisma.erpTaxRegistration.findUniqueOrThrow({ where: { id: registration.id } });
        expect(kept.validTo?.toISOString().slice(0, 10)).toBe('2026-05-31');
        expect(await trailOf(registration.id, 'ERP_TAX_REGISTRATION_ENDED')).toEqual([]);
    });
});

describe('units and items', () => {
    it('names the unit and the item that hold a code when two are created at once', async () => {
        const unitCode = token().slice(0, 10);
        const units = await Promise.all([0, 1].map(() => conflictOf(createErpUnit(clerk, { unitCode, unitLabel: 'hour' }))));
        expect(units.filter((r) => r.status === 409)).toEqual([{ status: 409, reason: 'ERP_UNIT_CODE_TAKEN', unitId: expect.any(String) }]);
        const sku = token();
        const items = await Promise.all([0, 1].map(() => conflictOf(createErpItem(clerk, item({ sku })))));
        expect(items.filter((r) => r.status === 409)).toEqual([{ status: 409, reason: 'ERP_ITEM_SKU_TAKEN', itemId: expect.any(String) }]);
    });

    const item = (over: Record<string, unknown> = {}) => body<ErpItemInput>({
        sku: token(), itemLabel: 'Widget', unitId, listPrice: '10', vatRateBp: 2000, ...over,
    });

    it('keeps a unit by its code, once per workspace', async () => {
        const t = token().slice(0, 10);
        const cases: Array<[string, Record<string, unknown>]> = [
            ['unitCode', { unitCode: ' ', unitLabel: 'hour' }],
            ['unitCode', { unitCode: 'x'.repeat(11), unitLabel: 'hour' }],
            ['unitCode', { unitCode: 7, unitLabel: 'hour' }],
            ['unitLabel', { unitCode: t, unitLabel: 'x'.repeat(61) }],
            ['quantityDecimals', { unitCode: t, unitLabel: 'hour', quantityDecimals: 7 }],
            ['quantityDecimals', { unitCode: t, unitLabel: 'hour', quantityDecimals: 0.5 }],
        ];
        for (const [field, input] of cases) expect(await refusedField(createErpUnit(clerk, body<ErpUnitInput>(input)))).toBe(field);
        const made = await createErpUnit(clerk, { unitCode: ` ${t} `, unitLabel: 'hour', quantityDecimals: 2 });
        expect(made).toMatchObject({ unitCode: t, quantityDecimals: 2, active: true, version: 1 });
        expect(await conflictOf(createErpUnit(clerk, { unitCode: t, unitLabel: 'another' }))).toMatchObject({ status: 409, reason: 'ERP_UNIT_CODE_TAKEN', unitId: made.id });
        const mine = await listErpUnits(clerk);
        expect(mine.filter((u) => u.unitCode === t)).toEqual([made]);
        expect((await listErpUnits(owner2)).map((u) => u.id)).toEqual([foreignUnitId]);
    });

    it('refuses an item it cannot price or count, by field, and a unit that is retired or another workspace’s', async () => {
        const cases: Array<[string, Record<string, unknown>]> = [
            ['sku', { sku: 'two words' }],
            ['sku', { sku: 12 }],
            ['itemLabel', { itemLabel: '' }],
            ['listPrice', { listPrice: '-1' }],
            ['listPrice', { listPrice: '1.0000001' }],
            ['vatRateBp', { vatRateBp: 10001 }],
            ['vatRateBp', { vatRateBp: -1 }],
            ['vatRateBp', { vatRateBp: 20.5 }],
            ['unitId', { unitId: '' }],
            ['currency', { currency: 'E' }],
        ];
        for (const [field, over] of cases) expect(await refusedField(createErpItem(clerk, item(over)))).toBe(field);
        const retired = await createErpUnit(clerk, { unitCode: token().slice(0, 10), unitLabel: 'retired' });
        await prisma.erpUnit.update({ where: { id: retired.id }, data: { active: false } });
        for (const id of [retired.id, foreignUnitId]) {
            const refused = item({ unitId: id });
            expect(await reasonOf(createErpItem(clerk, refused))).toBe('ERP_UNIT_UNKNOWN');
            expect(await prisma.erpItem.count({ where: { tenantId: w.T1, sku: refused.sku } })).toBe(0);
        }
    });

    it('keeps one item per SKU, edits it by version and says what changed', async () => {
        const input = item({ itemKind: 'SERVICE', currency: 'usd' });
        const made = await createErpItem(clerk, input);
        expect(made).toMatchObject({ sku: input.sku, itemKind: 'SERVICE', currency: 'USD', listPrice: '10', status: 'ACTIVE', version: 1 });
        expect(await conflictOf(createErpItem(clerk, { ...input, itemLabel: 'Other' }))).toMatchObject({ status: 409, reason: 'ERP_ITEM_SKU_TAKEN', itemId: made.id });

        const label = `${token()} Déluxe`;
        const changed = await updateErpItem(clerk, made.id, { expectedVersion: 1, itemLabel: label, listPrice: '12,75', vatRateBp: 900 });
        expect(changed).toMatchObject({ itemLabel: label, listPrice: '12.75', vatRateBp: 900, status: 'ACTIVE', version: 2 });
        expect((await listErpItems(clerk, { q: label.replace('é', 'e') })).items.map((i) => i.id)).toEqual([made.id]);
        expect(await updateErpItem(clerk, made.id, { expectedVersion: 2, status: 'ARCHIVED' })).toMatchObject({ itemLabel: label, listPrice: '12.75', status: 'ARCHIVED', version: 3 });

        expect(await conflictOf(updateErpItem(clerk, made.id, { expectedVersion: 2, listPrice: '1' })))
            .toMatchObject({ status: 409, reason: 'ERP_STALE_VERSION', latest: { version: 3, listPrice: '12.75' } });
        expect(await refusedField(updateErpItem(clerk, made.id, { expectedVersion: 3, listPrice: 'free' }))).toBe('listPrice');
        for (const vatRateBp of [-1, 10001, 0.5]) expect(await refusedField(updateErpItem(clerk, made.id, { expectedVersion: 3, vatRateBp }))).toBe('vatRateBp');
        for (const id of ['', 'no-such-item']) expect(await reasonOf(updateErpItem(clerk, id, { expectedVersion: 1, listPrice: '1' }))).toBe('status-404');
        expect((await trailOf(made.id, 'ERP_ITEM_UPDATED')).map((r) => [r.details.changed, r.details.version])).toEqual([
            [['itemLabel', 'itemLabelKey', 'listPrice', 'vatRateBp'], 2], [['status'], 3],
        ]);
    });

    it('lists items by SKU a page at a time, by status, and all of them when nothing is asked', async () => {
        const t = token();
        const ids: string[] = [];
        for (const n of [1, 2, 3]) ids.push((await createErpItem(clerk, item({ sku: `${t}-${n}` }))).id);
        await updateErpItem(clerk, ids[0], { expectedVersion: 1, status: 'ARCHIVED' });
        const first = await listErpItems(clerk, { q: t.toUpperCase(), pageSize: 2 });
        expect(first).toMatchObject({ items: [{ id: ids[0] }, { id: ids[1] }], nextCursor: ids[1] });
        expect(await listErpItems(clerk, { q: t, pageSize: 2, cursor: first.nextCursor! })).toMatchObject({ items: [{ id: ids[2] }], nextCursor: null });
        expect((await listErpItems(clerk, { q: t, status: 'ACTIVE' })).items.map((i) => i.id)).toEqual([ids[1], ids[2]]);
        expect((await listErpItems(clerk)).items.map((i) => i.id)).toEqual(expect.arrayContaining(ids));
        expect((await listErpItems(owner2)).items).toEqual([]);
    });
});

describe('mappings to CRM records', () => {
    it('answers a mapping replaced meanwhile as replaced, with no unlink on the trail', async () => {
        const customer = await createErpCustomer(clerk, { legalName: token(), countryCode: 'BG' });
        const { mapping } = await mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId: token(), erpRecordId: customer.id });
        const raced = await whileRowIsHeld(
            (db) => db.erpCrmMapping.update({ where: { id: mapping.id }, data: { state: 'REPLACED', endedAt: new Date() } }),
            () => unlinkErpCrmMapping(clerk, mapping.id),
        );
        expect(raced).toMatchObject({ status: 'fulfilled', value: { id: mapping.id, state: 'REPLACED' } });
        expect(await trailOf(mapping.id, 'ERP_CRM_MAPPING_UNLINKED')).toEqual([]);
    });

    it('refuses to replace a mapping that ended while the replacement waited', async () => {
        const customer = await createErpCustomer(clerk, { legalName: token(), countryCode: 'BG' });
        const crmRecordId = token();
        const { mapping } = await mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId, erpRecordId: customer.id });
        const raced = await whileRowIsHeld(
            (db) => db.erpCrmMapping.update({ where: { id: mapping.id }, data: { state: 'UNLINKED', endedAt: new Date() } }),
            () => mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId, erpRecordId: customer.id, replacesMappingId: mapping.id }),
        );
        expect(raced).toMatchObject({ status: 'rejected', reason: { status: 409, details: { reason: 'ERP_CRM_MAPPING_CHANGED' } } });
        expect(await prisma.erpCrmMapping.count({ where: { tenantId: w.T1, crmRecordId } })).toBe(1);
    });

    const customer = async () => (await createErpCustomer(clerk, { legalName: token(), countryCode: 'BG' })).id;

    it('refuses what names no CRM record, no ERP record of the right kind here, or no command', async () => {
        const customerId = await customer();
        const crmRecordId = `crm-${token()}`;
        const input = (over: Record<string, unknown> = {}) => body<ErpCrmMappingInput>({ commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId, erpRecordId: customerId, ...over });
        expect(await reasonOf(mapErpCrmRecord(clerk, input({ commandId: 'short' })))).toBe('ERP_COMMAND_ID_REQUIRED');
        expect(await refusedField(mapErpCrmRecord(clerk, input({ crmEntity: 'CRM_LEAD' })))).toBe('crmEntity');
        expect(await reasonOf(mapErpCrmRecord(clerk, input({ crmRecordId: '' })))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(mapErpCrmRecord(clerk, input({ erpRecordId: 'x'.repeat(65) })))).toBe('ERP_FIELD_INVALID');
        // A customer is no item, and another workspace's customer is nobody here.
        expect(await reasonOf(mapErpCrmRecord(clerk, input({ crmEntity: 'CRM_PRODUCT' })))).toBe('status-404');
        const theirs = await createErpCustomer(owner2, { legalName: token(), countryCode: 'BG' });
        expect(await reasonOf(mapErpCrmRecord(clerk, input({ erpRecordId: theirs.id })))).toBe('status-404');
        expect(await prisma.erpCrmMapping.count({ where: { tenantId: w.T1, crmRecordId } })).toBe(0);
    });

    it('maps a CRM product to an item, found by a handoff and by its own list', async () => {
        const itemId = (await createErpItem(clerk, { sku: token(), itemLabel: 'Mapped', unitId, listPrice: '1', vatRateBp: 0 })).id;
        const crmRecordId = `crm-${token()}`;
        const { mapping } = await mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_PRODUCT', crmRecordId, erpRecordId: itemId });
        expect(mapping).toMatchObject({ crmEntity: 'CRM_PRODUCT', itemId, customerId: null, state: 'EFFECTIVE', replacesMappingId: null });
        const found = await runInTenantContext(clerk, async (db) => [
            await erpRecordForCrmInTx(db, w.T1, 'CRM_PRODUCT', crmRecordId),
            await erpRecordForCrmInTx(db, w.T1, 'CRM_ACCOUNT', crmRecordId),
        ]);
        expect(found).toEqual([mapping, null]);
        const products = await listErpCrmMappings(clerk, { crmEntity: 'CRM_PRODUCT' });
        expect(products.map((m) => m.id)).toContain(mapping.id);
        expect(products.every((m) => m.crmEntity === 'CRM_PRODUCT')).toBe(true);
        expect((await listErpCrmMappings(clerk, { crmEntity: 'CRM_ACCOUNT' })).map((m) => m.id)).not.toContain(mapping.id);
    });

    it('replays a command for the person who gave it, and for nobody else or anything else', async () => {
        const [erpRecordId, other] = [await customer(), await customer()];
        const input = { commandId: cmd(), crmEntity: 'CRM_ACCOUNT' as const, crmRecordId: `crm-${token()}`, erpRecordId };
        const first = await mapErpCrmRecord(clerk, input);
        await unlinkErpCrmMapping(clerk, first.mapping.id);
        // The replay answers with the mapping as it stands, and brings nothing back.
        expect(await mapErpCrmRecord(clerk, input)).toMatchObject({ replayed: true, mapping: { id: first.mapping.id, state: 'UNLINKED' } });
        expect(Object.keys((await mapErpCrmRecord(clerk, input)).mapping)).not.toContain('commandFingerprint');
        const owner = await w.ctxOf(w.T1, 'owner');
        expect(await reasonOf(mapErpCrmRecord(owner, input))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(mapErpCrmRecord(clerk, { ...input, erpRecordId: other }))).toBe('ERP_COMMAND_REUSED');
        expect(await prisma.erpCrmMapping.count({ where: { tenantId: w.T1, crmRecordId: input.crmRecordId } })).toBe(1);
    });

    it('replaces only the mapping in force: one already replaced is refused, naming what stands', async () => {
        const [c1, c2, c3] = [await customer(), await customer(), await customer()];
        const crmRecordId = `crm-${token()}`;
        const map = (erpRecordId: string, replacesMappingId?: string) => mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId, erpRecordId, replacesMappingId });
        const first = (await map(c1)).mapping;
        const second = (await map(c2, first.id)).mapping;
        expect(await conflictOf(map(c3))).toMatchObject({ status: 409, reason: 'ERP_CRM_MAPPING_CHANGED', current: [{ id: second.id }] });
        expect(await conflictOf(map(c3, first.id))).toMatchObject({ reason: 'ERP_CRM_MAPPING_CHANGED', current: [{ id: second.id }] });
        await unlinkErpCrmMapping(clerk, second.id);
        // Nothing is in force now, so there is nothing to replace.
        expect(await conflictOf(map(c3, second.id))).toMatchObject({ reason: 'ERP_CRM_MAPPING_CHANGED', current: [] });
        const third = (await map(c3)).mapping;
        const all = await prisma.erpCrmMapping.findMany({ where: { tenantId: w.T1, crmRecordId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, state: true, endedByUserId: true } });
        expect(all).toEqual([
            { id: first.id, state: 'REPLACED', endedByUserId: w.user.clerk },
            { id: second.id, state: 'UNLINKED', endedByUserId: w.user.clerk },
            { id: third.id, state: 'EFFECTIVE', endedByUserId: null },
        ]);
        expect((await trailOf(second.id, 'ERP_CRM_MAPPING_CREATED'))[0].details).toMatchObject({ crmEntity: 'CRM_ACCOUNT', replacesMappingId: first.id });
    });

    it('unlinks once: again answers the ended mapping, a replaced one stays replaced, and a stranger’s is a 404', async () => {
        const erpRecordId = await customer();
        const crmRecordId = `crm-${token()}`;
        const { mapping } = await mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId, erpRecordId });
        for (const id of ['', 'no-such-mapping']) expect(await reasonOf(unlinkErpCrmMapping(clerk, id))).toBe('status-404');
        expect(await reasonOf(unlinkErpCrmMapping(owner2, mapping.id))).toBe('status-404');
        const ended = await unlinkErpCrmMapping(clerk, mapping.id);
        expect(ended).toMatchObject({ id: mapping.id, state: 'UNLINKED' });
        expect(await unlinkErpCrmMapping(clerk, mapping.id)).toEqual(ended);
        expect(await trailOf(mapping.id, 'ERP_CRM_MAPPING_UNLINKED')).toHaveLength(1);

        const again = (await mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId, erpRecordId })).mapping;
        await mapErpCrmRecord(clerk, { commandId: cmd(), crmEntity: 'CRM_ACCOUNT', crmRecordId, erpRecordId: await customer(), replacesMappingId: again.id });
        expect(await unlinkErpCrmMapping(clerk, again.id)).toMatchObject({ state: 'REPLACED' });
        expect(await trailOf(again.id, 'ERP_CRM_MAPPING_UNLINKED')).toEqual([]);
    });
});
