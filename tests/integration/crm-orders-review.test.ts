/**
 * P10.H — CRM: THE ORDERS AND DELIVERIES REVIEW (Inflect Business), against
 * the real database with row-level security live, to the synthetic stock
 * provider.
 *
 * The review's exercise, end to end: ten ordered; four delivered, then six,
 * the six read by two refreshes at once and again afterwards, and one
 * returned; an over-delivery and another unit refused. The gate: ten
 * delivered, one returned and nine net, both finance paths on one revision
 * resolve to one invoice instruction, and nothing reaches the stock system.
 *
 * Around it, attempts to disprove the gate: one unit shown to two sellers and
 * reserved by the stock system before either confirms; a stale figure; the
 * read adapter switched to another connection while delivery events are still
 * pending on the old one (and back); both finance paths and a cancellation at
 * the same moment; two cancellations, and a cancellation racing a
 * confirmation and a delivery; a template retired while a note is issued;
 * the recovery (order creation and stock reading stopped, confirmations and
 * documents kept, a required confirmation never bypassed); a warehouse role
 * that reads no price; a role and a workspace that lose access between two
 * requests; a workspace holding CRM alone (GRC, Audit and ERP off) walked
 * route by route with a key; a workspace without CRM refusing every P10
 * route, usecase, search, export and job, a forged context included; and the
 * НАП check: the delivery day and the shop reference kept apart from the
 * order's own dates and references.
 *
 * The two defects this review found. First, a movement read again through ANOTHER stock
 * connection (an adapter switch, the source id kept) was recognised only by
 * its delivery reference, so one without a reference, or with one the new
 * reader spelled differently, was counted twice, up to the ordered quantity,
 * and could carry a second delivery note. A movement whose kind and source id
 * an applied movement of the same order already holds is now refused
 * `DUPLICATE_SOURCE_ID`. Second, a delivery note printed its delivery's UTC
 * day, so goods that left at 01:30 in Sofia were dated the day before; it now
 * prints the day in Bulgaria (`deliveryDayOf`).
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { Prisma, PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { readPdf } from '../helpers/read-pdf';
import { repoRelativeFiles, REPO_ROOT } from '../helpers/repo-files';
import { parseSchemaModels } from '../helpers/prisma-schema-models';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { hashForLookup } from '@/lib/security/encryption';
import { getPermissionsForRole } from '@/lib/permissions';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { MODULE_NOT_GRANTED, MODULE_POLICY_REVISION } from '@/lib/modules/gate';
import { CRM_MANIFEST } from '@/lib/modules/crm/manifest';
import { CRM_STOCK_PROVIDERS } from '@/lib/crm/stock/contract';
import { formatDay } from '@/lib/crm/quote-document/format';
import type { RequestContext } from '@/app-layer/types';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { readCrmOrder } from '@/app-layer/usecases/crm/assistant-reads';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings, updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { createCrmQuote, getCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { salesOrderReference } from '@/app-layer/usecases/crm/order-policy';
import {
    cancelCrmSalesOrder,
    confirmCrmSalesOrder,
    createCrmSalesOrder,
    getCrmOrderSettings,
    getCrmSalesOrder,
    listCrmSalesOrders,
    updateCrmOrderSettings,
    type CrmSalesOrderDetail,
} from '@/app-layer/usecases/crm/orders';
import {
    createCrmStockConnection,
    getCrmStockConnection,
    listCrmStockConnections,
    updateCrmStockConnection,
} from '@/app-layer/usecases/crm/stock-connections';
import { listCrmStockLinks, listCrmStockProviderItems, setCrmStockLink } from '@/app-layer/usecases/crm/stock-links';
import { getCrmOrderAvailability } from '@/app-layer/usecases/crm/stock-availability';
import { refreshCrmStockMovements, type CrmStockRefreshResult } from '@/app-layer/usecases/crm/stock-mirror';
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
import { listCrmInvoiceIntents, offerCrmInvoiceIntents } from '@/app-layer/usecases/crm/invoice-intents';
import { listCrmPrivateNotes } from '@/app-layer/usecases/crm/private-notes';
import { listCrmCampaigns } from '@/app-layer/usecases/crm/marketing-campaigns';
import { listCrmMarketingLists } from '@/app-layer/usecases/crm/marketing-lists';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import { exportCrmImportRejects } from '@/app-layer/usecases/crm/imports';
import { downloadCrmInvoiceHandoff } from '@/app-layer/usecases/crm/invoice-handoffs';
import * as ordersRoute from '@/app/api/t/[tenantSlug]/crm/orders/route';
import * as orderRoute from '@/app/api/t/[tenantSlug]/crm/orders/[orderId]/route';
import * as availabilityRoute from '@/app/api/t/[tenantSlug]/crm/orders/[orderId]/availability/route';
import * as cancelRoute from '@/app/api/t/[tenantSlug]/crm/orders/[orderId]/cancel/route';
import * as confirmRoute from '@/app/api/t/[tenantSlug]/crm/orders/[orderId]/confirm/route';
import * as stockRefreshRoute from '@/app/api/t/[tenantSlug]/crm/stock-refresh/route';
import * as templateChoicesRoute from '@/app/api/t/[tenantSlug]/crm/delivery-note-templates/route';
import * as noteDocumentRoute from '@/app/api/t/[tenantSlug]/crm/delivery-notes/[noteId]/document/route';
import * as notePreviewRoute from '@/app/api/t/[tenantSlug]/crm/fulfilment/movements/[movementId]/delivery-note-preview/route';
import * as noteIssueRoute from '@/app/api/t/[tenantSlug]/crm/fulfilment/movements/[movementId]/delivery-notes/route';
import * as fulfilmentOrdersRoute from '@/app/api/t/[tenantSlug]/crm/fulfilment/orders/route';
import * as fulfilmentOrderRoute from '@/app/api/t/[tenantSlug]/crm/fulfilment/orders/[orderId]/route';
import * as orderSettingsRoute from '@/app/api/t/[tenantSlug]/admin/crm/order-settings/route';
import * as connectionsRoute from '@/app/api/t/[tenantSlug]/admin/crm/stock-connections/route';
import * as connectionRoute from '@/app/api/t/[tenantSlug]/admin/crm/stock-connections/[connectionId]/route';
import * as connectionItemsRoute from '@/app/api/t/[tenantSlug]/admin/crm/stock-connections/[connectionId]/items/route';
import * as connectionLinksRoute from '@/app/api/t/[tenantSlug]/admin/crm/stock-connections/[connectionId]/links/route';
import * as templatesRoute from '@/app/api/t/[tenantSlug]/admin/crm/delivery-note-templates/route';
import * as templateRoute from '@/app/api/t/[tenantSlug]/admin/crm/delivery-note-templates/[templateId]/route';
import * as templatePreviewRoute from '@/app/api/t/[tenantSlug]/admin/crm/delivery-note-templates/[templateId]/preview/route';
import * as templateVersionsRoute from '@/app/api/t/[tenantSlug]/admin/crm/delivery-note-templates/[templateId]/versions/route';
import * as searchRoute from '@/app/api/t/[tenantSlug]/crm/search/route';
import * as rejectsRoute from '@/app/api/t/[tenantSlug]/crm/imports/[importId]/rejects/route';
import * as handoffDownloadRoute from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/[batchId]/download/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as auditsRoute from '@/app/api/t/[tenantSlug]/audits/route';

// Both brakes are source constants; getters let the recovery rehearsal hold them.
const mockBrakes = { orders: true, stock: true };
jest.mock('@/lib/crm/order-brake', () => ({
    get CRM_ORDER_CREATION_ACTIVE() {
        return mockBrakes.orders;
    },
    get CRM_STOCK_REFRESH_ACTIVE() {
        return mockBrakes.stock;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
/** EXPLICIT mode, CRM granted, nothing else. */
const ORG_X = `cqor-x-${SUITE}`;
/** Legacy mode, nothing granted. */
const ORG_L = `cqor-l-${SUITE}`;
/** CRM and the Platform; GRC, Audit and ERP off (flagged for ERP too, so the refusal is the grant's). */
const ALONE = `cqor-1-${SUITE}`;
/** A second workspace of that organization, which switches CRM off between two requests. */
const SWITCHED = `cqor-2-${SUITE}`;
/** A legacy workspace flagged for CRM whose organization holds no grant. */
const LEGACY = `cqor-3-${SUITE}`;
const TENANTS = [ALONE, SWITCHED, LEGACY];

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
type Who = 'owner' | 'manager' | 'seller' | 'seller2' | 'reader' | 'warehouse';
/** ALONE's people; the other workspaces hold an owner only. */
const staff = {} as Record<Who, string>;
const ownerOf: Record<string, string> = {};
/** Each workspace's API key, holding every scope (`*`). */
const key: Record<string, string> = {};
let warehouseRoleId = '';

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
const as = (who: Who) => ctxOf(ALONE, staff[who]);

async function reasonOf(p: Promise<unknown>): Promise<{ status: number; reason: string | undefined }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return { status: e.status ?? 0, reason: e.details?.reason };
    }
    throw new Error('expected a refusal');
}

/** Two movements happened on these days, before the order was confirmed today. */
const DAY1 = new Date('2026-11-03T10:00:00.000Z');
const DAY2 = new Date('2026-11-04T15:30:00.000Z');
const DAY3 = new Date('2026-11-05T08:00:00.000Z');

const fixture = {
    connA: '',
    chair: '',
    lamp: '',
    dealA: '',
    dealB: '',
    templateId: '',
};

const DEFINITION = {
    fields: [{ key: 'carrier', kind: 'TEXT', required: true, labelEn: 'Carrier', labelBg: 'Превозвач', maxLength: 40 }],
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

/** An accepted revision on this deal with these lines. */
async function acceptedRevision(ctx: RequestContext, dealId: string, lines: { productId: string; quantity: string }[]): Promise<string> {
    const { detail } = await createCrmQuote(ctx, { dealId, lines, billingAddress: 'ул. Витоша 1, София' });
    for (const action of ['SUBMIT', 'PRESENT', 'ACCEPT'] as const) await decide(ctx, detail.current.id, action, detail.current.contentHash);
    return detail.current.id;
}

async function draftOrder(
    ctx: RequestContext,
    dealId: string,
    lines: { productId: string; quantity: string }[],
    refs: { customerReference?: string; shopReference?: string } = {},
): Promise<CrmSalesOrderDetail> {
    const opened = await createCrmSalesOrder(ctx, { revisionId: await acceptedRevision(ctx, dealId, lines), ...refs });
    expect(opened.outcome).toBe('CREATED');
    return opened.order!;
}

async function confirm(ctx: RequestContext, draft: CrmSalesOrderDetail, confirmedAt = new Date()): Promise<CrmSalesOrderDetail> {
    const done = await confirmCrmSalesOrder(ctx, draft.order.id, {
        channel: 'EMAIL',
        confirmedAt: confirmedAt.toISOString(),
        expectedVersion: draft.order.version,
        commandId: randomUUID(),
    });
    expect(done.order.order.status).toBe('CONFIRMED');
    return done.order;
}

async function confirmedOrder(ctx: RequestContext, dealId: string, productId: string, quantity: string): Promise<CrmSalesOrderDetail> {
    return confirm(ctx, await draftOrder(ctx, dealId, [{ productId, quantity }]));
}

function chair(quantity: string, unitCode = 'pcs', externalItemId = 'ITEM-CHAIR') {
    return { externalItemId, unitCode, quantity, warehouseCode: 'WH1' };
}

const lastSeq: Record<string, number> = {};

/** Put a movement in the synthetic provider's feed for one connection, after its last one. */
async function feed(
    connectionId: string,
    m: { sourceId: string; kind?: 'DELIVERY' | 'RETURN'; orderNumber: number; deliveryReference: string | null; occurredAt?: Date; lines: unknown },
): Promise<void> {
    const seq = (lastSeq[connectionId] ?? 0) + 1;
    lastSeq[connectionId] = seq;
    await prisma.crmStockFixtureMovement.create({
        data: {
            tenantId: ALONE,
            connectionId,
            seq,
            sourceId: m.sourceId,
            movementKind: m.kind ?? 'DELIVERY',
            orderReference: salesOrderReference(m.orderNumber),
            deliveryReference: m.deliveryReference,
            occurredAt: m.occurredAt ?? DAY1,
            linesJson: m.lines as Prisma.InputJsonValue,
        },
    });
}

/** One delivery of the chair read onto an order; answers the movement's id. */
async function delivered(order: CrmSalesOrderDetail, quantity: string): Promise<string> {
    const sourceId = `DLV-${randomUUID().slice(0, 8)}`;
    await feed(fixture.connA, { sourceId, orderNumber: order.order.orderNumber, deliveryReference: sourceId, lines: [chair(quantity)] });
    expect(await refreshCrmStockMovements(await as('seller'))).toMatchObject({ applied: 1 });
    return (await prisma.crmStockMovement.findFirstOrThrow({ where: { tenantId: ALONE, orderId: order.order.id, sourceId }, select: { id: true } })).id;
}

function issueInput(over: Record<string, unknown> = {}) {
    return {
        templateId: fixture.templateId,
        templateVersion: 1,
        locale: 'en',
        fieldValues: { carrier: 'Speedy' },
        commandId: `issue-${randomUUID()}`,
        ...over,
    } as Parameters<typeof issueCrmDeliveryNote>[2];
}

/** The order's movements as kept: source id, connection, state and refusal. */
async function movementsOf(orderId: string) {
    const rows = await prisma.crmStockMovement.findMany({
        where: { tenantId: ALONE, orderId },
        orderBy: [{ readAt: 'asc' }, { id: 'asc' }],
        select: { sourceId: true, connectionId: true, state: true, reasonCode: true, kind: true, occurredAt: true },
    });
    return rows;
}

const sum = (rs: CrmStockRefreshResult[], k: 'applied' | 'rejected' | 'replayed') => rs.reduce((n, r) => n + r[k], 0);

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** One request to a real route handler, as an API client sends it. */
async function call(
    handler: unknown,
    method: string,
    pathname: string,
    params: Record<string, string>,
    opts: { key?: string; body?: unknown } = {},
): Promise<Response> {
    const headers = new Headers();
    if (opts.key) headers.set('authorization', `Bearer ${opts.key}`);
    let body: BodyInit | undefined;
    if (opts.body !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(opts.body);
    }
    const req = new NextRequest(`http://localhost${pathname}`, { method, headers, body });
    return (handler as Handler)(req, { params: Promise.resolve(params) });
}

/** A refusal's reason, wherever the error envelope puts it. */
async function reasonFrom(res: Response): Promise<string | undefined> {
    const text = await res.text();
    if (!text) return undefined;
    try {
        const json = JSON.parse(text) as { reason?: string; details?: { reason?: string }; error?: { details?: { reason?: string } } };
        return json.details?.reason ?? json.error?.details?.reason ?? json.reason;
    } catch {
        return undefined;
    }
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    orgId[ORG_X] = (await prisma.organization.create({ data: { name: ORG_X, slug: ORG_X, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_L] = (await prisma.organization.create({ data: { name: ORG_L, slug: ORG_L } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_X], module: 'CRM' } });
    const orgOf: Record<string, string> = { [ALONE]: ORG_X, [SWITCHED]: ORG_X, [LEGACY]: ORG_L };
    for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });

    for (const k of ['owner', 'manager', 'seller', 'seller2', 'reader', 'warehouse'] as const) {
        const email = `${ALONE}-${k}@example.test`;
        staff[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQOR ${k}` } })).id;
    }
    ownerOf[ALONE] = staff.owner;
    for (const t of [SWITCHED, LEGACY]) {
        const email = `${t}-owner@example.test`;
        ownerOf[t] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'CQOR owner' } })).id;
    }
    // The warehouse role: fulfilment, and nothing else of CRM.
    const reader = getPermissionsForRole('READER');
    warehouseRoleId = (await prisma.tenantCustomRole.create({
        data: {
            tenantId: ALONE,
            name: `Warehouse ${SUITE}`,
            baseRole: Role.READER,
            permissionsJson: { ...reader, crm: Object.fromEntries(Object.keys(reader.crm).map((k) => [k, k === 'fulfilment'])) } as unknown as Prisma.InputJsonValue,
        },
    })).id;
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: ALONE, userId: staff.owner, role: Role.OWNER },
            { tenantId: ALONE, userId: staff.manager, role: Role.ADMIN },
            { tenantId: ALONE, userId: staff.seller, role: Role.EDITOR },
            { tenantId: ALONE, userId: staff.seller2, role: Role.EDITOR },
            { tenantId: ALONE, userId: staff.reader, role: Role.READER },
            { tenantId: ALONE, userId: staff.warehouse, role: Role.READER, customRoleId: warehouseRoleId },
            { tenantId: SWITCHED, userId: ownerOf[SWITCHED], role: Role.OWNER },
            { tenantId: LEGACY, userId: ownerOf[LEGACY], role: Role.OWNER },
        ],
    });
    for (const t of TENANTS) {
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: t, name: `cqor-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: ownerOf[t] } });
        key[t] = plaintext;
    }

    const manager = await as('manager');
    const settings = await getCrmQuoteSettings(manager);
    await updateCrmQuoteSettings(manager, {
        expectedVersion: settings.version,
        seller: { legalName: 'Синтетичен Продавач ЕООД', address: 'ул. Примерна 1, София', vatNumber: 'BG000000000' },
    });
    const product = async (productName: string) => (await createCrmProduct(manager, { productName, unitLabel: 'бр.', unitPrice: '100', taxRatePercent: '20' })).id;
    fixture.chair = await product('Стол');
    fixture.lamp = await product('Лампа');
    fixture.connA = (await createCrmStockConnection(manager, { provider: 'SYNTHETIC', connectionLabel: 'Main warehouse' })).id;
    await prisma.crmStockFixtureBalance.createMany({
        data: [
            { tenantId: ALONE, connectionId: fixture.connA, externalItemId: 'ITEM-CHAIR', itemLabel: 'Chair', unitCode: 'pcs', warehouseCode: 'WH1', onHand: '500', reserved: '0', sourceTime: new Date() },
            { tenantId: ALONE, connectionId: fixture.connA, externalItemId: 'ITEM-LAMP', itemLabel: 'Lamp', unitCode: 'pcs', warehouseCode: 'WH1', onHand: '1', reserved: '0', sourceTime: new Date() },
        ],
    });
    for (const [productId, externalItemId] of [[fixture.chair, 'ITEM-CHAIR'], [fixture.lamp, 'ITEM-LAMP']] as const) {
        const r = await setCrmStockLink(manager, fixture.connA, { productId, externalItemId, expectedLinkId: null, commandId: `link-${randomUUID()}` });
        expect(r.outcome).toBe('LINKED');
    }
    fixture.templateId = (await createCrmDeliveryNoteTemplate(manager, { templateLabel: 'Standard', definition: DEFINITION })).template.id;

    const seller = await as('seller');
    const accountA = await createCrmAccount(seller, { name: 'Пример Трейд ООД' });
    fixture.dealA = (await createCrmDeal(seller, { accountId: accountA.id, title: 'Fit-out', amount: '4800' })).deal.id;
    const seller2 = await as('seller2');
    const accountB = await createCrmAccount(seller2, { name: 'Друг Купувач ЕООД', visibility: 'TEAM' });
    fixture.dealB = (await createCrmDeal(seller2, { accountId: accountB.id, title: 'Lamp', amount: '100' })).deal.id;
});

afterEach(() => {
    mockBrakes.orders = true;
    mockBrakes.stock = true;
});

afterAll(async () => {
    for (const [name, value] of [
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
    ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmDeliveryNote.deleteMany(inTenants);
    await prisma.crmDeliveryNoteTemplateVersion.deleteMany(inTenants);
    await prisma.crmDeliveryNoteTemplate.deleteMany(inTenants);
    await prisma.crmInvoiceIntentEvent.deleteMany(inTenants);
    await prisma.crmInvoiceIntent.deleteMany(inTenants);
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
    await prisma.crmQuotePresentation.deleteMany(inTenants);
    await prisma.crmQuoteDocumentLink.deleteMany(inTenants);
    await prisma.crmQuoteDocument.deleteMany(inTenants);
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
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenantCustomRole.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = [...Object.values(staff), ownerOf[SWITCHED], ownerOf[LEGACY]];
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the review’s gate', () => {
    it('four then six, the six read twice at once and again, one returned: ten delivered, one returned, nine net; over-delivery and another unit refused', async () => {
        const seller = await as('seller');
        const warehouse = await as('warehouse');
        const draft = await draftOrder(seller, fixture.dealA, [{ productId: fixture.chair, quantity: '10' }], {
            customerReference: 'PO-REVIEW-7',
            shopReference: 'SHOP-ORDER-991',
        });
        const confirmedAt = new Date();
        const order = await confirm(seller, draft, confirmedAt);
        const n = order.order.orderNumber;
        const conn = fixture.connA;

        await feed(conn, { sourceId: 'GATE-1', orderNumber: n, deliveryReference: 'DN-G1', occurredAt: DAY1, lines: [chair('4')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1, rejected: 0 });
        // Seven more than the six left, and a line in kilograms.
        await feed(conn, { sourceId: 'GATE-OVER', orderNumber: n, deliveryReference: 'DN-GO', occurredAt: DAY2, lines: [chair('7')] });
        await feed(conn, { sourceId: 'GATE-KG', orderNumber: n, deliveryReference: 'DN-GK', occurredAt: DAY2, lines: [chair('1', 'kg')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 0, rejected: 2 });

        // The six, read by two refreshes at once: counted once.
        await feed(conn, { sourceId: 'GATE-2', orderNumber: n, deliveryReference: 'DN-G2', occurredAt: DAY2, lines: [chair('6')] });
        const both = await Promise.all([refreshCrmStockMovements(seller), refreshCrmStockMovements(seller)]);
        expect(sum(both, 'applied')).toBe(1);
        // The six again: the same movement re-sent, and the same delivery under a new source id.
        await feed(conn, { sourceId: 'GATE-2', orderNumber: n, deliveryReference: 'DN-G2', occurredAt: DAY2, lines: [chair('6')] });
        await feed(conn, { sourceId: 'GATE-2-RESENT', orderNumber: n, deliveryReference: '  dn-g2 ', occurredAt: DAY2, lines: [chair('6')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 0, replayed: 1, rejected: 1 });
        // One back.
        await feed(conn, { sourceId: 'GATE-R1', kind: 'RETURN', orderNumber: n, deliveryReference: 'RET-G1', occurredAt: DAY3, lines: [chair('1')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1 });

        const kept = await movementsOf(order.order.id);
        expect(kept.map((m) => [m.sourceId, m.state, m.reasonCode])).toEqual([
            ['GATE-1', 'APPLIED', null],
            ['GATE-OVER', 'REJECTED', 'OVER_DELIVERY'],
            ['GATE-KG', 'REJECTED', 'UNIT_MISMATCH'],
            ['GATE-2', 'APPLIED', null],
            ['GATE-2-RESENT', 'REJECTED', 'DUPLICATE_DELIVERY_REFERENCE'],
            ['GATE-R1', 'APPLIED', null],
        ]);

        const gate = { unitLabel: 'бр.', ordered: '10', delivered: '10', returned: '1', net: '9' };
        const sellerView = await getCrmSalesOrder(seller, order.order.id);
        expect(sellerView.fulfilment.totals).toEqual([gate]);
        expect(sellerView.order).toMatchObject({ status: 'PARTIALLY_FULFILLED', version: 5 });
        expect(sellerView.events.filter((e) => e.kind === 'FULFILMENT').map((e) => [e.fromStatus, e.toStatus])).toEqual([
            ['CONFIRMED', 'PARTIALLY_FULFILLED'],
            ['PARTIALLY_FULFILLED', 'FULFILLED'],
            ['FULFILLED', 'PARTIALLY_FULFILLED'],
        ]);
        const warehouseView = await getCrmFulfilmentOrder(warehouse, order.order.id);
        expect(warehouseView.fulfilment.totals).toEqual([gate]);
        const deliveries = kept.filter((m) => m.state === 'APPLIED' && m.kind === 'DELIVERY');
        const ids = await prisma.crmStockMovement.findMany({ where: { tenantId: ALONE, orderId: order.order.id, state: 'APPLIED', kind: 'DELIVERY' }, select: { id: true } });
        expect(warehouseView.issuableMovementIds.sort()).toEqual(ids.map((m) => m.id).sort());
        expect(deliveries).toHaveLength(2);

        // НАП: each movement keeps the day it happened, apart from the order's confirmation and references.
        expect(kept.filter((m) => m.state === 'APPLIED').map((m) => [m.sourceId, m.occurredAt.toISOString()])).toEqual([
            ['GATE-1', DAY1.toISOString()],
            ['GATE-2', DAY2.toISOString()],
            ['GATE-R1', DAY3.toISOString()],
        ]);
        expect(sellerView.order).toMatchObject({
            confirmedAt,
            customerReference: 'PO-REVIEW-7',
            shopReference: 'SHOP-ORDER-991',
            confirmationChannel: 'EMAIL',
        });
        // The order carries no payment detail at all.
        expect(Object.keys(sellerView.order).filter((k) => /pay|iban|card/i.test(k))).toEqual([]);

        const [first, second] = await Promise.all(['GATE-1', 'GATE-2'].map((sourceId) =>
            prisma.crmStockMovement.findFirstOrThrow({ where: { tenantId: ALONE, orderId: order.order.id, sourceId, state: 'APPLIED' }, select: { id: true } })));
        for (const [movementId, day] of [[first.id, DAY1], [second.id, DAY2]] as const) {
            const issued = await issueCrmDeliveryNote(warehouse, movementId, issueInput());
            expect(issued.note.deliveredAt).toEqual(day);
            const text = (await readPdf((await getCrmDeliveryNoteDocument(warehouse, issued.note.id)).bytes, { max: 10 })).text;
            const lines = text.split('\n').map((l) => l.trim());
            expect(lines).toEqual(expect.arrayContaining([
                `Delivery date: ${formatDay(day.toISOString().slice(0, 10), 'en')}`,
                `Order: ${order.order.orderReference}`,
                'Customer reference: PO-REVIEW-7',
                'Shop: SHOP-ORDER-991',
            ]));
            // The day the customer confirmed is not offered as the delivery day.
            expect(lines).not.toContain(`Delivery date: ${formatDay(confirmedAt.toISOString().slice(0, 10), 'en')}`);
        }
    });

    it('the assistant reads what was delivered of each line as the order’s page does', async () => {
        const seller = await as('seller');
        const order = await confirmedOrder(seller, fixture.dealA, fixture.chair, '5');
        await delivered(order, '3');
        const told = await readCrmOrder(seller, order.order.id);
        const { fulfilment } = await getCrmSalesOrder(seller, order.order.id);
        expect(told).toMatchObject({ status: 'PARTIALLY_FULFILLED', lines: [{ ordered: '5', delivered: '3', returned: '0' }] });
        expect(told.lines.map(({ ordered, delivered: got, returned }) => ({ ordered, delivered: got, returned }))).toEqual(fulfilment.lines.map(({ ordered, delivered: got, returned }) => ({ ordered, delivered: got, returned })));
    });

    it('a delivery an hour and a half after midnight in Sofia prints that day, not the day before in UTC (НАП)', async () => {
        const seller = await as('seller');
        const order = await confirmedOrder(seller, fixture.dealA, fixture.chair, '1');
        // 23:30 UTC on 4 November is 01:30 on 5 November in Sofia (EET, UTC+2).
        const lateNight = new Date('2026-11-04T23:30:00.000Z');
        await feed(fixture.connA, { sourceId: 'LATE-1', orderNumber: order.order.orderNumber, deliveryReference: 'DN-LATE-1', occurredAt: lateNight, lines: [chair('1')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1 });
        const movement = await prisma.crmStockMovement.findFirstOrThrow({ where: { tenantId: ALONE, orderId: order.order.id, sourceId: 'LATE-1' }, select: { id: true } });
        const warehouse = await as('warehouse');
        const issued = await issueCrmDeliveryNote(warehouse, movement.id, issueInput());
        // The instant is kept as the provider gave it; the printed day is Bulgaria's.
        expect(issued.note.deliveredAt).toEqual(lateNight);
        const text = (await readPdf((await getCrmDeliveryNoteDocument(warehouse, issued.note.id)).bytes, { max: 10 })).text;
        const lines = text.split('\n').map((l) => l.trim());
        expect(lines).toContain(`Delivery date: ${formatDay('2026-11-05', 'en')}`);
        expect(lines).not.toContain(`Delivery date: ${formatDay('2026-11-04', 'en')}`);
    });
});

describe('stock seen twice', () => {
    it('one unit shown to two sellers, then reserved by the stock system before either confirms: no figure promises it, CRM reserves nothing and writes nothing back', async () => {
        const seller = await as('seller');
        const seller2 = await as('seller2');
        const lampRow = { tenantId: ALONE, connectionId: fixture.connA, externalItemId: 'ITEM-LAMP' };
        const mine = await draftOrder(seller, fixture.dealA, [{ productId: fixture.lamp, quantity: '1' }]);
        const theirs = await draftOrder(seller2, fixture.dealB, [{ productId: fixture.lamp, quantity: '1' }]);
        // An order needs a team account, so the two sellers work apart but not
        // in secret: what matters is that each is shown the same one unit.

        // Both read the one unit as there, from the provider's own figure and time.
        for (const [ctx, o] of [[seller, mine], [seller2, theirs]] as const) {
            expect((await getCrmOrderAvailability(ctx, o.order.id)).lines).toMatchObject([{ state: 'FRESH', onHand: '1', reserved: '0', available: '1', sufficient: true }]);
        }

        // The stock system reserves it for somebody else before either confirms.
        await prisma.crmStockFixtureBalance.updateMany({ where: lampRow, data: { reserved: '1', sourceTime: new Date() } });
        for (const [ctx, o] of [[seller, mine], [seller2, theirs]] as const) {
            expect((await getCrmOrderAvailability(ctx, o.order.id)).lines).toMatchObject([{ state: 'FRESH', available: '0', sufficient: false }]);
        }
        // A figure older than the freshness window promises nothing, however much it shows.
        await prisma.crmStockFixtureBalance.updateMany({ where: lampRow, data: { reserved: '0', sourceTime: new Date(Date.now() - 20 * 60_000) } });
        for (const [ctx, o] of [[seller, mine], [seller2, theirs]] as const) {
            expect((await getCrmOrderAvailability(ctx, o.order.id)).lines).toMatchObject([{ state: 'STALE', available: '1', sufficient: null }]);
        }
        await prisma.crmStockFixtureBalance.updateMany({ where: lampRow, data: { reserved: '1', sourceTime: new Date() } });

        // Both confirm: a confirmation records the customer's word and reserves nothing.
        const before = await prisma.crmStockFixtureBalance.findMany({ where: { tenantId: ALONE }, orderBy: { id: 'asc' } });
        const a = await confirm(seller, mine);
        const b = await confirm(seller2, theirs);
        expect(a.can.checkStock && b.can.checkStock).toBe(true);
        expect(await prisma.crmStockFixtureBalance.findMany({ where: { tenantId: ALONE }, orderBy: { id: 'asc' } })).toEqual(before);

        // The provider ships its one unit to one order; the other waits, and says so.
        await feed(fixture.connA, { sourceId: 'LAMP-1', orderNumber: a.order.orderNumber, deliveryReference: 'DN-LAMP-1', lines: [chair('1', 'pcs', 'ITEM-LAMP')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1 });
        expect((await getCrmSalesOrder(seller, a.order.id)).order.status).toBe('FULFILLED');
        expect((await getCrmSalesOrder(seller2, b.order.id)).order.status).toBe('CONFIRMED');
        expect((await getCrmOrderAvailability(seller2, b.order.id)).lines).toMatchObject([{ sufficient: false }]);
        expect(await prisma.crmStockFixtureBalance.findMany({ where: { tenantId: ALONE }, orderBy: { id: 'asc' } })).toEqual(before);

        // CRM keeps no reservation of its own: no P10 model holds one.
        const p10Models = new Set(P10_TABLES);
        const reserving = parseSchemaModels()
            .filter((m) => p10Models.has(m.name))
            .flatMap((m) => m.fields.filter((f) => /reserv|allocat|hold/i.test(f.name)).map((f) => `${m.name}.${f.name}`));
        expect(reserving).toEqual(['CrmStockFixtureBalance.reserved']);
    });
});

describe('the read adapter switched with delivery events pending', () => {
    it('another connection reading the same movements under their source ids counts each once, and so does the old one read again', async () => {
        const seller = await as('seller');
        const manager = await as('manager');
        const warehouse = await as('warehouse');
        // ERP's own stock is a reader of its own (P25.3c, crm-erp-stock.test.ts), held back by its brake.
        expect(CRM_STOCK_PROVIDERS).toEqual(['SYNTHETIC', 'ERP_INVENTORY']);
        expect(await reasonOf(createCrmStockConnection(manager, { provider: 'ERP_INVENTORY', connectionLabel: 'ERP stock' })))
            .toEqual({ status: 409, reason: 'CRM_STOCK_PROVIDER_NOT_OFFERED' });
        expect(await reasonOf(createCrmStockConnection(manager, { provider: 'ERP', connectionLabel: 'ERP stock' } as never)))
            .toEqual({ status: 400, reason: 'CRM_STOCK_PROVIDER_INVALID' });

        const order = await confirmedOrder(seller, fixture.dealA, fixture.chair, '20');
        const n = order.order.orderNumber;
        const A = fixture.connA;
        await feed(A, { sourceId: 'SW-1', orderNumber: n, deliveryReference: 'DN-SW1', lines: [chair('4')] });
        await feed(A, { sourceId: 'SW-NR', orderNumber: n, deliveryReference: null, lines: [chair('2')] });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ connectionId: A, applied: 2 });
        // Two more happen on A, and are not read before the switch.
        await feed(A, { sourceId: 'SW-2', orderNumber: n, deliveryReference: 'DN-SW2', lines: [chair('3')] });
        await feed(A, { sourceId: 'SW-3', orderNumber: n, deliveryReference: null, lines: [chair('1')] });

        // Switch: A stopped, B in use, linked to the same products.
        const a = await getCrmStockConnection(manager, A);
        await updateCrmStockConnection(manager, A, { expectedVersion: a.version, disabled: true });
        const B = (await createCrmStockConnection(manager, { provider: 'SYNTHETIC', connectionLabel: 'Imported warehouse' })).id;
        try {
            await prisma.crmStockFixtureBalance.create({
                data: { tenantId: ALONE, connectionId: B, externalItemId: 'ITEM-CHAIR', itemLabel: 'Chair', unitCode: 'pcs', warehouseCode: 'WH1', onHand: '500', reserved: '0', sourceTime: new Date() },
            });
            expect((await setCrmStockLink(manager, B, { productId: fixture.chair, externalItemId: 'ITEM-CHAIR', expectedLinkId: null, commandId: `link-${randomUUID()}` })).outcome).toBe('LINKED');

            // B imports the old events with their source ids; the new reader names a reference A did not.
            await feed(B, { sourceId: 'SW-1', orderNumber: n, deliveryReference: 'DN-SW1', lines: [chair('4')] });
            await feed(B, { sourceId: 'SW-NR', orderNumber: n, deliveryReference: null, lines: [chair('2')] });
            await feed(B, { sourceId: 'SW-2', orderNumber: n, deliveryReference: 'DN-SW2', lines: [chair('3')] });
            await feed(B, { sourceId: 'SW-3', orderNumber: n, deliveryReference: 'DN-SW3', lines: [chair('1')] });
            expect(await refreshCrmStockMovements(seller)).toMatchObject({ connectionId: B, applied: 2, rejected: 2 });

            // Back to A, whose pending events B has already counted.
            const b = await getCrmStockConnection(manager, B);
            await updateCrmStockConnection(manager, B, { expectedVersion: b.version, disabled: true });
            const a2 = await getCrmStockConnection(manager, A);
            await updateCrmStockConnection(manager, A, { expectedVersion: a2.version, disabled: false });
            expect(await refreshCrmStockMovements(seller)).toMatchObject({ connectionId: A, applied: 0, rejected: 2 });

            expect((await movementsOf(order.order.id)).map((m) => [m.connectionId === A ? 'A' : 'B', m.sourceId, m.state, m.reasonCode])).toEqual([
                ['A', 'SW-1', 'APPLIED', null],
                ['A', 'SW-NR', 'APPLIED', null],
                ['B', 'SW-1', 'REJECTED', 'DUPLICATE_DELIVERY_REFERENCE'],
                ['B', 'SW-NR', 'REJECTED', 'DUPLICATE_SOURCE_ID'],
                ['B', 'SW-2', 'APPLIED', null],
                ['B', 'SW-3', 'APPLIED', null],
                ['A', 'SW-2', 'REJECTED', 'DUPLICATE_DELIVERY_REFERENCE'],
                ['A', 'SW-3', 'REJECTED', 'DUPLICATE_SOURCE_ID'],
            ]);
            const detail = await getCrmSalesOrder(seller, order.order.id);
            expect(detail.fulfilment.totals).toEqual([{ unitLabel: 'бр.', ordered: '20', delivered: '10', returned: '0', net: '10' }]);
            expect(detail.order.status).toBe('PARTIALLY_FULFILLED');
            // Four physical deliveries, four notes at most.
            expect((await getCrmFulfilmentOrder(warehouse, order.order.id)).issuableMovementIds).toHaveLength(4);
        } finally {
            const a3 = await getCrmStockConnection(manager, A);
            if (a3.disabledAt === null) await updateCrmStockConnection(manager, A, { expectedVersion: a3.version, disabled: true });
            const b2 = await getCrmStockConnection(manager, B);
            if (b2.disabledAt === null) await updateCrmStockConnection(manager, B, { expectedVersion: b2.version, disabled: true });
            const a4 = await getCrmStockConnection(manager, A);
            await updateCrmStockConnection(manager, A, { expectedVersion: a4.version, disabled: false });
        }
    });
});

describe('the two finance paths at once', () => {
    it('a direct offer and an order offer on the same revision at the same moment resolve to one invoice instruction', async () => {
        const seller = await as('seller');
        const order = await confirmedOrder(seller, fixture.dealA, fixture.chair, '3');
        const [direct, viaOrder] = await Promise.all([
            offerCrmInvoiceIntents(seller, { revisionIds: [order.order.revisionId] }),
            offerCrmInvoiceIntents(seller, { orderIds: [order.order.id] }),
        ]);
        const rows = [direct.rows[0], viaOrder.rows[0]];
        expect(rows.map((r) => r.outcome).sort()).toEqual(['CREATED', 'EXISTING']);
        expect(rows[0].intent!.id).toBe(rows[1].intent!.id);
        expect(await prisma.crmInvoiceIntent.count({ where: { tenantId: ALONE, revisionId: order.order.revisionId } })).toBe(1);
    });

    it('an order offer and a cancellation at the same moment never both win', async () => {
        const seller = await as('seller');
        for (let i = 0; i < 3; i += 1) {
            const order = await confirmedOrder(seller, fixture.dealA, fixture.chair, '1');
            const [offer, cancel] = await Promise.allSettled([
                offerCrmInvoiceIntents(seller, { orderIds: [order.order.id] }),
                cancelCrmSalesOrder(seller, order.order.id, { reasonCode: 'CUSTOMER_REQUEST', expectedVersion: order.order.version, commandId: randomUUID() }),
            ]);
            const intents = await prisma.crmInvoiceIntent.count({ where: { tenantId: ALONE, revisionId: order.order.revisionId } });
            const status = (await prisma.crmSalesOrder.findUniqueOrThrow({ where: { id: order.order.id }, select: { status: true } })).status;
            expect(offer.status).toBe('fulfilled');
            const offered = offer.status === 'fulfilled' ? offer.value.rows[0] : null;
            if (cancel.status === 'fulfilled') {
                expect({ status, intents, offer: offered?.outcome, code: offered?.exclusion?.code }).toEqual({ status: 'CANCELLED', intents: 0, offer: 'EXCLUDED', code: 'ORDER_CANCELLED' });
            } else {
                expect((cancel.reason as { details?: { reason?: string } }).details?.reason).toBe('CRM_ORDER_INVOICE_INTENT_EXISTS');
                expect({ status, intents, offer: offered?.outcome }).toEqual({ status: 'CONFIRMED', intents: 1, offer: 'CREATED' });
            }
        }
    });
});

describe('races on one order', () => {
    it('two cancellations, and a cancellation racing a confirmation: exactly one wins, and the loser changes nothing', async () => {
        const seller = await as('seller');
        const manager = await as('manager');
        const draft = await draftOrder(seller, fixture.dealA, [{ productId: fixture.chair, quantity: '1' }]);
        const cancels = await Promise.allSettled([
            cancelCrmSalesOrder(seller, draft.order.id, { reasonCode: 'CUSTOMER_REQUEST', expectedVersion: draft.order.version, commandId: randomUUID() }),
            cancelCrmSalesOrder(manager, draft.order.id, { reasonCode: 'DUPLICATE', expectedVersion: draft.order.version, commandId: randomUUID() }),
        ]);
        expect(cancels.map((c) => c.status).sort()).toEqual(['fulfilled', 'rejected']);
        const events = await prisma.crmSalesOrderEvent.findMany({ where: { tenantId: ALONE, orderId: draft.order.id }, select: { kind: true } });
        expect(events.filter((e) => e.kind === 'CANCELLED')).toHaveLength(1);

        for (let i = 0; i < 3; i += 1) {
            const d = await draftOrder(seller, fixture.dealA, [{ productId: fixture.chair, quantity: '1' }]);
            const [confirmed, cancelled] = await Promise.allSettled([
                confirmCrmSalesOrder(seller, d.order.id, { channel: 'PHONE', confirmedAt: new Date().toISOString(), expectedVersion: d.order.version, commandId: randomUUID() }),
                cancelCrmSalesOrder(manager, d.order.id, { reasonCode: 'NOT_CONFIRMED', expectedVersion: d.order.version, commandId: randomUUID() }),
            ]);
            expect([confirmed.status, cancelled.status].sort()).toEqual(['fulfilled', 'rejected']);
            const row = await prisma.crmSalesOrder.findUniqueOrThrow({ where: { id: d.order.id }, select: { status: true, version: true, confirmedAt: true } });
            expect(row).toMatchObject(confirmed.status === 'fulfilled'
                ? { status: 'CONFIRMED', version: 2 }
                : { status: 'CANCELLED', version: 2, confirmedAt: null });
        }
    });

    it('a cancellation racing a delivery read: the order is cancelled with the delivery refused, or delivered with the cancellation refused', async () => {
        const seller = await as('seller');
        for (let i = 0; i < 3; i += 1) {
            const order = await confirmedOrder(seller, fixture.dealA, fixture.chair, '2');
            const sourceId = `RACE-${randomUUID().slice(0, 8)}`;
            await feed(fixture.connA, { sourceId, orderNumber: order.order.orderNumber, deliveryReference: sourceId, lines: [chair('2')] });
            const [read, cancel] = await Promise.allSettled([
                refreshCrmStockMovements(seller),
                cancelCrmSalesOrder(seller, order.order.id, { reasonCode: 'CUSTOMER_REQUEST', expectedVersion: order.order.version, commandId: randomUUID() }),
            ]);
            expect(read.status).toBe('fulfilled');
            const [movement] = await movementsOf(order.order.id);
            const status = (await prisma.crmSalesOrder.findUniqueOrThrow({ where: { id: order.order.id }, select: { status: true } })).status;
            if (cancel.status === 'fulfilled') {
                expect({ status, state: movement.state, reason: movement.reasonCode }).toEqual({ status: 'CANCELLED', state: 'REJECTED', reason: 'ORDER_CANCELLED' });
            } else {
                expect((cancel.reason as { details?: { reason?: string } }).details?.reason).toMatch(/^(CRM_ORDER_STATE|CRM_STALE_VERSION)$/);
                expect({ status, state: movement.state }).toEqual({ status: 'FULFILLED', state: 'APPLIED' });
            }
        }
    });
});

describe('a retired template', () => {
    it('retired while a note is issued: the note is issued before the retirement or refused, never after; issued notes keep serving', async () => {
        const manager = await as('manager');
        const warehouse = await as('warehouse');
        const seller = await as('seller');
        const order = await confirmedOrder(seller, fixture.dealA, fixture.chair, '5');
        const m1 = await delivered(order, '2');
        const m2 = await delivered(order, '3');
        const race = (await createCrmDeliveryNoteTemplate(manager, { templateLabel: `Race ${SUITE}`, definition: DEFINITION })).template;

        const [issue, retire] = await Promise.allSettled([
            issueCrmDeliveryNote(warehouse, m1, issueInput({ templateId: race.id, templateVersion: 1 })),
            updateCrmDeliveryNoteTemplate(manager, race.id, { expectedVersion: race.version, retired: true }),
        ]);
        expect(retire.status).toBe('fulfilled');
        const retiredAt = (await prisma.crmDeliveryNoteTemplate.findUniqueOrThrow({ where: { id: race.id }, select: { retiredAt: true } })).retiredAt!;
        if (issue.status === 'fulfilled') {
            const note = await prisma.crmDeliveryNote.findUniqueOrThrow({ where: { id: issue.value.note.id }, select: { createdAt: true } });
            expect(note.createdAt.getTime()).toBeLessThanOrEqual(retiredAt.getTime());
            expect((await getCrmDeliveryNoteDocument(warehouse, issue.value.note.id)).note.id).toBe(issue.value.note.id);
        } else {
            expect((issue.reason as { details?: { reason?: string } }).details?.reason).toBe('CRM_DELIVERY_TEMPLATE_RETIRED');
        }
        // Afterwards it issues nothing, is offered to nobody and is never taken back.
        expect(await reasonOf(issueCrmDeliveryNote(warehouse, m2, issueInput({ templateId: race.id, templateVersion: 1 }))))
            .toEqual({ status: 409, reason: 'CRM_DELIVERY_TEMPLATE_RETIRED' });
        expect((await listCrmDeliveryNoteTemplateChoices(warehouse)).templates.map((t) => t.id)).not.toContain(race.id);
        expect(await reasonOf(updateCrmDeliveryNoteTemplate(manager, race.id, { expectedVersion: race.version + 1, retired: false })))
            .toMatchObject({ status: 400 });
        expect((await issueCrmDeliveryNote(warehouse, m2, issueInput())).note.movementId).toBe(m2);
    });

    it('a retirement still open when the note commits is waited for, and the note is refused by name, never issued after it', async () => {
        // The interleaving the race above only sometimes reaches, made certain:
        // the retirement has written its row and not yet committed when the
        // issue reaches its check. A plain read saw the old row, the insert
        // went ahead, and once the retirement committed the note had been
        // issued from a template retired before it (the merge queue of #6610).
        const manager = await as('manager');
        const warehouse = await as('warehouse');
        const seller = await as('seller');
        const order = await confirmedOrder(seller, fixture.dealA, fixture.chair, '2');
        const movement = await delivered(order, '2');
        const held = (await createCrmDeliveryNoteTemplate(manager, { templateLabel: `Held ${SUITE}`, definition: DEFINITION })).template;

        let release!: () => void;
        const released = new Promise<void>((r) => (release = r));
        let retiring!: () => void;
        const retiringStarted = new Promise<void>((r) => (retiring = r));
        const retirement = prisma.$transaction(
            async (tx) => {
                await tx.$executeRaw`
                    UPDATE "CrmDeliveryNoteTemplate"
                    SET "retiredAt" = now(), "retiredByUserId" = ${staff.manager}, "version" = "version" + 1
                    WHERE "id" = ${held.id}`;
                retiring();
                await released;
            },
            { timeout: 30_000 },
        );
        await retiringStarted;
        const issue = reasonOf(issueCrmDeliveryNote(warehouse, movement, issueInput({ templateId: held.id, templateVersion: 1 })));
        // Long enough for an unlocked read and insert to have finished.
        await new Promise((r) => setTimeout(r, 750));
        release();
        await retirement;
        expect(await issue).toEqual({ status: 409, reason: 'CRM_DELIVERY_TEMPLATE_RETIRED' });
        expect(await prisma.crmDeliveryNote.count({ where: { movementId: movement } })).toBe(0);
    });
});

describe('the recovery', () => {
    it('stops order creation and stock reading, keeps confirmations and documents, and never bypasses a required confirmation', async () => {
        const seller = await as('seller');
        const manager = await as('manager');
        const warehouse = await as('warehouse');
        const kept = await confirmedOrder(seller, fixture.dealA, fixture.chair, '4');
        const movementId = await delivered(kept, '2');
        const note = await issueCrmDeliveryNote(warehouse, movementId, issueInput());
        const draft = await draftOrder(seller, fixture.dealA, [{ productId: fixture.chair, quantity: '1' }]);
        const spare = await draftOrder(seller, fixture.dealA, [{ productId: fixture.chair, quantity: '1' }]);
        const waiting = await acceptedRevision(seller, fixture.dealA, [{ productId: fixture.chair, quantity: '1' }]);
        // A delivery the provider holds, not read yet.
        await feed(fixture.connA, { sourceId: 'REC-1', orderNumber: kept.order.orderNumber, deliveryReference: 'DN-REC-1', lines: [chair('2')] });
        const totalsBefore = (await getCrmSalesOrder(seller, kept.order.id)).fulfilment.totals;

        mockBrakes.orders = false;
        mockBrakes.stock = false;
        expect(await reasonOf(createCrmSalesOrder(seller, { revisionId: waiting }))).toEqual({ status: 409, reason: 'CRM_ORDER_CREATION_PAUSED' });
        expect(await reasonOf(refreshCrmStockMovements(seller))).toEqual({ status: 409, reason: 'CRM_STOCK_REFRESH_PAUSED' });
        expect(await reasonOf(getCrmOrderAvailability(seller, kept.order.id))).toEqual({ status: 409, reason: 'CRM_STOCK_REFRESH_PAUSED' });
        // What was recorded stays and still moves by a person's word.
        const read = await getCrmSalesOrder(seller, kept.order.id);
        expect(read.fulfilment.totals).toEqual(totalsBefore);
        expect(read.can).toMatchObject({ checkStock: false, refreshStock: false });
        expect((await getCrmDeliveryNoteDocument(warehouse, note.note.id)).note.id).toBe(note.note.id);
        expect((await confirm(seller, draft)).order.status).toBe('CONFIRMED');
        expect((await cancelCrmSalesOrder(seller, spare.order.id, { reasonCode: 'NOT_CONFIRMED', expectedVersion: spare.order.version, commandId: randomUUID() })).order.order.status).toBe('CANCELLED');
        expect((await offerCrmInvoiceIntents(seller, { orderIds: [kept.order.id] })).rows[0]).toMatchObject({ outcome: 'CREATED' });
        expect((await getCrmQuote(seller, (await getCrmSalesOrder(seller, kept.order.id)).order.quoteId)).finance.orderOpen).toMatchObject({ allowed: false });

        // A policy change waits for a review of the open orders; a required confirmation is never bypassed.
        const settings = await getCrmOrderSettings(manager);
        expect(await reasonOf(updateCrmOrderSettings(manager, { orderPolicy: 'ORDER_REQUIRED', expectedVersion: settings.version, reviewedOpenOrders: settings.openOrders + 1 })))
            .toEqual({ status: 409, reason: 'CRM_ORDER_POLICY_REVIEW_STALE' });
        await updateCrmOrderSettings(manager, { orderPolicy: 'ORDER_REQUIRED', expectedVersion: settings.version, reviewedOpenOrders: settings.openOrders });
        try {
            const direct = await offerCrmInvoiceIntents(seller, { revisionIds: [waiting] });
            expect(direct.rows[0]).toMatchObject({ outcome: 'EXCLUDED', exclusion: { code: 'ORDER_REQUIRED' } });
            expect(await prisma.crmInvoiceIntent.count({ where: { tenantId: ALONE, revisionId: waiting } })).toBe(0);
        } finally {
            const now = await getCrmOrderSettings(manager);
            await updateCrmOrderSettings(manager, { orderPolicy: 'DIRECT', expectedVersion: now.version, reviewedOpenOrders: now.openOrders });
        }

        // Back on: the held delivery is read once.
        mockBrakes.orders = true;
        mockBrakes.stock = true;
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 1 });
        expect(await refreshCrmStockMovements(seller)).toMatchObject({ applied: 0 });
        expect((await getCrmSalesOrder(seller, kept.order.id)).fulfilment.totals).toMatchObject([{ delivered: '4', net: '4' }]);
        expect((await createCrmSalesOrder(seller, { revisionId: waiting })).outcome).toBe('CREATED');
    });
});

describe('who reads what', () => {
    it('the warehouse reads confirmed orders without a price and nothing else of CRM; a reader opens and reads stock for no order', async () => {
        const seller = await as('seller');
        const warehouse = await as('warehouse');
        const reader = await as('reader');
        const order = await confirmedOrder(seller, fixture.dealA, fixture.chair, '2');
        const draft = await draftOrder(seller, fixture.dealA, [{ productId: fixture.chair, quantity: '1' }]);

        const list = await listCrmFulfilmentOrders(warehouse, {});
        expect(list.items.map((o) => o.id)).toContain(order.order.id);
        expect(list.items.map((o) => o.id)).not.toContain(draft.order.id);
        expect(await reasonOf(getCrmFulfilmentOrder(warehouse, draft.order.id))).toMatchObject({ status: 404 });
        const said = JSON.stringify([list, await getCrmFulfilmentOrder(warehouse, order.order.id)]);
        for (const word of ['Minor', 'unitPrice', 'discount', 'contentHash"', 'dealId', 'quoteId', 'payment']) expect({ word, found: said.includes(word) }).toEqual({ word, found: false });

        const quoteId = (await getCrmSalesOrder(seller, order.order.id)).order.quoteId;
        const refused: Array<[string, () => Promise<unknown>]> = [
            ['order', () => getCrmSalesOrder(warehouse, order.order.id)],
            ['orders', () => listCrmSalesOrders(warehouse, {})],
            ['quote', () => getCrmQuote(warehouse, quoteId)],
            ['availability', () => getCrmOrderAvailability(warehouse, order.order.id)],
            ['refresh', () => refreshCrmStockMovements(warehouse)],
            ['finance', () => listCrmInvoiceIntents(warehouse, {})],
            ['offer', () => offerCrmInvoiceIntents(warehouse, { orderIds: [order.order.id] })],
            ['campaigns', () => listCrmCampaigns(warehouse, {})],
            ['lists', () => listCrmMarketingLists(warehouse, {})],
            ['search', () => searchCrm(warehouse, 'Пример')],
            ['privateNotes', () => listCrmPrivateNotes(warehouse, { accountId: order.order.accountId })],
            ['templates', () => listCrmDeliveryNoteTemplates(warehouse)],
        ];
        for (const [name, run] of refused) expect({ name, status: (await reasonOf(run())).status }).toEqual({ name, status: 403 });

        // A reader sees orders and opens, confirms, cancels and reads the stock system for none.
        expect((await getCrmSalesOrder(reader, order.order.id)).can).toMatchObject({ confirm: false, cancel: false, offer: false, refreshStock: false });
        for (const [name, run] of [
            ['open', () => createCrmSalesOrder(reader, { revisionId: order.order.revisionId })],
            ['cancel', () => cancelCrmSalesOrder(reader, draft.order.id, { reasonCode: 'OTHER', expectedVersion: draft.order.version, commandId: randomUUID() })],
            ['refresh', () => refreshCrmStockMovements(reader)],
            ['fulfilment', () => listCrmFulfilmentOrders(reader, {})],
        ] as Array<[string, () => Promise<unknown>]>) {
            expect({ name, status: (await reasonOf(run())).status }).toEqual({ name, status: 403 });
        }
    });

    it('a role or a workspace that loses access between two requests is refused on the next one, and gets it back the same way', async () => {
        // The warehouse role loses fulfilment.
        const before = await prisma.tenantCustomRole.findUniqueOrThrow({ where: { id: warehouseRoleId }, select: { permissionsJson: true } });
        const json = before.permissionsJson as { crm: Record<string, boolean> };
        await prisma.tenantCustomRole.update({ where: { id: warehouseRoleId }, data: { permissionsJson: { ...json, crm: { ...json.crm, fulfilment: false } } as Prisma.InputJsonValue } });
        try {
            expect((await reasonOf(listCrmFulfilmentOrders(await as('warehouse'), {}))).status).toBe(403);
        } finally {
            await prisma.tenantCustomRole.update({ where: { id: warehouseRoleId }, data: { permissionsJson: before.permissionsJson as Prisma.InputJsonValue } });
        }
        expect(await listCrmFulfilmentOrders(await as('warehouse'), {})).toMatchObject({ items: expect.any(Array) });

        // A workspace opts out of CRM: a context built before refuses after.
        const early = await ctxOf(SWITCHED, ownerOf[SWITCHED]);
        expect(early.heldModules).toEqual(['CRM']);
        expect(await listCrmSalesOrders(early, {})).toMatchObject({ items: [] });
        await prisma.tenantModuleOptOut.create({ data: { tenantId: SWITCHED, module: 'CRM' } });
        try {
            for (const [name, run] of [
                ['orders', () => listCrmSalesOrders(early, {})],
                ['settings', () => getCrmOrderSettings(early)],
                ['connections', () => listCrmStockConnections(early)],
                ['fulfilment', () => listCrmFulfilmentOrders(early, {})],
                ['templates', () => listCrmDeliveryNoteTemplates(early)],
            ] as Array<[string, () => Promise<unknown>]>) {
                expect({ name, refused: await reasonOf(run()) }).toEqual({ name, refused: { status: 404, reason: MODULE_NOT_GRANTED } });
            }
            const res = await call(ordersRoute.GET, 'GET', `/api/t/${SWITCHED}/crm/orders`, { tenantSlug: SWITCHED }, { key: key[SWITCHED] });
            expect(res.status).toBe(404);
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: SWITCHED, module: 'CRM' } });
        }
        expect(await listCrmSalesOrders(await ctxOf(SWITCHED, ownerOf[SWITCHED]), {})).toMatchObject({ items: [] });
    });
});

/** The thirteen tables P10 added. */
const P10_TABLES = [
    'CrmOrderSettings',
    'CrmSalesOrder',
    'CrmSalesOrderLine',
    'CrmSalesOrderEvent',
    'CrmStockConnection',
    'CrmStockItemLink',
    'CrmStockMovement',
    'CrmStockMovementLine',
    'CrmStockFixtureBalance',
    'CrmStockFixtureMovement',
    'CrmDeliveryNoteTemplate',
    'CrmDeliveryNoteTemplateVersion',
    'CrmDeliveryNote',
];

/** Every P10 route and method, as an API client calls it. */
function p10Routes(ids: { orderId: string; connectionId: string; templateId: string; noteId: string; movementId: string; revisionId: string; productId: string }) {
    const { orderId, connectionId, templateId, noteId, movementId, revisionId, productId } = ids;
    const draftNote = { templateId, templateVersion: 1, locale: 'en', fieldValues: { carrier: 'Walk' } };
    const rows: Array<[string, 'GET' | 'POST' | 'PATCH' | 'PUT', unknown, Record<string, string>, unknown?, string?]> = [
        ['admin/crm/delivery-note-templates', 'GET', templatesRoute.GET, {}],
        ['admin/crm/delivery-note-templates', 'POST', templatesRoute.POST, {}, { templateLabel: `Walk ${randomUUID().slice(0, 6)}`, definition: DEFINITION }],
        ['admin/crm/delivery-note-templates/[templateId]', 'GET', templateRoute.GET, { templateId }],
        ['admin/crm/delivery-note-templates/[templateId]', 'PATCH', templateRoute.PATCH, { templateId }, { expectedVersion: 999, templateLabel: 'Walk' }],
        ['admin/crm/delivery-note-templates/[templateId]/preview', 'GET', templatePreviewRoute.GET, { templateId }, undefined, '?locale=en'],
        ['admin/crm/delivery-note-templates/[templateId]/versions', 'POST', templateVersionsRoute.POST, { templateId }, { expectedVersion: 999, definition: DEFINITION }],
        ['admin/crm/order-settings', 'GET', orderSettingsRoute.GET, {}],
        ['admin/crm/order-settings', 'PUT', orderSettingsRoute.PUT, {}, { orderPolicy: 'DIRECT', expectedVersion: 999, reviewedOpenOrders: 0 }],
        ['admin/crm/stock-connections', 'GET', connectionsRoute.GET, {}],
        ['admin/crm/stock-connections', 'POST', connectionsRoute.POST, {}, { provider: 'SYNTHETIC', connectionLabel: 'Walk' }],
        ['admin/crm/stock-connections/[connectionId]', 'GET', connectionRoute.GET, { connectionId }],
        ['admin/crm/stock-connections/[connectionId]', 'PATCH', connectionRoute.PATCH, { connectionId }, { expectedVersion: 999, connectionLabel: 'Walk' }],
        ['admin/crm/stock-connections/[connectionId]/items', 'GET', connectionItemsRoute.GET, { connectionId }],
        ['admin/crm/stock-connections/[connectionId]/links', 'GET', connectionLinksRoute.GET, { connectionId }],
        ['admin/crm/stock-connections/[connectionId]/links', 'POST', connectionLinksRoute.POST, { connectionId }, { productId, externalItemId: 'ITEM-CHAIR', expectedLinkId: null, commandId: `walk-${randomUUID()}` }],
        ['crm/delivery-note-templates', 'GET', templateChoicesRoute.GET, {}],
        ['crm/delivery-notes/[noteId]/document', 'GET', noteDocumentRoute.GET, { noteId }],
        ['crm/fulfilment/movements/[movementId]/delivery-note-preview', 'POST', notePreviewRoute.POST, { movementId }, draftNote],
        ['crm/fulfilment/movements/[movementId]/delivery-notes', 'POST', noteIssueRoute.POST, { movementId }, { ...draftNote, commandId: `walk-${randomUUID()}` }],
        ['crm/fulfilment/orders', 'GET', fulfilmentOrdersRoute.GET, {}],
        ['crm/fulfilment/orders/[orderId]', 'GET', fulfilmentOrderRoute.GET, { orderId }],
        ['crm/orders', 'GET', ordersRoute.GET, {}],
        ['crm/orders', 'POST', ordersRoute.POST, {}, { revisionId }],
        ['crm/orders/[orderId]', 'GET', orderRoute.GET, { orderId }],
        ['crm/orders/[orderId]/availability', 'GET', availabilityRoute.GET, { orderId }],
        ['crm/orders/[orderId]/cancel', 'POST', cancelRoute.POST, { orderId }, { reasonCode: 'OTHER', note: 'Walk', expectedVersion: 999, commandId: `walk-${randomUUID()}` }],
        ['crm/orders/[orderId]/confirm', 'POST', confirmRoute.POST, { orderId }, { channel: 'EMAIL', confirmedAt: new Date().toISOString(), expectedVersion: 999, commandId: `walk-${randomUUID()}` }],
        ['crm/stock-refresh', 'POST', stockRefreshRoute.POST, {}, {}],
    ];
    return rows.map(([template, method, handler, params, body, query]) => ({
        template,
        method,
        handler,
        params,
        body,
        path: template.replace(/\[(\w+)\]/g, (_m, name: string) => params[name]) + (query ?? ''),
    }));
}

/** The P10 templates of the manifest: pages, APIs and admin APIs. */
const P10_API = /^(admin\/crm\/(order-settings|stock-connections|delivery-note-templates)|crm\/(orders|stock-refresh|fulfilment\/|delivery-note))/;
const P10_PAGES = ['crm/orders', 'crm/fulfilment', 'admin/crm/order-settings', 'admin/crm/stock', 'admin/crm/delivery-notes'];

describe('boundaries', () => {
    it('every P10 page and API is refused to every legacy workspace, and nothing in P10 reaches ERP, a grant, the network or video', () => {
        const apis = [...CRM_MANIFEST.apis, ...CRM_MANIFEST.adminApis].filter((a) => P10_API.test(a)).sort();
        const walked = [...new Set(p10Routes({ orderId: 'x', connectionId: 'x', templateId: 'x', noteId: 'x', movementId: 'x', revisionId: 'x', productId: 'x' }).map((r) => r.template))].sort();
        expect(walked).toEqual(apis);
        const baseline = fs.readFileSync(path.join(REPO_ROOT, 'docs/inflect-business/legacy-access-baseline.tsv'), 'utf8')
            .split('\n')
            .filter((l) => l && !l.startsWith('#'))
            .map((l) => l.split('\t'));
        const rowOf = (surface: string, k: string, method: string) => baseline.find((r) => r[0] === surface && r[1] === k && r[2] === method)?.slice(3);
        for (const r of p10Routes({ orderId: 'x', connectionId: 'x', templateId: 'x', noteId: 'x', movementId: 'x', revisionId: 'x', productId: 'x' })) {
            expect({ api: `${r.method} ${r.template}`, row: rowOf('api', r.template, r.method) }).toEqual({ api: `${r.method} ${r.template}`, row: ['REFUSE', 'REFUSE', 'REFUSE'] });
        }
        for (const p of P10_PAGES) {
            expect([...CRM_MANIFEST.pages, ...CRM_MANIFEST.adminPages]).toContain(p);
            expect({ page: p, row: rowOf('page', p, '-') }).toEqual({ page: p, row: ['REFUSE', 'REFUSE', 'REFUSE'] });
        }

        // One application: one Next config, and P10 adds no package of its own.
        expect(repoRelativeFiles().filter((f) => /(^|\/)next\.config\.(js|mjs|ts)$/.test(f))).toEqual(['next.config.js']);
        const p10Files = repoRelativeFiles().filter((f) =>
            /^src\/.*crm.*(order|stock|fulfil|delivery-note)/i.test(f) && /\.(ts|tsx)$/.test(f));
        expect(p10Files.length).toBeGreaterThan(40);
        for (const f of p10Files) {
            const src = fs.readFileSync(path.join(REPO_ROOT, f), 'utf8');
            // The screens' own helper reads CRM's API from the browser, same
            // origin; it may fetch, but never an outside host.
            const browserSide = src.includes("'use client'") || f === 'src/lib/crm/delivery-note/screens.ts';
            const found = [
                /from '[^']*\/erp(\/|')/.test(src) && 'imports ERP',
                /\b(organizationModuleGrant|tenantModuleOptOut)\.(create|update|upsert|delete)/.test(src) && 'writes a module grant',
                !browserSide && /\b(fetch|safeFetch|axios|got)\(|from 'node:(http|https|net)'|from '(http|https|net)'/.test(src) && 'opens a socket',
                browserSide && /['"`]https?:\/\//.test(src) && 'names an outside host',
                /video|webrtc|livekit|twilio|zoom\b/i.test(src) && 'mentions video',
            ].filter(Boolean);
            expect({ f, found }).toEqual({ f, found: [] });
        }
    });
});

describe('CRM not held', () => {
    it('a workspace without CRM refuses every P10 route, usecase, search, export and job, a forged context included, and holds no P10 row', async () => {
        const id = 'cmissingmissingmissing00';
        const ids = { orderId: id, connectionId: id, templateId: id, noteId: id, movementId: id, revisionId: id, productId: id };
        for (const r of p10Routes(ids)) {
            const res = await call(r.handler, r.method, `/api/t/${LEGACY}/${r.path}`, { tenantSlug: LEGACY, ...r.params }, { key: key[LEGACY], body: r.body });
            expect({ route: `${r.method} ${r.template}`, status: res.status }).toEqual({ route: `${r.method} ${r.template}`, status: 404 });
        }
        for (const [name, handler, p, params] of [
            ['search', searchRoute.GET, `crm/search?q=${encodeURIComponent('Пример')}`, {}],
            ['rejects', rejectsRoute.GET, `crm/imports/${id}/rejects`, { importId: id }],
            ['handoff', handoffDownloadRoute.GET, `crm/finance/handoffs/${id}/download`, { batchId: id }],
        ] as Array<[string, unknown, string, Record<string, string>]>) {
            const res = await call(handler, 'GET', `/api/t/${LEGACY}/${p}`, { tenantSlug: LEGACY, ...params }, { key: key[LEGACY] });
            expect({ name, status: res.status }).toEqual({ name, status: 404 });
        }

        const ctx = await ctxOf(LEGACY, ownerOf[LEGACY]);
        expect(ctx.heldModules).toEqual([]);
        const forged = {
            ...ctx,
            heldModules: ['CRM'],
            appPermissions: { ...ctx.appPermissions, crm: Object.fromEntries(Object.keys(ctx.appPermissions.crm).map((x) => [x, true])) },
        } as unknown as RequestContext;
        const v = { expectedVersion: 1 };
        for (const c of [ctx, forged]) {
            const refusals: Array<[string, () => Promise<unknown>]> = [
                ['listOrders', () => listCrmSalesOrders(c, {})],
                ['getOrder', () => getCrmSalesOrder(c, id)],
                ['openOrder', () => createCrmSalesOrder(c, { revisionId: id })],
                ['confirm', () => confirmCrmSalesOrder(c, id, { ...v, channel: 'EMAIL', confirmedAt: new Date().toISOString(), commandId: randomUUID() })],
                ['cancel', () => cancelCrmSalesOrder(c, id, { ...v, reasonCode: 'OTHER', commandId: randomUUID() })],
                ['settings', () => getCrmOrderSettings(c)],
                ['setPolicy', () => updateCrmOrderSettings(c, { ...v, orderPolicy: 'DIRECT', reviewedOpenOrders: 0 })],
                ['connections', () => listCrmStockConnections(c)],
                ['connection', () => getCrmStockConnection(c, id)],
                ['connect', () => createCrmStockConnection(c, { provider: 'SYNTHETIC', connectionLabel: 'None' })],
                ['stopConnection', () => updateCrmStockConnection(c, id, { ...v, disabled: true })],
                ['links', () => listCrmStockLinks(c, id)],
                ['items', () => listCrmStockProviderItems(c, id)],
                ['link', () => setCrmStockLink(c, id, { productId: id, externalItemId: 'ITEM-CHAIR', expectedLinkId: null, commandId: `link-${randomUUID()}` })],
                ['availability', () => getCrmOrderAvailability(c, id)],
                ['refresh', () => refreshCrmStockMovements(c)],
                ['fulfilmentOrders', () => listCrmFulfilmentOrders(c, {})],
                ['fulfilmentOrder', () => getCrmFulfilmentOrder(c, id)],
                ['notePreview', () => previewCrmDeliveryNote(c, id, issueInput({ templateId: id }))],
                ['issue', () => issueCrmDeliveryNote(c, id, issueInput({ templateId: id }))],
                ['document', () => getCrmDeliveryNoteDocument(c, id)],
                ['templates', () => listCrmDeliveryNoteTemplates(c)],
                ['templateChoices', () => listCrmDeliveryNoteTemplateChoices(c)],
                ['template', () => getCrmDeliveryNoteTemplate(c, id)],
                ['newTemplate', () => createCrmDeliveryNoteTemplate(c, { templateLabel: 'None', definition: DEFINITION })],
                ['changeTemplate', () => updateCrmDeliveryNoteTemplate(c, id, { ...v, retired: true })],
                ['templateVersion', () => addCrmDeliveryNoteTemplateVersion(c, id, { ...v, definition: DEFINITION })],
                ['templatePreview', () => previewCrmDeliveryNoteTemplate(c, id, 'en')],
                ['offer', () => offerCrmInvoiceIntents(c, { orderIds: [id] })],
                ['search', () => searchCrm(c, 'Пример')],
                ['rejects', () => exportCrmImportRejects(c, id, { locale: 'en' })],
                ['handoff', () => downloadCrmInvoiceHandoff(c, id, { locale: 'en' })],
            ];
            for (const [name, run] of refusals) {
                const outcome = await run().then(
                    () => ({ name, refused: null }),
                    (e: { status?: number; details?: { reason?: string } }) => ({ name, refused: { status: e.status, reason: e.details?.reason } }),
                );
                expect(outcome).toEqual({ name, refused: { status: 404, reason: MODULE_NOT_GRANTED } });
            }
        }

        for (const table of P10_TABLES) {
            const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}" WHERE "tenantId" = $1`, LEGACY);
            expect({ table, n: rows[0].n }).toEqual({ table, n: 0 });
        }

        // P10 adds no job (P11.3a adds the idle-deal sweep); CRM's jobs run for no workspace without CRM, and for none a payload does not name.
        expect(CRM_MANIFEST.jobs).toEqual([
            'crm-deal-stage-changed',
            'crm-channel-sync',
            'crm-mail-reply-send',
            'crm-campaign-dispatch',
            'crm-marketing-optout-push',
            'crm-marketing-sink-events',
            'crm-automation-sweep',
            'crm-invoice-issued',
        ]);
        expect(await readModuleJobAdmission('CRM', { tenantId: LEGACY })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        for (const jobName of CRM_MANIFEST.jobs) {
            const payload = { outboxEventId: id, entityType: 'CrmSalesOrder', entityId: id, policyRevision: MODULE_POLICY_REVISION };
            expect(await executorRegistry.execute(jobName as never, { tenantId: LEGACY, ...payload } as never)).toMatchObject({
                success: true,
                pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' },
            });
        }
    });
});

describe('CRM alone', () => {
    it('runs with GRC, Audit and ERP off; a legacy workspace keeps its own routes; a workspace key reaches only what a key may of orders and deliveries', async () => {
        const ctx = await as('owner');
        expect(ctx.heldModules).toEqual(['CRM']);
        for (const [handler, segment] of [
            [controlsRoute.GET, 'controls'],
            [auditsRoute.GET, 'audits'],
        ] as const) {
            const alone = await call(handler, 'GET', `/api/t/${ALONE}/${segment}`, { tenantSlug: ALONE }, { key: key[ALONE] });
            const legacy = await call(handler, 'GET', `/api/t/${LEGACY}/${segment}`, { tenantSlug: LEGACY }, { key: key[LEGACY] });
            expect({ segment, alone: alone.status, legacy: legacy.status }).toEqual({ segment, alone: 404, legacy: 200 });
        }
        expect(await readModuleJobAdmission('ERP', { tenantId: ALONE })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        expect(await readModuleJobAdmission('CRM', { tenantId: ALONE })).toMatchObject({ admitted: true });

        // The walk covers every P10 route the manifest names and the disk holds.
        const seller = await as('seller');
        const walkOrder = await confirmedOrder(seller, fixture.dealA, fixture.chair, '3');
        const movementId = await delivered(walkOrder, '1');
        const note = await issueCrmDeliveryNote(await as('warehouse'), movementId, issueInput());
        const ids = {
            orderId: walkOrder.order.id,
            connectionId: fixture.connA,
            templateId: fixture.templateId,
            noteId: note.note.id,
            movementId: await delivered(walkOrder, '1'),
            revisionId: await acceptedRevision(seller, fixture.dealA, [{ productId: fixture.chair, quantity: '1' }]),
            productId: fixture.chair,
        };
        const routes = p10Routes(ids);
        const onDisk = repoRelativeFiles()
            .filter((f) => f.startsWith('src/app/api/t/[tenantSlug]/') && f.endsWith('/route.ts'))
            .map((f) => f.replace('src/app/api/t/[tenantSlug]/', '').replace(/\/route\.ts$/, ''))
            .filter((t) => P10_API.test(t))
            .sort();
        expect([...new Set(routes.map((r) => r.template))].sort()).toEqual(onDisk);
        expect(routes).toHaveLength(28);

        const outcomes: Array<{ route: string; status: number; reason: string | undefined }> = [];
        for (const r of routes) {
            const res = await call(r.handler, r.method, `/api/t/${ALONE}/${r.path}`, { tenantSlug: ALONE, ...r.params }, { key: key[ALONE], body: r.body });
            outcomes.push({ route: `${r.method} ${r.template}`, status: res.status, reason: res.status >= 400 ? await reasonFrom(res) : undefined });
        }
        expect(outcomes).toEqual(EXPECTED_KEY_WALK);
    });
});

/**
 * What a workspace key holding every scope gets from each P10 route in a
 * workspace holding CRM, pinned from the first run and judged in the review
 * (see the implementation note): configuration, fulfilment and stock reads
 * ask for a person; orders follow the deal keys a key may hold.
 */
const EXPECTED_KEY_WALK: Array<{ route: string; status: number; reason: string | undefined }> = [
    // Configuration is a person's: no key manages stock, templates or the order policy.
    { route: 'GET admin/crm/delivery-note-templates', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'POST admin/crm/delivery-note-templates', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'GET admin/crm/delivery-note-templates/[templateId]', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'PATCH admin/crm/delivery-note-templates/[templateId]', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'GET admin/crm/delivery-note-templates/[templateId]/preview', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'POST admin/crm/delivery-note-templates/[templateId]/versions', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    // Reading the order policy is not changing it.
    { route: 'GET admin/crm/order-settings', status: 200, reason: undefined },
    { route: 'PUT admin/crm/order-settings', status: 403, reason: 'CRM_ORDER_POLICY_NEEDS_A_PERSON' },
    { route: 'GET admin/crm/stock-connections', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'POST admin/crm/stock-connections', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'GET admin/crm/stock-connections/[connectionId]', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'PATCH admin/crm/stock-connections/[connectionId]', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'GET admin/crm/stock-connections/[connectionId]/items', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'GET admin/crm/stock-connections/[connectionId]/links', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    { route: 'POST admin/crm/stock-connections/[connectionId]/links', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
    // No key scope reaches fulfilment, and its usecases ask for a person besides.
    { route: 'GET crm/delivery-note-templates', status: 403, reason: 'CRM_FULFILMENT_NEEDS_A_PERSON' },
    // A note is read as its order is: `crm:read` sees the order, so it reads the note.
    { route: 'GET crm/delivery-notes/[noteId]/document', status: 200, reason: undefined },
    { route: 'POST crm/fulfilment/movements/[movementId]/delivery-note-preview', status: 403, reason: 'CRM_FULFILMENT_NEEDS_A_PERSON' },
    { route: 'POST crm/fulfilment/movements/[movementId]/delivery-notes', status: 403, reason: 'CRM_FULFILMENT_NEEDS_A_PERSON' },
    { route: 'GET crm/fulfilment/orders', status: 403, reason: 'CRM_FULFILMENT_NEEDS_A_PERSON' },
    { route: 'GET crm/fulfilment/orders/[orderId]', status: 403, reason: 'CRM_FULFILMENT_NEEDS_A_PERSON' },
    // Orders are a seller's work: `crm:write` holds crm.deals_manage, so a key opens,
    // confirms and cancels one (a stale version here proves the command was weighed).
    { route: 'GET crm/orders', status: 200, reason: undefined },
    { route: 'POST crm/orders', status: 201, reason: undefined },
    { route: 'GET crm/orders/[orderId]', status: 200, reason: undefined },
    { route: 'GET crm/orders/[orderId]/availability', status: 200, reason: undefined },
    { route: 'POST crm/orders/[orderId]/cancel', status: 409, reason: 'CRM_STALE_VERSION' },
    { route: 'POST crm/orders/[orderId]/confirm', status: 409, reason: 'CRM_STALE_VERSION' },
    // Reading the stock system is a person's act.
    { route: 'POST crm/stock-refresh', status: 403, reason: 'CRM_STOCK_NEEDS_A_PERSON' },
];
