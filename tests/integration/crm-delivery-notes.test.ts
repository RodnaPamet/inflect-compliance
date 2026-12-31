/**
 * P10.3 — CRM'S DELIVERY NOTES (Inflect Business), against the real database
 * with row-level security live and the local storage provider.
 *
 * The rules this part carries: a sales manager (a person holding
 * `crm.team_manage`) keeps delivery-note templates as frozen, numbered
 * versions of controlled custom fields, previews each as a DRAFT and retires
 * one for good; fulfilment (a person holding `crm.fulfilment`, which a
 * warehouse role holds without `crm.view`) reads confirmed orders with no
 * price, and issues ONE numbered note per delivery read from the stock
 * provider, from the latest version of an offered template, replayed under
 * its command and refused for a return, a changed or retired template, a
 * second note or a value the template does not take; the note's PDF is
 * stored once with its SHA-256, which the note, its file record and the
 * account timeline name, and every read checks the bytes again; a seller
 * reads a note only where they see its order; the database keeps every
 * version and note as written; and another workspace, or one without CRM,
 * sees nothing.
 */
import { randomUUID } from 'crypto';
import { Prisma, PrismaClient, Role } from '@prisma/client';
import { afterTheStoreChanged } from '../helpers/changed-store';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { readPdf } from '../helpers/read-pdf';
import { hashForLookup } from '@/lib/security/encryption';
import { getPermissionsForRole } from '@/lib/permissions';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount, updateCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { salesOrderReference } from '@/app-layer/usecases/crm/order-policy';
import { confirmCrmSalesOrder, createCrmSalesOrder, getCrmSalesOrder, type CrmSalesOrderDetail } from '@/app-layer/usecases/crm/orders';
import { createCrmStockConnection } from '@/app-layer/usecases/crm/stock-connections';
import { setCrmStockLink } from '@/app-layer/usecases/crm/stock-links';
import { refreshCrmStockMovements } from '@/app-layer/usecases/crm/stock-mirror';
import {
    addCrmDeliveryNoteTemplateVersion,
    createCrmDeliveryNoteTemplate,
    getCrmDeliveryNoteTemplate,
    listCrmDeliveryNoteTemplateChoices,
    listCrmDeliveryNoteTemplates,
    previewCrmDeliveryNoteTemplate,
    updateCrmDeliveryNoteTemplate,
} from '@/app-layer/usecases/crm/delivery-note-templates';
import {
    getCrmDeliveryNoteDocument,
    getCrmFulfilmentOrder,
    issueCrmDeliveryNote,
    listCrmFulfilmentOrders,
    previewCrmDeliveryNote,
} from '@/app-layer/usecases/crm/delivery-notes';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqdn-a-${SUITE}`;
const ORG_B = `cqdn-b-${SUITE}`;
const ORG_C = `cqdn-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqdn-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqdn-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqdn-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'seller2' | 'warehouse' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    seller2: '',
    warehouse: '',
    reader: '',
    owner2: '',
    owner3: '',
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

const OCCURRED = new Date('2026-12-18T09:00:00.000Z');

const fixture = {
    connectionId: '',
    dealId: '',
    privateDealId: '',
    privateAccountId: '',
    product: '',
    templateId: '',
    retiredTemplateId: '',
    foreignTemplateId: '',
};

const DEFINITION = {
    fields: [
        { key: 'carrier', kind: 'TEXT', required: true, labelEn: 'Carrier', labelBg: 'Превозвач', maxLength: 40 },
        {
            key: 'condition',
            kind: 'CHOICE',
            required: false,
            labelEn: 'Condition',
            labelBg: 'Състояние',
            choices: [
                { value: 'intact', labelEn: 'Intact', labelBg: 'Без забележки' },
                { value: 'damaged', labelEn: 'Damaged', labelBg: 'С повреда' },
            ],
        },
    ],
    closingLineEn: 'Goods received in the quantities shown.',
    closingLineBg: 'Стоката е получена в посочените количества.',
    showWarehouse: true,
    showLot: false,
};

function decide(ctx: RequestContext, revisionId: string, action: 'SUBMIT' | 'PRESENT' | 'ACCEPT', hash: string) {
    return decideCrmQuoteRevision(ctx, revisionId, {
        action,
        expectedHash: hash,
        commandId: randomUUID(),
        ...(action === 'ACCEPT'
            ? { acceptance: { method: 'SIGNED_DOCUMENT' as const, customerAcceptedAt: new Date().toISOString(), signatoryName: 'Maria Customerova', reference: 'PO-2026-0042' } }
            : {}),
    });
}

async function confirmedOrder(ctx: RequestContext, dealId: string, quantity: string): Promise<CrmSalesOrderDetail> {
    const { detail } = await createCrmQuote(ctx, { dealId, lines: [{ productId: fixture.product, quantity }], billingAddress: 'ул. Витоша 1, София' });
    for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) await decide(ctx, detail.current.id, action, detail.current.contentHash);
    const opened = await createCrmSalesOrder(ctx, { revisionId: detail.current.id });
    expect(opened.outcome).toBe('CREATED');
    const done = await confirmCrmSalesOrder(ctx, opened.order!.order.id, {
        channel: 'EMAIL',
        confirmedAt: new Date().toISOString(),
        expectedVersion: opened.order!.order.version,
        commandId: randomUUID(),
    });
    return done.order;
}

let lastSeq = 0;

/** A movement read from the synthetic provider onto the order; answers its id. */
async function delivered(orderId: string, orderNumber: number, quantity: string, kind: 'DELIVERY' | 'RETURN' = 'DELIVERY'): Promise<string> {
    const sourceId = `${kind}-${randomUUID().slice(0, 8)}`;
    lastSeq += 1;
    await prisma.crmStockFixtureMovement.create({
        data: {
            tenantId: T1,
            connectionId: fixture.connectionId,
            seq: lastSeq,
            sourceId,
            movementKind: kind,
            orderReference: salesOrderReference(orderNumber),
            deliveryReference: sourceId,
            occurredAt: OCCURRED,
            linesJson: [{ externalItemId: 'ITEM-1', unitCode: 'pcs', quantity, warehouseCode: 'WH1', lotCode: 'L-1' }] as Prisma.InputJsonValue,
        },
    });
    const seller = await ctxOf(T1, user.seller);
    expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1 });
    const movement = await prisma.crmStockMovement.findFirstOrThrow({ where: { tenantId: T1, orderId, sourceId }, select: { id: true } });
    return movement.id;
}

function issueInput(over: Record<string, unknown> = {}) {
    return {
        templateId: fixture.templateId,
        templateVersion: 2,
        locale: 'en',
        fieldValues: { carrier: 'Speedy', condition: 'intact' },
        commandId: `issue-${randomUUID()}`,
        ...over,
    } as Parameters<typeof issueCrmDeliveryNote>[2];
}

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_C], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_B] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cqdn-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQDN ${k}` } })).id;
    }
    // The warehouse role: fulfilment, and nothing else of CRM.
    const reader = getPermissionsForRole('READER');
    const warehouseRole = await prisma.tenantCustomRole.create({
        data: {
            tenantId: T1,
            name: `Warehouse ${SUITE}`,
            baseRole: Role.READER,
            permissionsJson: {
                ...reader,
                crm: Object.fromEntries(Object.keys(reader.crm).map((k) => [k, k === 'fulfilment'])),
            } as unknown as Prisma.InputJsonValue,
        },
    });
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T1, userId: user.warehouse, role: Role.READER, customRoleId: warehouseRole.id },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });

    const manager = await ctxOf(T1, user.manager);
    const settings = await getCrmQuoteSettings(manager);
    await updateCrmQuoteSettings(manager, {
        expectedVersion: settings.version,
        seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
    });
    fixture.product = (await createCrmProduct(manager, { productName: 'Стол', unitLabel: 'бр.', unitPrice: '100', taxRatePercent: '20' })).id;
    fixture.connectionId = (await createCrmStockConnection(manager, { provider: 'SYNTHETIC', connectionLabel: 'Main warehouse' })).id;
    await prisma.crmStockFixtureBalance.create({
        data: { tenantId: T1, connectionId: fixture.connectionId, externalItemId: 'ITEM-1', itemLabel: 'Item 1', unitCode: 'pcs', warehouseCode: 'WH1', onHand: '100', reserved: '0', sourceTime: new Date() },
    });
    const linked = await setCrmStockLink(manager, fixture.connectionId, { productId: fixture.product, externalItemId: 'ITEM-1', expectedLinkId: null, commandId: `link-${randomUUID()}` });
    expect(linked.outcome).toBe('LINKED');

    const seller = await ctxOf(T1, user.seller);
    const account = await createCrmAccount(seller, { name: 'Пример Трейд ООД' });
    fixture.dealId = (await createCrmDeal(seller, { accountId: account.id, title: 'Fit-out', amount: '4800' })).deal.id;
    // Made private only once its order is confirmed: an order is never opened on a private account.
    const laterPrivate = await createCrmAccount(seller, { name: 'Частен Клиент ЕООД' });
    fixture.privateAccountId = laterPrivate.id;
    fixture.privateDealId = (await createCrmDeal(seller, { accountId: laterPrivate.id, title: 'Private fit-out', amount: '100' })).deal.id;

    const foreign = await ctxOf(T3, user.owner3);
    fixture.foreignTemplateId = (await createCrmDeliveryNoteTemplate(foreign, { templateLabel: 'Theirs', definition: DEFINITION })).template.id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmDeliveryNote.deleteMany(inTenants);
    await prisma.crmDeliveryNoteTemplateVersion.deleteMany(inTenants);
    await prisma.crmDeliveryNoteTemplate.deleteMany(inTenants);
    await prisma.crmSalesOrderEvent.deleteMany(inTenants);
    await prisma.crmStockMovementLine.deleteMany(inTenants);
    await prisma.crmStockMovement.deleteMany(inTenants);
    await prisma.crmStockItemLink.deleteMany(inTenants);
    await prisma.crmStockFixtureMovement.deleteMany(inTenants);
    await prisma.crmStockFixtureBalance.deleteMany(inTenants);
    await prisma.crmStockConnection.deleteMany(inTenants);
    await prisma.crmSalesOrderLine.deleteMany(inTenants);
    await prisma.crmSalesOrder.deleteMany(inTenants);
    await prisma.crmOrderSettings.deleteMany(inTenants);
    await prisma.fileRecord.deleteMany(inTenants);
    await prisma.crmQuoteDecision.deleteMany(inTenants);
    await prisma.crmQuoteLine.deleteMany(inTenants);
    await prisma.crmQuoteRevision.deleteMany(inTenants);
    await prisma.crmQuote.deleteMany(inTenants);
    await prisma.crmProduct.deleteMany(inTenants);
    await prisma.crmQuoteSettings.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenantCustomRole.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(user) } } });
});

describe('delivery-note templates', () => {
    it('are kept by a sales manager as frozen versions, previewed as drafts and retired for good', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await createCrmDeliveryNoteTemplate(manager, { templateLabel: 'Standard', definition: { ...DEFINITION, fields: [DEFINITION.fields[0]] } });
        fixture.templateId = created.template.id;
        expect(created).toMatchObject({ template: { templateLabel: 'Standard', latestVersion: 1, version: 1, retiredAt: null, noteCount: 0 }, can: { change: true } });
        expect(created.versions.map((v) => [v.versionNumber, v.fieldCount])).toEqual([[1, 1]]);

        await expect(createCrmDeliveryNoteTemplate(manager, { templateLabel: '  STANDARD ', definition: DEFINITION }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DELIVERY_TEMPLATE_LABEL_TAKEN' } });
        await expect(createCrmDeliveryNoteTemplate(manager, { templateLabel: 'Broken', definition: { ...DEFINITION, fields: [{ ...DEFINITION.fields[0], kind: 'SIGNATURE' }] } }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_DELIVERY_TEMPLATE_FIELD_KIND', field: 'definition.fields.0.kind' } });

        const v2 = await addCrmDeliveryNoteTemplateVersion(manager, fixture.templateId, { expectedVersion: 1, definition: DEFINITION });
        expect(v2.template).toMatchObject({ latestVersion: 2, version: 2 });
        expect(v2.versions.map((v) => [v.versionNumber, v.fieldCount])).toEqual([[2, 2], [1, 1]]);
        await expect(addCrmDeliveryNoteTemplateVersion(manager, fixture.templateId, { expectedVersion: 1, definition: DEFINITION }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        await expect(addCrmDeliveryNoteTemplateVersion(manager, fixture.templateId, { expectedVersion: 2, definition: DEFINITION }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DELIVERY_TEMPLATE_UNCHANGED' } });

        const preview = await previewCrmDeliveryNoteTemplate(manager, fixture.templateId, 'bg', 1);
        expect(preview.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
        expect(preview.draft).toBe(true);
        expect(preview.fileName).toBe('delivery-note-template-v1-bg-draft.pdf');
        expect(await prisma.fileRecord.count({ where: { tenantId: T1 } })).toBe(0);

        const retired = await createCrmDeliveryNoteTemplate(manager, { templateLabel: 'Old', definition: DEFINITION });
        fixture.retiredTemplateId = retired.template.id;
        const gone = await updateCrmDeliveryNoteTemplate(manager, fixture.retiredTemplateId, { expectedVersion: 1, retired: true });
        expect(gone.template).toMatchObject({ version: 2, retiredByUserId: user.manager, latestVersion: 1 });
        expect(gone.template.retiredAt).not.toBeNull();
        await expect(updateCrmDeliveryNoteTemplate(manager, fixture.retiredTemplateId, { expectedVersion: 2, templateLabel: 'Older' }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DELIVERY_TEMPLATE_RETIRED' } });
        await expect(updateCrmDeliveryNoteTemplate(manager, fixture.retiredTemplateId, { expectedVersion: 2, retired: false }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_DELIVERY_TEMPLATE_RETIRED' } });
        // A retired template still previews, for whoever reads an old note beside it.
        expect((await previewCrmDeliveryNoteTemplate(manager, fixture.retiredTemplateId, 'en')).draft).toBe(true);

        // Offered first, then retired.
        expect((await listCrmDeliveryNoteTemplates(manager)).templates.map((t) => t.templateLabel)).toEqual(['Standard', 'Old']);
        const warehouse = await ctxOf(T1, user.warehouse);
        expect((await listCrmDeliveryNoteTemplateChoices(warehouse)).templates.map((t) => [t.templateLabel, t.latestVersion])).toEqual([['Standard', 2]]);
    });

    it('are a sales manager’s, a person’s, and the workspace’s own', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        await expect(listCrmDeliveryNoteTemplates(seller)).rejects.toMatchObject({ status: 403 });
        await expect(createCrmDeliveryNoteTemplate(seller, { templateLabel: 'Mine', definition: DEFINITION })).rejects.toMatchObject({ status: 403 });
        await expect(listCrmDeliveryNoteTemplates({ ...manager, apiKeyId: 'key-1' })).rejects.toMatchObject({ status: 403 });
        await expect(listCrmDeliveryNoteTemplateChoices(seller)).rejects.toMatchObject({ status: 403, details: { reason: 'CRM_FULFILMENT_REQUIRED' } });
        await expect(getCrmDeliveryNoteTemplate(manager, fixture.foreignTemplateId)).rejects.toMatchObject({ status: 404 });
        const off = await ctxOf(T2, user.owner2);
        await expect(listCrmDeliveryNoteTemplates(off)).rejects.toMatchObject({ status: 404 });
    });
});

describe('fulfilment and its delivery notes', () => {
    it('lets a warehouse role read confirmed orders without a price and issue one note per delivery', async () => {
        const seller = await ctxOf(T1, user.seller);
        const warehouse = await ctxOf(T1, user.warehouse);
        expect(warehouse.appPermissions.crm).toMatchObject({ view: false, fulfilment: true });

        const order = await confirmedOrder(seller, fixture.dealId, '10');
        const list = await listCrmFulfilmentOrders(warehouse);
        expect(list.items.map((o) => o.id)).toContain(order.order.id);
        const read = await getCrmFulfilmentOrder(warehouse, order.order.id);
        expect(read).toMatchObject({
            order: { orderNumber: order.order.orderNumber, buyerName: 'Пример Трейд ООД', status: 'CONFIRMED' },
            defaultDeliverToAddress: 'ул. Витоша 1, София',
            lines: [{ position: 1, lineLabel: 'Стол', unitLabel: 'бр.', quantity: '10' }],
            deliveryNotes: [],
            issuableMovementIds: [],
        });
        const said = JSON.stringify(read);
        for (const priceWord of ['Minor', 'unitPrice', 'discount', 'contentHash"', 'dealId', 'quoteId']) expect(said).not.toContain(priceWord);
        // The seller's order read stays the seller's: fulfilment holds no crm.view.
        await expect(getCrmSalesOrder(warehouse, order.order.id)).rejects.toMatchObject({ status: 403 });

        const first = await delivered(order.order.id, order.order.orderNumber, '4');
        const second = await delivered(order.order.id, order.order.orderNumber, '6');
        const returned = await delivered(order.order.id, order.order.orderNumber, '1', 'RETURN');
        expect((await getCrmFulfilmentOrder(warehouse, order.order.id)).issuableMovementIds.sort()).toEqual([first, second].sort());

        const draft = await previewCrmDeliveryNote(warehouse, first, issueInput());
        expect(draft.draft).toBe(true);
        expect(await prisma.crmDeliveryNote.count({ where: { tenantId: T1 } })).toBe(0);

        const input = issueInput();
        const issued = await issueCrmDeliveryNote(warehouse, first, input);
        expect(issued).toMatchObject({
            replayed: false,
            note: { noteNumber: 1, noteReference: 'DN-0001', orderId: order.order.id, movementId: first, templateVersionNumber: 2, locale: 'en', deliveredAt: OCCURRED },
        });
        expect(await issueCrmDeliveryNote(warehouse, first, input)).toEqual({ ...issued, replayed: true });
        await expect(issueCrmDeliveryNote(warehouse, second, input))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DELIVERY_NOTE_COMMAND_REUSED' } });
        await expect(issueCrmDeliveryNote(warehouse, first, issueInput()))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DELIVERY_NOTE_EXISTS' } });
        await expect(issueCrmDeliveryNote(warehouse, returned, issueInput()))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DELIVERY_NOTE_NOT_A_DELIVERY' } });
        await expect(issueCrmDeliveryNote(warehouse, second, issueInput({ templateVersion: 1 })))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DELIVERY_TEMPLATE_CHANGED', latestVersion: 2 } });
        await expect(issueCrmDeliveryNote(warehouse, second, issueInput({ templateId: fixture.retiredTemplateId, templateVersion: 1 })))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DELIVERY_TEMPLATE_RETIRED' } });
        await expect(issueCrmDeliveryNote(warehouse, second, issueInput({ fieldValues: { condition: 'intact' } })))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_DELIVERY_FIELD_REQUIRED', field: 'fieldValues.carrier' } });
        await expect(issueCrmDeliveryNote(warehouse, second, issueInput({ fieldValues: { carrier: 'Speedy', driver: 'Ivan' } })))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_DELIVERY_FIELD_UNKNOWN' } });
        await expect(issueCrmDeliveryNote(warehouse, second, issueInput({ templateId: fixture.foreignTemplateId })))
            .rejects.toMatchObject({ status: 404, details: { reason: 'CRM_DELIVERY_TEMPLATE_NOT_FOUND' } });
        await expect(issueCrmDeliveryNote(seller, second, issueInput())).rejects.toMatchObject({ status: 403, details: { reason: 'CRM_FULFILMENT_REQUIRED' } });
        const manager = await ctxOf(T1, user.manager);
        await expect(issueCrmDeliveryNote({ ...manager, apiKeyId: 'key-1' }, second, issueInput()))
            .rejects.toMatchObject({ status: 403, details: { reason: 'CRM_FULFILMENT_NEEDS_A_PERSON' } });

        const bg = await issueCrmDeliveryNote(warehouse, second, issueInput({
            locale: 'bg',
            deliverToAddress: '<i>Склад Север</i>, гр. Русе',
            fieldValues: { carrier: '<b>Спиди</b>', condition: 'intact' },
        }));
        expect(bg.note).toMatchObject({ noteNumber: 2, locale: 'bg' });
        // What a person typed is printed as plain text, never as markup.
        const bgText = (await readPdf((await getCrmDeliveryNoteDocument(warehouse, bg.note.id)).bytes, { max: 10 })).text;
        expect(bgText).toContain('Спиди');
        expect(bgText).toContain('Склад Север');
        expect(bgText).not.toMatch(/<\/?[bi]>/);

        // Stored once, with its SHA-256 on the note, its file record and the account's timeline.
        const stored = await prisma.crmDeliveryNote.findUniqueOrThrow({
            where: { id: issued.note.id },
            select: { sha256: true, sizeBytes: true, deliverToAddress: true, fileRecord: { select: { sha256: true, sizeBytes: true } } },
        });
        expect(stored.fileRecord).toEqual({ sha256: stored.sha256, sizeBytes: stored.sizeBytes });
        expect(stored.deliverToAddress).not.toContain('Витоша');
        const fact = await prisma.crmTimelineEvent.findFirstOrThrow({ where: { tenantId: T1, kind: 'ORDER_DELIVERY_NOTE_ISSUED', dataJson: { path: ['noteId'], equals: issued.note.id } } });
        expect(fact.dataJson).toMatchObject({ orderId: order.order.id, noteReference: 'DN-0001', sha256: stored.sha256, contentHash: issued.note.contentHash });

        const doc = await getCrmDeliveryNoteDocument(warehouse, issued.note.id);
        expect(doc.fileName).toBe('DN-0001-en.pdf');
        expect(doc.bytes.length).toBe(stored.sizeBytes);
        // The seller who sees the order reads it under crm.view; its notes are on the order.
        expect((await getCrmDeliveryNoteDocument(seller, issued.note.id)).note.id).toBe(issued.note.id);
        const sellerView = await getCrmSalesOrder(seller, order.order.id);
        expect(sellerView.deliveryNotes.map((n) => [n.noteReference, n.sha256])).toEqual([['DN-0001', stored.sha256], ['DN-0002', bg.note.sha256]]);
        const reader = await ctxOf(T1, user.reader);
        expect((await getCrmDeliveryNoteDocument(reader, issued.note.id)).note.id).toBe(issued.note.id);
    });

    it('hides a note on a private order from everybody but its owner and fulfilment', async () => {
        const seller = await ctxOf(T1, user.seller);
        const warehouse = await ctxOf(T1, user.warehouse);
        const order = await confirmedOrder(seller, fixture.privateDealId, '1');
        const account = await prisma.crmAccount.findUniqueOrThrow({ where: { id: fixture.privateAccountId }, select: { version: true } });
        await updateCrmAccount(seller, fixture.privateAccountId, { version: account.version, visibility: 'PRIVATE' });
        // Fulfilment still reads it: the goods are owed either way.
        expect((await getCrmFulfilmentOrder(warehouse, order.order.id)).order.id).toBe(order.order.id);
        const movement = await delivered(order.order.id, order.order.orderNumber, '1');
        const note = (await issueCrmDeliveryNote(warehouse, movement, issueInput())).note;
        expect((await getCrmDeliveryNoteDocument(seller, note.id)).note.id).toBe(note.id);
        const seller2 = await ctxOf(T1, user.seller2);
        await expect(getCrmDeliveryNoteDocument(seller2, note.id)).rejects.toMatchObject({ status: 404, details: { reason: 'CRM_DELIVERY_NOTE_NOT_FOUND' } });
        const foreign = await ctxOf(T3, user.owner3);
        await expect(getCrmDeliveryNoteDocument(foreign, note.id)).rejects.toMatchObject({ status: 404 });
        await expect(getCrmFulfilmentOrder(foreign, order.order.id)).rejects.toMatchObject({ status: 404 });
        const off = await ctxOf(T2, user.owner2);
        await expect(getCrmDeliveryNoteDocument(off, note.id)).rejects.toMatchObject({ status: 404 });
    });

    it('refuses to serve stored bytes that no longer match their hash', async () => {
        const seller = await ctxOf(T1, user.seller);
        const warehouse = await ctxOf(T1, user.warehouse);
        const order = await confirmedOrder(seller, fixture.dealId, '2');
        const movement = await delivered(order.order.id, order.order.orderNumber, '2');
        const note = (await issueCrmDeliveryNote(warehouse, movement, issueInput())).note;
        const row = await prisma.crmDeliveryNote.findUniqueOrThrow({ where: { id: note.id }, select: { fileRecord: { select: { pathKey: true } } } });
        const { getStorageProvider } = await import('@/lib/storage');
        const { Readable } = await import('node:stream');
        // Read from the store its record names, also once another one is configured.
        await expect(afterTheStoreChanged(() => getCrmDeliveryNoteDocument(warehouse, note.id))).resolves.toMatchObject({ note: { id: note.id } });
        await getStorageProvider().write(row.fileRecord.pathKey, Readable.from(Buffer.from('%PDF-1.3 tampered')), { mimeType: 'application/pdf' });
        await expect(getCrmDeliveryNoteDocument(warehouse, note.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DELIVERY_NOTE_ALTERED' } });
    });
});

describe('the database', () => {
    it('keeps every template version and note as written, and a note only for a delivery', async () => {
        const note = await prisma.crmDeliveryNote.findFirstOrThrow({ where: { tenantId: T1, noteNumber: 1 }, select: { id: true, templateVersionId: true, orderId: true } });
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmDeliveryNote" SET "contentHash" = $2 WHERE "id" = $1`, note.id, 'f'.repeat(64))))
            .rejects.toThrow();
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmDeliveryNote" WHERE "id" = $1`, note.id)))
            .rejects.toThrow();
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmDeliveryNoteTemplateVersion" SET "showLot" = true WHERE "id" = $1`, note.templateVersionId)))
            .rejects.toThrow();
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmDeliveryNoteTemplateVersion" WHERE "id" = $1`, note.templateVersionId)))
            .rejects.toThrow();
        // A retired template stays retired.
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmDeliveryNoteTemplate" SET "retiredAt" = NULL, "version" = "version" + 1 WHERE "id" = $1`, fixture.retiredTemplateId)))
            .rejects.toThrow();
        // A note for a return is refused, whoever writes it.
        const ret = await prisma.crmStockMovement.findFirstOrThrow({ where: { tenantId: T1, kind: 'RETURN', state: 'APPLIED' }, select: { id: true, orderId: true, occurredAt: true } });
        const any = await prisma.crmDeliveryNote.findFirstOrThrow({ where: { id: note.id } });
        await expect(prisma.crmDeliveryNote.create({
            data: { ...any, id: randomUUID(), noteNumber: 999, movementId: ret.id, orderId: ret.orderId!, deliveredAt: ret.occurredAt, commandId: `raw-${randomUUID()}` },
        })).rejects.toThrow();
        // Another workspace sees none of them.
        const seen = await asAppUser(T3, (tx) => tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM "CrmDeliveryNote" WHERE "id" = $1`, note.id));
        expect(Number(seen[0].n)).toBe(0);
    });
});
