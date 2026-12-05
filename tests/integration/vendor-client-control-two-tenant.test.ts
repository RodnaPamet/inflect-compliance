/**
 * `VendorClientControl` under two tenants (#6017): tenant B cannot attach a
 * client-side control to tenant A's vendor, point one at A's control or A's
 * report, or read, change or remove A's rows, through the real usecases with
 * RLS live. Deleting the linked control or report nulls only that pointer
 * (column-scoped SET NULL) and keeps the row and its tenant.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import {
    addVendorClientControl,
    listVendorClientControls,
    removeVendorClientControl,
    updateVendorClientControl,
} from '@/app-layer/usecases/vendor-client-controls';
import { runInTenantContext } from '@/lib/db-context';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const globalPrisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `vcc2t-${randomUUID().slice(0, 8)}`;
const A = `t-${TAG}-a`;
const B = `t-${TAG}-b`;
let USER_A = '';
let USER_B = '';

const ctxOf = (tenantId: string, userId: string) =>
    makeRequestContext('OWNER', { tenantId, userId, role: 'OWNER' });

describeFn('VendorClientControl — tenant isolation', () => {
    let vendorA = '';
    let vendorB = '';
    let controlA = '';
    let controlB = '';
    let docA = '';
    let rowA = '';

    beforeAll(async () => {
        for (const id of [A, B]) {
            await globalPrisma.tenant.upsert({ where: { id }, update: {}, create: { id, name: id, slug: id } });
        }
        USER_A = (await globalPrisma.user.create({ data: { email: `${TAG}-a@example.test`, emailHash: `${TAG}-a` } })).id;
        USER_B = (await globalPrisma.user.create({ data: { email: `${TAG}-b@example.test`, emailHash: `${TAG}-b` } })).id;

        vendorA = (await globalPrisma.vendor.create({ data: { tenantId: A, name: `A vendor ${TAG}` } })).id;
        vendorB = (await globalPrisma.vendor.create({ data: { tenantId: B, name: `B vendor ${TAG}` } })).id;
        controlA = (await globalPrisma.control.create({ data: { tenantId: A, name: 'A control', code: 'A-1' } })).id;
        controlB = (await globalPrisma.control.create({ data: { tenantId: B, name: 'B control', code: 'B-1' } })).id;
        docA = (
            await globalPrisma.vendorDocument.create({
                data: { tenantId: A, vendorId: vendorA, type: 'SOC1_TYPE2', title: 'A SOC 1', uploadedByUserId: USER_A },
            })
        ).id;

        rowA = (
            await addVendorClientControl(ctxOf(A, USER_A), vendorA, {
                reference: 'CUEC 1',
                description: 'A reviews user access quarterly',
                documentId: docA,
                controlId: controlA,
            })
        ).id;
    });

    afterAll(async () => {
        if (USER_A) {
            await globalPrisma.vendor.deleteMany({ where: { tenantId: { in: [A, B] } } });
            await globalPrisma.control.deleteMany({ where: { tenantId: { in: [A, B] } } });
            await deleteAuditRowsForTenants(globalPrisma, A);
            await deleteAuditRowsForTenants(globalPrisma, B);
            await globalPrisma.user.deleteMany({ where: { id: { in: [USER_A, USER_B] } } });
            await globalPrisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        }
        await globalPrisma.$disconnect();
    });

    it("tenant A's row exists, linked, with its text readable to A (positive control)", async () => {
        const list = await listVendorClientControls(ctxOf(A, USER_A), vendorA);
        expect(list.summary).toEqual({ total: 1, linked: 1, truncated: false });
        expect(list.rows[0].description).toBe('A reviews user access quarterly');
        expect(list.rows[0].control?.id).toBe(controlA);
        expect(list.rows[0].document?.id).toBe(docA);
    });

    it('stores the paraphrase encrypted at rest', async () => {
        const raw = await globalPrisma.vendorClientControl.findUnique({ where: { id: rowA } });
        expect(raw?.description).not.toBe('A reviews user access quarterly');
        expect(raw?.description).toMatch(/^v[12]:/);
    });

    it("B cannot attach a row to A's vendor", async () => {
        await expect(
            addVendorClientControl(ctxOf(B, USER_B), vendorA, { description: 'x' }),
        ).rejects.toThrow(/Vendor not found/);
        expect(await globalPrisma.vendorClientControl.count({ where: { tenantId: B } })).toBe(0);
    });

    it("B cannot point its own row at A's control or A's report", async () => {
        await expect(
            addVendorClientControl(ctxOf(B, USER_B), vendorB, { description: 'x', controlId: controlA }),
        ).rejects.toThrow(/not one of this workspace/);
        await expect(
            addVendorClientControl(ctxOf(B, USER_B), vendorB, { description: 'x', documentId: docA }),
        ).rejects.toThrow(/not one of this vendor/);
        expect(await globalPrisma.vendorClientControl.count({ where: { tenantId: B } })).toBe(0);
    });

    it('the database refuses a cross-tenant control pointer even when the usecase is bypassed', async () => {
        await expect(
            runInTenantContext(ctxOf(B, USER_B), (db) =>
                db.vendorClientControl.create({
                    data: {
                        tenantId: B,
                        vendorId: vendorB,
                        description: 'x',
                        controlId: controlA,
                        createdByUserId: USER_B,
                    },
                }),
            ),
        ).rejects.toThrow();
        expect(await globalPrisma.vendorClientControl.count({ where: { tenantId: B } })).toBe(0);
    });

    it("B's RLS-bound read sees none of A's rows, even naming A's vendor", async () => {
        const rows = await runInTenantContext(ctxOf(B, USER_B), (db) =>
            db.vendorClientControl.findMany({ where: { vendorId: vendorA } }),
        );
        expect(rows).toEqual([]);
        await expect(listVendorClientControls(ctxOf(B, USER_B), vendorA)).rejects.toThrow(/Vendor not found/);
    });

    it("B cannot change or remove A's row", async () => {
        await expect(
            updateVendorClientControl(ctxOf(B, USER_B), vendorA, rowA, { description: 'taken' }),
        ).rejects.toThrow(/not found/i);
        await expect(
            updateVendorClientControl(ctxOf(B, USER_B), vendorB, rowA, { controlId: controlB }),
        ).rejects.toThrow(/not found/i);
        await expect(removeVendorClientControl(ctxOf(B, USER_B), vendorB, rowA)).rejects.toThrow(/not found/i);
        const raw = await globalPrisma.vendorClientControl.findUnique({ where: { id: rowA } });
        expect(raw?.controlId).toBe(controlA);
        expect(raw?.tenantId).toBe(A);
    });

    it('deleting the linked control and report nulls only those pointers and keeps the row', async () => {
        await globalPrisma.control.delete({ where: { id: controlA } });
        await globalPrisma.vendorDocument.delete({ where: { id: docA } });
        const raw = await globalPrisma.vendorClientControl.findUnique({ where: { id: rowA } });
        expect(raw).toEqual(expect.objectContaining({ tenantId: A, vendorId: vendorA, controlId: null, documentId: null }));
        const list = await listVendorClientControls(ctxOf(A, USER_A), vendorA);
        expect(list.summary).toEqual({ total: 1, linked: 0, truncated: false });
    });

    it('deleting the vendor removes its rows', async () => {
        await globalPrisma.vendor.delete({ where: { id: vendorA } });
        expect(await globalPrisma.vendorClientControl.count({ where: { tenantId: A } })).toBe(0);
    });
});
