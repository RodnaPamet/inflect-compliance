/**
 * Infleqt Audit 4Ug (#6450) against a real database: an audit firm's three
 * request fields (owner decisions 124-127).
 *
 *   - the firm's owners and admins name a field and keep its list; staff and
 *     a firm outside the audit edition are refused; labels are one live name
 *     per field (any case, in any script), values are retired and restored,
 *     never deleted;
 *   - every client workspace of the firm reads the same named fields; a
 *     workspace of another firm, or outside the audit edition, reads none;
 *   - a request holds one live value per named field, set on create and edit
 *     by whoever may edit it; another firm's value, a retired value, a value
 *     of another slot and a field not in use are refused, by the usecase and
 *     by the database; a value retired after it was set stays and shows;
 *   - the list carries the values and filters by them, and copy-forward
 *     brings the live ones;
 *   - the client reads the values and cannot set them.
 */
import { PrismaClient, Role, type OrgRole } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getOrgPermissions } from '@/lib/permissions';
import {
    addFirmRequestFieldValue,
    getFirmRequestFields,
    nameFirmRequestField,
    renameFirmRequestFieldValue,
    setFirmRequestFieldValueRetired,
} from '@/app-layer/usecases/firm-request-fields';
import {
    copyEvidenceRequestsForward,
    createEvidenceRequest,
    getEvidenceRequest,
    listEvidenceRequests,
    listFirmRequestFields,
    updateEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { getClientEvidenceRequest, listClientEvidenceRequests } from '@/app-layer/usecases/client-evidence-requests';
import type { OrgContext, RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const ORG = 'firm-fields-it-org';
const OTHER_ORG = 'firm-fields-it-org2';
const COMPLIANCE_ORG = 'firm-fields-it-comp';
const A = 'firm-fields-it-a';
const A2 = 'firm-fields-it-a2';
const B = 'firm-fields-it-b';
const C = 'firm-fields-it-c';
const EMAIL = '@firm-fields-it.test';
const KEYS = ['partner', 'staff', 'lead', 'client', 'other'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
let nextAuditId = '';

function orgCtx(organizationId: string, userKey: string, orgRole: OrgRole, edition: 'AUDIT' | 'COMPLIANCE' = 'AUDIT'): OrgContext {
    return {
        requestId: `req-${userKey}`,
        userId: people[userKey],
        organizationId,
        orgSlug: organizationId,
        orgRole,
        permissions: getOrgPermissions(orgRole, edition),
        edition,
    };
}

async function clear() {
    for (const t of [A, A2, B, C]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, A2, B, C]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, A2, B, C] } } });
    await deleteOrgAuditRowsForOrganizations(prisma, [ORG, OTHER_ORG, COMPLIANCE_ORG]);
    for (const o of [ORG, OTHER_ORG, COMPLIANCE_ORG]) {
        await prisma.auditFirmRequestFieldValue.deleteMany({ where: { organizationId: o } });
        await prisma.auditFirmRequestField.deleteMany({ where: { organizationId: o } });
    }
    await prisma.organization.deleteMany({ where: { id: { in: [ORG, OTHER_ORG, COMPLIANCE_ORG] } } });
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function user(key: string) {
    const email = `${key}${EMAIL}`;
    people[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
}

function valueId(fields: Awaited<ReturnType<typeof getFirmRequestFields>>, slot: number, label: string): string {
    const v = fields.fields.find((f) => f.slot === slot)?.values.find((x) => x.label === label);
    if (!v) throw new Error(`no value ${label} in slot ${slot}`);
    return v.id;
}

let area = { inventory: '', revenue: '' };
let line = { stock: '' };

beforeAll(async () => {
    await clear();
    for (const k of KEYS) await user(k);
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.organization.create({ data: { id: OTHER_ORG, name: 'Other firm', slug: OTHER_ORG, productEdition: 'AUDIT' } });
    await prisma.organization.create({
        data: { id: COMPLIANCE_ORG, name: 'Compliance org', slug: COMPLIANCE_ORG, productEdition: 'COMPLIANCE' },
    });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: A2, name: A2, slug: A2, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: OTHER_ORG } });
    await prisma.tenant.create({ data: { id: C, name: C, slug: C, organizationId: COMPLIANCE_ORG } });
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: A, userId: people.lead, role: Role.AUDITOR },
            { tenantId: A, userId: people.client, role: Role.CLIENT, clientLevel: 'MANAGER' },
            { tenantId: A2, userId: people.lead, role: Role.AUDITOR },
            { tenantId: B, userId: people.other, role: Role.AUDITOR },
            { tenantId: C, userId: people.other, role: Role.AUDITOR },
        ],
    });
    ctx.lead = makeRequestContext(Role.AUDITOR, { tenantId: A, tenantSlug: A, userId: people.lead });
    ctx.leadA2 = makeRequestContext(Role.AUDITOR, { tenantId: A2, tenantSlug: A2, userId: people.lead });
    ctx.client = makeRequestContext(Role.CLIENT, {
        tenantId: A,
        tenantSlug: A,
        userId: people.client,
        client: { level: 'MANAGER' },
    });
    ctx.otherB = makeRequestContext(Role.AUDITOR, { tenantId: B, tenantSlug: B, userId: people.other });
    ctx.otherC = makeRequestContext(Role.AUDITOR, { tenantId: C, tenantSlug: C, userId: people.other });
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026', status: 'IN_PROGRESS' } })).id;
    nextAuditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2027', status: 'PLANNED' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('the firm keeps its fields', () => {
    it('an admin names two fields and fills their lists; every slot is listed, named or not', async () => {
        const admin = orgCtx(ORG, 'partner', 'ORG_ADMIN');
        await nameFirmRequestField(admin, 1, 'Area');
        await nameFirmRequestField(admin, 2, '  Line  ');
        await addFirmRequestFieldValue(admin, 1, 'Inventory');
        await addFirmRequestFieldValue(admin, 1, 'Revenue');
        const view = await addFirmRequestFieldValue(admin, 2, 'Stock');
        expect(view.canManage).toBe(true);
        expect(view.fields.map((f) => [f.slot, f.name, f.values.map((v) => v.label)])).toEqual([
            [1, 'Area', ['Inventory', 'Revenue']],
            [2, 'Line', ['Stock']],
            [3, null, []],
        ]);
        area = { inventory: valueId(view, 1, 'Inventory'), revenue: valueId(view, 1, 'Revenue') };
        line = { stock: valueId(view, 2, 'Stock') };
        const trail = await prisma.orgAuditLog.findMany({ where: { organizationId: ORG, action: 'ORG_REQUEST_FIELDS_CHANGED' } });
        expect(trail).toHaveLength(5);
        expect(JSON.stringify(trail.map((r) => r.detailsJson))).not.toMatch(/Inventory|Area/);
    });

    it('refuses a second live value with the same name, in any case', async () => {
        await expect(addFirmRequestFieldValue(orgCtx(ORG, 'partner', 'ORG_ADMIN'), 1, 'inventory')).rejects.toMatchObject({
            status: 409,
            details: { reason: 'FIRM_FIELD_VALUE_TAKEN' },
        });
    });

    it('keeps a value whose lower case is the database’s to say, and still refuses its twin by case', async () => {
        const other = orgCtx(OTHER_ORG, 'other', 'ORG_ADMIN');
        await nameFirmRequestField(other, 3, 'City');
        // JavaScript lowers the dotted I to two characters and a final sigma to ς; Postgres does neither.
        for (const label of ['İstanbul', 'ΟΔΟΣ', 'МАТЕРИАЛНИ ЗАПАСИ']) await addFirmRequestFieldValue(other, 3, label);
        const view = await getFirmRequestFields(other);
        expect(view.fields[2].values.map((v) => v.label).sort()).toEqual(['İstanbul', 'МАТЕРИАЛНИ ЗАПАСИ', 'ΟΔΟΣ'].sort());

        for (const twin of ['İSTANBUL', 'οδοσ', 'Материални запаси']) {
            await expect(addFirmRequestFieldValue(other, 3, twin)).rejects.toMatchObject({
                status: 409,
                details: { reason: 'FIRM_FIELD_VALUE_TAKEN' },
            });
        }

        const stock = valueId(view, 3, 'МАТЕРИАЛНИ ЗАПАСИ');
        await expect(renameFirmRequestFieldValue(other, stock, 'İSTANBUL')).rejects.toMatchObject({
            status: 409,
            details: { reason: 'FIRM_FIELD_VALUE_TAKEN' },
        });
        const renamed = await renameFirmRequestFieldValue(other, stock, 'ΛΟΓΟΣ');
        expect(renamed.fields[2].values.find((v) => v.id === stock)?.label).toBe('ΛΟΓΟΣ');
        await nameFirmRequestField(other, 3, null);
    });

    it('refuses staff and a firm outside the audit edition; staff still read', async () => {
        const staff = orgCtx(ORG, 'staff', 'ORG_READER');
        await expect(nameFirmRequestField(staff, 3, 'Assertion')).rejects.toMatchObject({ status: 403 });
        await expect(addFirmRequestFieldValue(staff, 1, 'Payroll')).rejects.toMatchObject({ status: 403 });
        const read = await getFirmRequestFields(staff);
        expect(read.canManage).toBe(false);
        expect(read.fields[0].name).toBe('Area');
        await expect(
            nameFirmRequestField(orgCtx(COMPLIANCE_ORG, 'partner', 'ORG_ADMIN', 'COMPLIANCE'), 1, 'Area'),
        ).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_IN_EDITION' } });
    });

    it('every client workspace of the firm reads the same named fields; other firms read none', async () => {
        const a = await listFirmRequestFields(ctx.lead);
        const a2 = await listFirmRequestFields(ctx.leadA2);
        expect(a.fields.map((f) => f.name)).toEqual(['Area', 'Line']);
        expect(a2).toEqual(a);
        expect((await listFirmRequestFields(ctx.otherB)).fields).toEqual([]);
        expect((await listFirmRequestFields(ctx.otherC)).fields).toEqual([]);
    });
});

describe('a request holds the firm’s values', () => {
    let requestId = '';

    it('is created with values, which both sides read', async () => {
        const r = await createEvidenceRequest(ctx.lead, {
            auditId,
            title: 'Stock count',
            requesteeIds: [people.client],
            open: true,
            firmFields: { '1': area.inventory, '2': line.stock },
        });
        requestId = r.id;
        expect(r.firmFields).toEqual([
            { slot: 1, name: 'Area', value: { id: area.inventory, label: 'Inventory' } },
            { slot: 2, name: 'Line', value: { id: line.stock, label: 'Stock' } },
        ]);
        const client = await getClientEvidenceRequest(ctx.client, requestId);
        expect(client.firmFields.map((f) => f.value?.label)).toEqual(['Inventory', 'Stock']);
        const clientList = await listClientEvidenceRequests(ctx.client, {});
        expect(clientList.requests.find((x) => x.id === requestId)?.firmFields).toHaveLength(2);
    });

    it('is changed and cleared on edit', async () => {
        const r = await updateEvidenceRequest(ctx.lead, requestId, { firmFields: { '1': area.revenue, '2': null } });
        expect(r.firmFields.map((f) => f.value?.label ?? null)).toEqual(['Revenue', null]);
        await updateEvidenceRequest(ctx.lead, requestId, { firmFields: { '2': line.stock } });
    });

    it('refuses a value of another slot, of a field not in use, or of another firm', async () => {
        await expect(updateEvidenceRequest(ctx.lead, requestId, { firmFields: { '1': line.stock } })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'FIRM_FIELD_VALUE_UNKNOWN' },
        });
        await expect(updateEvidenceRequest(ctx.lead, requestId, { firmFields: { '3': area.inventory } })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'FIRM_FIELD_NOT_IN_USE' },
        });
        const other = orgCtx(OTHER_ORG, 'other', 'ORG_ADMIN');
        await nameFirmRequestField(other, 1, 'Area');
        const foreign = valueId(await addFirmRequestFieldValue(other, 1, 'Inventory'), 1, 'Inventory');
        await expect(updateEvidenceRequest(ctx.lead, requestId, { firmFields: { '1': foreign } })).rejects.toMatchObject({
            status: 400,
        });
    });

    it('the database refuses what the usecase would, whoever writes', async () => {
        const foreign = (await prisma.auditFirmRequestFieldValue.findFirstOrThrow({ where: { organizationId: OTHER_ORG } })).id;
        await expect(
            prisma.auditEvidenceRequest.update({ where: { id: requestId }, data: { firmFieldValue1Id: foreign } }),
        ).rejects.toThrow(/FIRM_FIELD_VALUE_MISMATCH/);
        await expect(
            prisma.auditEvidenceRequest.update({ where: { id: requestId }, data: { firmFieldValue1Id: line.stock } }),
        ).rejects.toThrow(/FIRM_FIELD_VALUE_MISMATCH/);
    });

    it('the client cannot set a value: it holds no write to the request', async () => {
        await expect(updateEvidenceRequest(ctx.client, requestId, { firmFields: { '1': area.inventory } })).rejects.toBeDefined();
        expect((await getEvidenceRequest(ctx.lead, requestId)).firmFields[0].value?.label).toBe('Revenue');
    });

    it('a rename shows everywhere; a retired value stays where it is, is offered nowhere and cannot be set again', async () => {
        const admin = orgCtx(ORG, 'partner', 'ORG_ADMIN');
        await renameFirmRequestFieldValue(admin, area.revenue, 'Revenue and receivables');
        await setFirmRequestFieldValueRetired(admin, area.revenue, true);
        const r = await getEvidenceRequest(ctx.lead, requestId);
        expect(r.firmFields[0].value?.label).toBe('Revenue and receivables');
        // Saving the request again keeps the retired value it already holds.
        await updateEvidenceRequest(ctx.lead, requestId, { firmFields: { '1': area.revenue }, title: 'Stock count (v2)' });
        const fresh = await createEvidenceRequest(ctx.lead, { auditId, title: 'Another' });
        await expect(updateEvidenceRequest(ctx.lead, fresh.id, { firmFields: { '1': area.revenue } })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'FIRM_FIELD_VALUE_UNKNOWN' },
        });
        await setFirmRequestFieldValueRetired(admin, area.revenue, false);
    });

    it('the list carries the values and filters by them', async () => {
        const all = await listEvidenceRequests(ctx.lead, { auditId });
        expect(all.requests.find((x) => x.id === requestId)?.firmFields[1].value?.label).toBe('Stock');
        const byStock = await listEvidenceRequests(ctx.lead, { auditId, firmField2: line.stock });
        expect(byStock.requests.map((x) => x.id)).toEqual([requestId]);
        const byInventory = await listEvidenceRequests(ctx.lead, { auditId, firmField1: area.inventory });
        expect(byInventory.requests).toHaveLength(0);
    });

    it('copying forward brings the live values and drops a retired one', async () => {
        const admin = orgCtx(ORG, 'partner', 'ORG_ADMIN');
        await setFirmRequestFieldValueRetired(admin, line.stock, true);
        const copy = await copyEvidenceRequestsForward(ctx.lead, {
            fromAuditId: auditId,
            toAuditId: nextAuditId,
            requestIds: [requestId],
        });
        const copied = await getEvidenceRequest(ctx.lead, copy.createdIds[0]);
        expect(copied.firmFields.map((f) => f.value?.label ?? null)).toEqual(['Revenue and receivables', null]);
        await setFirmRequestFieldValueRetired(admin, line.stock, false);
    });

    it('a field taken out of use is shown nowhere and its values stay', async () => {
        const admin = orgCtx(ORG, 'partner', 'ORG_ADMIN');
        await nameFirmRequestField(admin, 2, null);
        expect((await getEvidenceRequest(ctx.lead, requestId)).firmFields.map((f) => f.name)).toEqual(['Area']);
        expect((await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: requestId } })).firmFieldValue2Id).toBe(
            line.stock,
        );
        await nameFirmRequestField(admin, 2, 'Line');
    });
});
