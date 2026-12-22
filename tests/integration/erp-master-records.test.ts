/**
 * P14.1 — ERP MASTER RECORDS (Inflect Business), against the real database
 * with row-level security live.
 *
 * What the part carries: an ERP-only workspace (no CRM) keeps customers,
 * suppliers, units and items, directly and by import; a supplier is the Vendor
 * register's counterparty, never a second register; a tax registration is
 * held by one record per workspace; an import never overwrites and replays by
 * key; ERP names a CRM record only through an explicit mapping; numbers are
 * allocated once under concurrency; another workspace sees nothing.
 *
 * Contexts come from the same reader the request builders use
 * (`resolveTenantContext`), never from hand-set permissions or modules.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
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
    linkErpSupplierToVendor,
    listErpCustomers,
    listErpItems,
    updateErpCustomer,
} from '@/app-layer/usecases/erp/master-records';
import { importErpMasterRecords } from '@/app-layer/usecases/erp/imports';
import { listErpCrmMappings, mapErpCrmRecord, unlinkErpCrmMapping } from '@/app-layer/usecases/erp/record-mappings';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `erp-a-${SUITE}`;
const ORG_B = `erp-b-${SUITE}`;
const ORG_C = `erp-c-${SUITE}`;
/** Holds ERP only (no CRM). */
const T1 = `erp-t1-${SUITE}`;
/** Another organization's ERP workspace. */
const T2 = `erp-t2-${SUITE}`;
/** Flagged, but its organization holds no grant: ERP is off. */
const T3 = `erp-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const ORGS = [ORG_A, ORG_B, ORG_C];

const saved = process.env.MODULE_PREVIEW_ERP_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'clerk' | 'reader' | 'auditor' | 'owner2' | 'owner3', string> = {
    owner: '', clerk: '', reader: '', auditor: '', owner2: '', owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return e.details?.reason ?? `status-${e.status ?? 'none'}`;
    }
    return 'resolved';
}

async function statusOf(p: Promise<unknown>): Promise<number | 'resolved'> {
    try {
        await p;
    } catch (err) {
        return (err as { status?: number }).status ?? 0;
    }
    return 'resolved';
}

let vendorId = '';
let otherVendorId = '';

beforeAll(async () => {
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    for (const slug of ORGS) {
        orgId[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    }
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'ERP' },
            { organizationId: orgId[ORG_B], module: 'ERP' },
        ],
    });
    const orgOf: Record<string, string> = { [T1]: ORG_A, [T2]: ORG_B, [T3]: ORG_C };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    }
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `erp-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `ERP ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.clerk, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T1, userId: user.auditor, role: Role.AUDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });
    vendorId = (await prisma.vendor.create({ data: { tenantId: T1, name: 'Северна Доставка ЕООД' } })).id;
    otherVendorId = (await prisma.vendor.create({ data: { tenantId: T1, name: 'Acme Parts Ltd' } })).id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.erpImportBatch.deleteMany(inTenants);
    await prisma.erpCrmMapping.deleteMany(inTenants);
    await prisma.erpTaxRegistration.deleteMany(inTenants);
    await prisma.erpItem.deleteMany(inTenants);
    await prisma.erpUnit.deleteMany(inTenants);
    await prisma.erpSupplier.deleteMany(inTenants);
    await prisma.erpCustomer.deleteMany(inTenants);
    await prisma.vendor.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('ERP master records (P14.1)', () => {
    it('keeps customers in an ERP-only workspace, numbered once under concurrency', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        expect(clerk.heldModules).toEqual(['ERP']);
        const made = await Promise.all(
            ['Бета ООД', 'Gamma GmbH', 'Delta SA', 'Epsilon AD'].map((legalName) => createErpCustomer(clerk, { legalName, countryCode: 'bg' })),
        );
        expect(new Set(made.map((c) => c.customerNumber)).size).toBe(4);
        expect(made.map((c) => c.customerNumber).sort()).toEqual([1, 2, 3, 4]);
        expect(made[0].countryCode).toBe('BG');

        const list = await listErpCustomers(clerk, { q: 'бета' });
        expect(list.items.map((c) => c.id)).toEqual([made[0].id]);

        const changed = await updateErpCustomer(clerk, made[1].id, { expectedVersion: 1, currency: 'bgn' });
        expect(changed.version).toBe(2);
        expect(changed.currency).toBe('BGN');
        expect(await reasonOf(updateErpCustomer(clerk, made[1].id, { expectedVersion: 1, currency: 'EUR' }))).toBe('ERP_STALE_VERSION');

        // The number never changes, even for the owning client.
        await expect(prisma.erpCustomer.update({ where: { id: made[0].id }, data: { customerNumber: 99 } })).rejects.toThrow(/ERP_PARTY_FIXED/);
    });

    it('holds one live tax registration per number, and ends it rather than rewriting it', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const a = await createErpCustomer(clerk, { legalName: 'Registrant A', countryCode: 'BG' });
        const b = await createErpCustomer(clerk, { legalName: 'Registrant B', countryCode: 'BG' });
        const added = await addErpTaxRegistration(clerk, { customerId: a.id }, {
            registrationKind: 'VAT', countryCode: 'BG', registrationNumber: 'BG 123 456 789', validFrom: '2026-01-01',
        });
        expect(added.created).toBe(true);
        expect(added.registration.registrationNumber).toBe('123456789');
        const again = await addErpTaxRegistration(clerk, { customerId: a.id }, {
            registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '123456789', validFrom: '2026-01-01',
        });
        expect(again.created).toBe(false);
        expect(await reasonOf(addErpTaxRegistration(clerk, { customerId: b.id }, {
            registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '123456789', validFrom: '2026-02-01',
        }))).toBe('ERP_TAX_REGISTRATION_TAKEN');

        // Another workspace may hold the same number.
        const owner2 = await ctxOf(T2, user.owner2);
        const there = await createErpCustomer(owner2, { legalName: 'Registrant A', countryCode: 'BG' });
        expect((await addErpTaxRegistration(owner2, { customerId: there.id }, {
            registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '123456789', validFrom: '2026-01-01',
        })).created).toBe(true);

        await endErpTaxRegistration(clerk, added.registration.id, '2026-06-30');
        expect(await reasonOf(endErpTaxRegistration(clerk, added.registration.id, '2026-07-30'))).toBe('ERP_TAX_REGISTRATION_ENDED');
        await expect(prisma.erpTaxRegistration.update({ where: { id: added.registration.id }, data: { registrationNumber: '999999999' } }))
            .rejects.toThrow(/ERP_TAX_REGISTRATION_FIXED/);
        // Once ended, the number is free for the next holder.
        expect((await addErpTaxRegistration(clerk, { customerId: b.id }, {
            registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '123456789', validFrom: '2026-07-01',
        })).created).toBe(true);
        const detail = await getErpCustomer(clerk, a.id);
        expect(detail.registrations[0].validTo?.toISOString().slice(0, 10)).toBe('2026-06-30');
    });

    it('keeps a supplier on the Vendor register: no unlinked duplicate, one supplier per vendor, never re-pointed', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        expect(await reasonOf(createErpSupplier(clerk, { legalName: 'северна доставка ЕООД', countryCode: 'BG' }))).toBe('ERP_SUPPLIER_VENDOR_MATCH');
        const linked = await createErpSupplier(clerk, { legalName: 'Северна Доставка ЕООД', countryCode: 'BG', vendorId });
        expect(linked.vendorId).toBe(vendorId);
        expect(await reasonOf(createErpSupplier(clerk, { legalName: 'Northern Supply', countryCode: 'BG', vendorId }))).toBe('ERP_SUPPLIER_VENDOR_TAKEN');
        expect(await reasonOf(createErpSupplier(clerk, { legalName: 'Ghost', countryCode: 'BG', vendorId: 'not-a-vendor' }))).toBe('ERP_SUPPLIER_VENDOR_UNKNOWN');

        // A party that only shares a name is written once its creator says so.
        const other = await createErpSupplier(clerk, { legalName: 'Acme Parts Ltd', countryCode: 'GB', notTheVendor: true });
        expect(other.vendorId).toBeNull();
        expect(await reasonOf(linkErpSupplierToVendor(clerk, linked.id, otherVendorId, linked.version))).toBe('ERP_SUPPLIER_VENDOR_FIXED');
        const nowLinked = await linkErpSupplierToVendor(clerk, other.id, otherVendorId, other.version);
        expect(nowLinked.vendorId).toBe(otherVendorId);
        await expect(prisma.erpSupplier.update({ where: { id: other.id }, data: { vendorId: vendorId } })).rejects.toThrow();

        // A soft-deleted vendor is not linkable.
        const gone = await prisma.vendor.create({ data: { tenantId: T1, name: 'Retired Vendor', deletedAt: new Date() } });
        expect(await reasonOf(createErpSupplier(clerk, { legalName: 'Retired Vendor', countryCode: 'BG', vendorId: gone.id }))).toBe('ERP_SUPPLIER_VENDOR_UNKNOWN');
        // ...and its name is no reason to refuse an unlinked supplier.
        expect((await createErpSupplier(clerk, { legalName: 'Retired Vendor', countryCode: 'BG' })).vendorId).toBeNull();
    });

    it('imports without overwriting, replays by key and refuses a reused key', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const unit = await createErpUnit(clerk, { unitCode: 'pcs', unitLabel: 'бр.' });
        await createErpItem(clerk, { sku: 'SKU-1', itemLabel: 'Widget', unitId: unit.id, listPrice: '10.50', vatRateBp: 2000 });
        const lines = [
            { sku: 'SKU-1', itemLabel: 'widget', unitId: unit.id, listPrice: '11', vatRateBp: 2000 },
            { sku: 'SKU-1b', itemLabel: 'Gadget', unitId: unit.id, listPrice: '3', vatRateBp: 900 },
            { sku: 'SKU-1b', itemLabel: 'Gadget again', unitId: unit.id, listPrice: '3', vatRateBp: 900 },
            { sku: 'SKU-2', itemLabel: 'Other', unitId: unit.id, listPrice: '1,5', vatRateBp: 2000 },
            { sku: 'bad sku!', itemLabel: 'Bad', unitId: unit.id, listPrice: '1', vatRateBp: 2000 },
            { sku: 'SKU-3', itemLabel: 'No unit', unitId: 'missing-unit', listPrice: '1', vatRateBp: 2000 },
        ];
        const key = `items-${SUITE}`;
        const first = await importErpMasterRecords(clerk, { importKey: key, importKind: 'ITEMS', lines });
        expect(first.replayed).toBe(false);
        expect(first.outcomes.map((o) => o.outcome)).toEqual(['UNCHANGED', 'CREATED', 'CONFLICT', 'CREATED', 'REFUSED', 'REFUSED']);
        expect(first.outcomes[2].code).toBe('ERP_IMPORT_DUPLICATE_IN_FILE');
        // The UNCHANGED line did not overwrite the price.
        const items = await listErpItems(clerk, { q: 'SKU-1' });
        expect(items.items.find((i) => i.sku === 'SKU-1')?.listPrice).toBe('10.50');
        expect(items.items.find((i) => i.sku === 'SKU-2')).toBeUndefined();
        expect((await listErpItems(clerk, { q: 'other' })).items[0].listPrice).toBe('1.5');

        const replay = await importErpMasterRecords(clerk, { importKey: key, importKind: 'ITEMS', lines });
        expect(replay.replayed).toBe(true);
        expect(replay.batchId).toBe(first.batchId);
        expect(await prisma.erpItem.count({ where: { tenantId: T1 } })).toBe(3);
        expect(await reasonOf(importErpMasterRecords(clerk, { importKey: key, importKind: 'ITEMS', lines: lines.slice(1) }))).toBe('ERP_IMPORT_KEY_REUSED');
        // Another person with the same key and file is not a replay of somebody else's import.
        const owner = await ctxOf(T1, user.owner);
        expect(await reasonOf(importErpMasterRecords(owner, { importKey: key, importKind: 'ITEMS', lines }))).toBe('ERP_IMPORT_KEY_REUSED');
        await expect(prisma.erpImportBatch.update({ where: { id: first.batchId }, data: { refusedCount: 0 } })).rejects.toThrow(/ERP_WRITTEN_ONCE/);
    });

    it('imports suppliers against the Vendor register and registrations against their holders', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const result = await importErpMasterRecords(clerk, {
            importKey: `suppliers-${SUITE}`,
            importKind: 'SUPPLIERS',
            lines: [
                { legalName: 'Acme Parts Ltd', countryCode: 'GB' },
                { legalName: 'Fresh Supplier', countryCode: 'BG', registrations: [{ registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '200300400', validFrom: '2026-01-01' }] },
                { legalName: 'Fresh Supplier Twin', countryCode: 'BG', registrations: [{ registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '200300400', validFrom: '2026-01-01' }] },
                { legalName: 'Fresh Supplier', countryCode: 'BG' },
                { legalName: '', countryCode: 'BG' },
            ],
        });
        expect(result.outcomes.map((o) => [o.outcome, o.code ?? null])).toEqual([
            ['CONFLICT', 'ERP_IMPORT_POSSIBLE_DUPLICATE'],
            ['CREATED', null],
            ['CONFLICT', 'ERP_IMPORT_DUPLICATE_IN_FILE'],
            // Line 2 was written in this import: line 4 meets it by name.
            ['CONFLICT', 'ERP_IMPORT_POSSIBLE_DUPLICATE'],
            ['REFUSED', 'ERP_FIELD_INVALID'],
        ]);
        const again = await importErpMasterRecords(clerk, {
            importKey: `suppliers-2-${SUITE}`,
            importKind: 'SUPPLIERS',
            lines: [{ legalName: 'Fresh supplier', countryCode: 'BG', registrations: [{ registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '200300400', validFrom: '2026-01-01' }] }],
        });
        expect(again.outcomes[0]).toMatchObject({ outcome: 'UNCHANGED', recordId: result.outcomes[1].recordId });
    });

    it('names a CRM record only through an explicit mapping, in a workspace without CRM', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        expect(clerk.heldModules).not.toContain('CRM');
        const c1 = await createErpCustomer(clerk, { legalName: 'Mapped One', countryCode: 'BG' });
        const c2 = await createErpCustomer(clerk, { legalName: 'Mapped Two', countryCode: 'BG' });
        const cmd = `map-${SUITE}-1`;
        const first = await mapErpCrmRecord(clerk, { commandId: cmd, crmEntity: 'CRM_ACCOUNT', crmRecordId: 'crm-acct-1', erpRecordId: c1.id });
        expect(first.replayed).toBe(false);
        const replay = await mapErpCrmRecord(clerk, { commandId: cmd, crmEntity: 'CRM_ACCOUNT', crmRecordId: 'crm-acct-1', erpRecordId: c1.id });
        expect(replay).toMatchObject({ replayed: true, mapping: { id: first.mapping.id } });
        expect(await reasonOf(mapErpCrmRecord(clerk, { commandId: cmd, crmEntity: 'CRM_ACCOUNT', crmRecordId: 'crm-acct-1', erpRecordId: c2.id }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(mapErpCrmRecord(clerk, { commandId: `map-${SUITE}-2`, crmEntity: 'CRM_ACCOUNT', crmRecordId: 'crm-acct-1', erpRecordId: c2.id }))).toBe('ERP_CRM_MAPPING_CHANGED');
        expect(await reasonOf(mapErpCrmRecord(clerk, { commandId: `map-${SUITE}-3`, crmEntity: 'CRM_ACCOUNT', crmRecordId: 'crm-acct-2', erpRecordId: c1.id }))).toBe('ERP_CRM_MAPPING_CHANGED');
        const replaced = await mapErpCrmRecord(clerk, {
            commandId: `map-${SUITE}-4`, crmEntity: 'CRM_ACCOUNT', crmRecordId: 'crm-acct-1', erpRecordId: c2.id, replacesMappingId: first.mapping.id,
        });
        expect(replaced.mapping.replacesMappingId).toBe(first.mapping.id);
        const all = await listErpCrmMappings(clerk, { includeEnded: true });
        expect(all.find((m) => m.id === first.mapping.id)?.state).toBe('REPLACED');
        await unlinkErpCrmMapping(clerk, replaced.mapping.id);
        expect((await listErpCrmMappings(clerk)).some((m) => m.id === replaced.mapping.id)).toBe(false);
        await expect(prisma.erpCrmMapping.update({ where: { id: replaced.mapping.id }, data: { state: 'EFFECTIVE', endedAt: null } }))
            .rejects.toThrow(/ERP_CRM_MAPPING_FIXED/);
    });

    it('refuses by key and by module: reader and auditor read and change nothing, a workspace without ERP reads nothing', async () => {
        const reader = await ctxOf(T1, user.reader);
        expect((await listErpCustomers(reader)).items.length).toBeGreaterThan(0);
        expect(await reasonOf(createErpCustomer(reader, { legalName: 'Nope', countryCode: 'BG' }))).toBe('ERP_RECORDS_MANAGE_REQUIRED');
        const auditor = await ctxOf(T1, user.auditor);
        expect((await listErpCustomers(auditor)).items.length).toBeGreaterThan(0);
        expect(await reasonOf(createErpCustomer(auditor, { legalName: 'Nope', countryCode: 'BG' }))).toBe('ERP_RECORDS_MANAGE_REQUIRED');
        const owner3 = await ctxOf(T3, user.owner3);
        expect(await statusOf(listErpCustomers(owner3))).toBe(404);
        const denials = await prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entity: 'ErpCustomer' } });
        expect(denials).toBeGreaterThanOrEqual(1);
    });

    it('keeps each workspace to its own records', async () => {
        const owner2 = await ctxOf(T2, user.owner2);
        const theirs = await listErpCustomers(owner2);
        expect(theirs.items.every((c) => c.legalName === 'Registrant A')).toBe(true);
        const t1Customer = await prisma.erpCustomer.findFirst({ where: { tenantId: T1 }, select: { id: true } });
        expect(await statusOf(getErpCustomer(owner2, t1Customer!.id))).toBe(404);

        // Every ERP master table, through B's own context with RLS live: none of
        // A's rows are visible, and a row naming A is refused on write.
        const seen = await runInTenantContext(owner2, async (db) => ({
            customers: await db.erpCustomer.count({ where: { tenantId: T1 } }),
            suppliers: await db.erpSupplier.count({ where: { tenantId: T1 } }),
            registrations: await db.erpTaxRegistration.count({ where: { tenantId: T1 } }),
            units: await db.erpUnit.count({ where: { tenantId: T1 } }),
            items: await db.erpItem.count({ where: { tenantId: T1 } }),
            mappings: await db.erpCrmMapping.count({ where: { tenantId: T1 } }),
            imports: await db.erpImportBatch.count({ where: { tenantId: T1 } }),
        }));
        expect(seen).toEqual({ customers: 0, suppliers: 0, registrations: 0, units: 0, items: 0, mappings: 0, imports: 0 });
        expect(await prisma.erpUnit.count({ where: { tenantId: T1 } })).toBeGreaterThan(0);
        await expect(runInTenantContext(owner2, (db) =>
            db.erpUnit.create({ data: { tenantId: T1, unitCode: 'xx', unitLabel: 'Foreign' } }),
        )).rejects.toThrow();
        const t1Unit = await prisma.erpUnit.findFirst({ where: { tenantId: T1 }, select: { id: true, unitLabel: true } });
        const moved = await runInTenantContext(owner2, (db) =>
            db.erpUnit.updateMany({ where: { id: t1Unit!.id }, data: { unitLabel: 'Taken' } }),
        );
        expect(moved.count).toBe(0);
        expect((await prisma.erpUnit.findUnique({ where: { id: t1Unit!.id } }))?.unitLabel).toBe(t1Unit!.unitLabel);
    });
});
