/**
 * Fulfilment and delivery notes (Inflect Business P10.3).
 *
 * A fulfilment worker (`assertCrmFulfilment`: a person holding
 * `crm.fulfilment`, never a key) reads confirmed orders as a warehouse sees
 * them: the order's number and references, the customer's name and default
 * delivery address, its lines WITHOUT prices, what the stock provider
 * delivered and took back, and the delivery notes issued. Nothing of quotes,
 * discounts, campaigns, mail or private notes is read. A confirmed order
 * stays readable to fulfilment after its account is made private, as an
 * invoice intent stays readable to finance: the goods are owed either way.
 *
 * A delivery note is issued for ONE delivery the stock provider reported
 * (an APPLIED DELIVERY movement on the order), from the LATEST version of an
 * offered template, in English or Bulgarian, with the address it went to
 * (typed, or the buyer's billing address) and the template's controlled
 * fields filled. It is numbered per workspace (`DN-0001`), rendered once
 * (`@/lib/crm/delivery-note/render`), stored (a `FileRecord` and a
 * `CrmDeliveryNote` naming the bytes' SHA-256 and the content hash) and
 * audited; every read serves those stored bytes after checking them. Its
 * delivery date is the movement's own, apart from the order's, the
 * confirmation's and any payment's dates. A movement has at most one note
 * (unique); a command id replays the first answer for the same person and
 * input (409 `CRM_DELIVERY_NOTE_COMMAND_REUSED` otherwise).
 *
 * Rendering and the object-store write happen OUTSIDE the transaction. The
 * commit takes the workspace's note lock, checks again that nothing moved
 * (the command, the movement's note, the template's latest version, the next
 * number) and writes; a number taken meanwhile renders again (at most
 * `CRM_DELIVERY_NOTE_ISSUE_ATTEMPTS` times), leaving the loser's bytes
 * unreferenced, the cheaper mistake.
 *
 * A preview renders the same note as a DRAFT, unnumbered and watermarked,
 * and stores nothing. Nothing here writes to the stock provider or sends
 * anything.
 */
import type { CrmQuoteDocumentLocale, CrmSalesOrderStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound, NotFoundError } from '@/lib/errors/types';
import { buildTenantObjectKey, getProviderByName, getStorageProvider, type StorageProviderType } from '@/lib/storage';
import { getBlockedReason, isDownloadAllowed } from '@/lib/storage/av-scan';
import { sanitizePlainText } from '@/lib/security/sanitize';
import {
    canonicalDeliveryNoteContent,
    deliveryDayOf,
    deliveryNoteRef,
    type DeliveryNoteContent,
    type DeliveryNoteLine,
    type DeliveryNoteParty,
} from '@/lib/crm/delivery-note/content';
import { DELIVERY_ADDRESS_MAX, DELIVERY_NOTE_LAYOUT, oneLine, parseFieldValues, canonicalFieldValues } from '@/lib/crm/delivery-note/fields';
import { renderDeliveryNoteDocument } from '@/lib/crm/delivery-note/render';
import type { QuoteDocumentLocale } from '@/lib/crm/quote-document/format';
import { assertCrm, assertCrmFulfilment, crmFulfilmentDbContext, isCrmFulfilmentWorker, isRecordId } from './policy';
import { CRM_COMMAND_KEY } from './deals';
import { CRM_CONFIRMED_ORDER_STATUSES, salesOrderReference } from './order-policy';
import { readVisibleOrder } from './orders';
import { buyerOf } from './quote-views';
import { sellerOf } from './quote-settings';
import { parseQuoteDocumentLocale, readStoredBytes, sha256Hex } from './quote-documents';
import { sha256Of } from './invoice-intents';
import { readOrderFulfilmentInTx, type CrmOrderFulfilment } from './stock-fulfilment';
import { appendTimeline, isUniqueViolation } from './records';
import {
    partyOfSeller,
    readTemplateVersion,
    templateChoicesInTx,
    templateContentOf,
    type CrmDeliveryNoteTemplateChoice,
    type TemplateVersionRow,
} from './delivery-note-templates';
import { deliveryNoteSelect, readOrderDeliveryNotesInTx, toDeliveryNoteView, type CrmDeliveryNoteView } from './delivery-note-views';

export const CRM_FULFILMENT_PAGE_MAX = 100;
export const CRM_DELIVERY_NOTE_ISSUE_ATTEMPTS = 3;

const LOCALE_OF: Record<QuoteDocumentLocale, CrmQuoteDocumentLocale> = { en: 'EN', bg: 'BG' };

// ─── Reading orders as fulfilment ───────────────────────────────────────────

export interface CrmFulfilmentOrderView {
    id: string;
    orderNumber: number;
    orderReference: string;
    status: CrmSalesOrderStatus;
    statusChangedAt: Date;
    confirmedAt: Date | null;
    customerReference: string | null;
    shopReference: string | null;
    /** The customer as the accepted revision names it. */
    buyerName: string;
    lineCount: number;
    createdAt: Date;
}

export interface CrmFulfilmentOrderLine {
    position: number;
    lineLabel: string;
    unitLabel: string;
    /** Decimal text: what was ordered. No price is read. */
    quantity: string;
}

export interface CrmFulfilmentOrderDetail {
    order: CrmFulfilmentOrderView;
    /** The buyer's billing address on the accepted revision: a note's default address. */
    defaultDeliverToAddress: string | null;
    lines: CrmFulfilmentOrderLine[];
    fulfilment: CrmOrderFulfilment;
    deliveryNotes: CrmDeliveryNoteView[];
    /** The offered templates a note is issued from. */
    templates: CrmDeliveryNoteTemplateChoice[];
    /** The deliveries shown that have no note yet: a note may be issued for each. */
    issuableMovementIds: string[];
}

export interface CrmFulfilmentOrderPage {
    items: CrmFulfilmentOrderView[];
    nextCursor: string | null;
}

const fulfilmentOrderSelect = {
    id: true,
    /** For the account timeline's fact; never shown to fulfilment. */
    accountId: true,
    orderNumber: true,
    revisionId: true,
    status: true,
    statusChangedAt: true,
    confirmedAt: true,
    customerReference: true,
    shopReference: true,
    lineCount: true,
    createdAt: true,
    revision: { select: { buyerJson: true, sellerJson: true } },
} as const;

type FulfilmentOrderRow = Prisma.CrmSalesOrderGetPayload<{ select: typeof fulfilmentOrderSelect }>;

function toFulfilmentView(row: FulfilmentOrderRow): CrmFulfilmentOrderView {
    return {
        id: row.id,
        orderNumber: row.orderNumber,
        orderReference: salesOrderReference(row.orderNumber),
        status: row.status,
        statusChangedAt: row.statusChangedAt,
        confirmedAt: row.confirmedAt,
        customerReference: row.customerReference,
        shopReference: row.shopReference,
        buyerName: buyerOf(row.revision.buyerJson).name,
        lineCount: row.lineCount,
        createdAt: row.createdAt,
    };
}

const CONFIRMED = CRM_CONFIRMED_ORDER_STATUSES as readonly CrmSalesOrderStatus[];

async function readFulfilmentOrder(db: PrismaTx, ctx: RequestContext, orderId: string): Promise<FulfilmentOrderRow> {
    if (!isRecordId(orderId)) throw notFound('Sales order not found.', { reason: 'CRM_ORDER_NOT_FOUND' });
    const row = await db.crmSalesOrder.findFirst({
        where: { tenantId: ctx.tenantId, id: orderId, status: { in: [...CONFIRMED] } },
        select: fulfilmentOrderSelect,
    });
    if (!row) throw notFound('Sales order not found.', { reason: 'CRM_ORDER_NOT_FOUND' });
    return row;
}

function parseCursor(cursor: string | null | undefined): { createdAt: Date; id: string } | null {
    if (!cursor) return null;
    const [at, id] = cursor.split('_');
    const when = at ? new Date(Number(at)) : null;
    if (!when || Number.isNaN(when.getTime()) || !isRecordId(id)) {
        throw badRequest('That is not a page cursor.', { reason: 'CRM_CURSOR_INVALID', field: 'cursor' });
    }
    return { createdAt: when, id };
}

export interface CrmFulfilmentOrderListInput {
    status?: string | null;
    cursor?: string | null;
    limit?: number;
}

/** Confirmed orders, newest first, as fulfilment reads them. */
export async function listCrmFulfilmentOrders(ctx: RequestContext, input: CrmFulfilmentOrderListInput = {}): Promise<CrmFulfilmentOrderPage> {
    await assertCrmFulfilment(ctx, 'CrmSalesOrder');
    const status = input.status ?? null;
    if (status !== null && !(CONFIRMED as readonly string[]).includes(status)) {
        throw badRequest('That is not the status of a confirmed order.', { reason: 'CRM_ORDER_STATUS', field: 'status' });
    }
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), CRM_FULFILMENT_PAGE_MAX);
    const after = parseCursor(input.cursor);
    return runInTenantContext(crmFulfilmentDbContext(ctx), async (db) => {
        const rows = await db.crmSalesOrder.findMany({
            where: {
                tenantId: ctx.tenantId,
                status: status ? (status as CrmSalesOrderStatus) : { in: [...CONFIRMED] },
                ...(after
                    ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] }
                    : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: limit + 1,
            select: fulfilmentOrderSelect,
        });
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        return {
            items: page.map(toFulfilmentView),
            nextCursor: rows.length > limit && last ? `${last.createdAt.getTime()}_${last.id}` : null,
        };
    });
}

async function fulfilmentDetailInTx(db: PrismaTx, ctx: RequestContext, order: FulfilmentOrderRow): Promise<CrmFulfilmentOrderDetail> {
    const [lines, deliveryNotes, templates] = await Promise.all([
        db.crmSalesOrderLine.findMany({
            where: { tenantId: ctx.tenantId, orderId: order.id },
            orderBy: { position: 'asc' },
            take: 100,
            select: { position: true, lineLabel: true, unitLabel: true, quantity: true },
        }),
        readOrderDeliveryNotesInTx(db, ctx.tenantId, order.id),
        templateChoicesInTx(db, ctx.tenantId),
    ]);
    const fulfilment = await readOrderFulfilmentInTx(db, ctx.tenantId, order.id, lines);
    const noted = new Set(deliveryNotes.map((n) => n.movementId));
    return {
        order: toFulfilmentView(order),
        defaultDeliverToAddress: buyerOf(order.revision.buyerJson).billingAddress,
        lines: lines.map((l) => ({ ...l })),
        fulfilment,
        deliveryNotes,
        templates,
        issuableMovementIds: fulfilment.movements
            .filter((m) => m.kind === 'DELIVERY' && m.state === 'APPLIED' && !noted.has(m.id))
            .map((m) => m.id),
    };
}

/** One confirmed order as fulfilment reads it. */
export async function getCrmFulfilmentOrder(ctx: RequestContext, orderId: string): Promise<CrmFulfilmentOrderDetail> {
    await assertCrmFulfilment(ctx, 'CrmSalesOrder', orderId);
    return runInTenantContext(crmFulfilmentDbContext(ctx), async (db) => fulfilmentDetailInTx(db, ctx, await readFulfilmentOrder(db, ctx, orderId)));
}

// ─── Building a note ────────────────────────────────────────────────────────

export interface CrmDeliveryNoteDraftInput {
    templateId: string;
    /** The template version the person filled in: its latest when they read it. */
    templateVersion: number;
    locale: string;
    /** Where it went; the buyer's billing address when left out. */
    deliverToAddress?: string | null;
    fieldValues?: unknown;
}

export interface IssueCrmDeliveryNoteInput extends CrmDeliveryNoteDraftInput {
    commandId: string;
}

const movementSelect = {
    id: true,
    kind: true,
    state: true,
    orderId: true,
    occurredAt: true,
    deliveryReference: true,
    lines: {
        orderBy: { position: 'asc' },
        take: 100,
        select: { position: true, quantity: true, unitCode: true, externalItemId: true, warehouseCode: true, lotCode: true, orderLinePosition: true },
    },
} as const;

type MovementRow = Prisma.CrmStockMovementGetPayload<{ select: typeof movementSelect }>;

interface NotePlan {
    movement: MovementRow;
    order: FulfilmentOrderRow;
    templateId: string;
    version: TemplateVersionRow;
    content: DeliveryNoteContent;
    contentHash: string;
    deliverToAddress: string;
    fieldValuesText: string;
}

/**
 * A person's field values with every text value sanitised as plain text
 * before it is checked against the template, so the stored and printed text
 * is never markup. Anything that is not an object is passed on for the
 * template's own check to refuse.
 */
function sanitizedFieldValues(input: unknown): unknown {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) return input;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
        out[key] = typeof value === 'string' ? sanitizePlainText(value) : value;
    }
    return out;
}

function addressField(value: string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const text = oneLine(sanitizePlainText(String(value)));
    if (text === '') return null;
    if (text.length > DELIVERY_ADDRESS_MAX) {
        throw badRequest('The text is too long.', { reason: 'CRM_TEXT_TOO_LONG', field: 'deliverToAddress', max: DELIVERY_ADDRESS_MAX });
    }
    return text;
}

function partyOfBuyer(buyer: ReturnType<typeof buyerOf>): DeliveryNoteParty {
    const details: DeliveryNoteParty['details'] = [];
    for (const id of buyer.identifiers) {
        if (!id.value) continue;
        details.push({ kind: id.kind === 'VAT_NUMBER' ? 'VAT_NUMBER' : 'COMPANY_NUMBER', value: id.value });
    }
    return { name: buyer.name, details };
}

async function readNoteMovement(db: PrismaTx, ctx: RequestContext, movementId: string): Promise<MovementRow> {
    if (!isRecordId(movementId)) throw notFound('Delivery not found.', { reason: 'CRM_STOCK_MOVEMENT_NOT_FOUND' });
    const movement = await db.crmStockMovement.findFirst({ where: { tenantId: ctx.tenantId, id: movementId }, select: movementSelect });
    if (!movement || !movement.orderId) throw notFound('Delivery not found.', { reason: 'CRM_STOCK_MOVEMENT_NOT_FOUND' });
    if (movement.kind !== 'DELIVERY' || movement.state !== 'APPLIED') {
        throw new ConflictError('A delivery note is issued only for a delivery read onto its order.', { reason: 'CRM_DELIVERY_NOTE_NOT_A_DELIVERY' });
    }
    return movement;
}

/** Everything a note prints, checked against the rows as they stand. */
async function planNoteInTx(db: PrismaTx, ctx: RequestContext, movementId: string, input: CrmDeliveryNoteDraftInput, noteNumber: number | null): Promise<NotePlan> {
    const locale = parseQuoteDocumentLocale(input.locale);
    if (!Number.isInteger(input.templateVersion) || input.templateVersion < 1) {
        throw badRequest('Name the template version you filled in.', { reason: 'CRM_VERSION_INVALID', field: 'templateVersion' });
    }
    const typedAddress = addressField(input.deliverToAddress);
    const movement = await readNoteMovement(db, ctx, movementId);
    const order = await readFulfilmentOrder(db, ctx, movement.orderId as string);

    if (!isRecordId(input.templateId)) throw notFound('Delivery-note template not found.', { reason: 'CRM_DELIVERY_TEMPLATE_NOT_FOUND' });
    const template = await db.crmDeliveryNoteTemplate.findFirst({
        where: { tenantId: ctx.tenantId, id: input.templateId },
        select: { id: true, templateLabel: true, latestVersion: true, retiredAt: true },
    });
    if (!template) throw notFound('Delivery-note template not found.', { reason: 'CRM_DELIVERY_TEMPLATE_NOT_FOUND' });
    if (template.retiredAt) {
        throw new ConflictError('This template is retired; choose another.', { reason: 'CRM_DELIVERY_TEMPLATE_RETIRED' });
    }
    if (template.latestVersion !== input.templateVersion) {
        throw new ConflictError('The template changed since you read it; read it again and fill it in.', {
            reason: 'CRM_DELIVERY_TEMPLATE_CHANGED',
            latestVersion: template.latestVersion,
        });
    }
    const version = await readTemplateVersion(db, ctx.tenantId, template.id, template.latestVersion);
    const templateContent = templateContentOf(template.templateLabel, version);

    const values = parseFieldValues(templateContent.fields, sanitizedFieldValues(input.fieldValues));
    if (!values.ok) throw badRequest(values.problem.message, { reason: values.problem.reason, field: values.problem.field });

    const buyer = buyerOf(order.revision.buyerJson);
    const deliverToAddress = typedAddress ?? (buyer.billingAddress ? addressField(buyer.billingAddress) : null);
    if (!deliverToAddress) {
        throw badRequest('Say where the goods were delivered.', { reason: 'CRM_DELIVERY_ADDRESS_REQUIRED', field: 'deliverToAddress' });
    }

    const orderLines = await db.crmSalesOrderLine.findMany({
        where: { tenantId: ctx.tenantId, orderId: order.id },
        take: 100,
        select: { position: true, lineLabel: true, unitLabel: true },
    });
    const byPosition = new Map(orderLines.map((l) => [l.position, l]));
    const lines: DeliveryNoteLine[] = movement.lines.map((l) => {
        const orderLine = l.orderLinePosition !== null ? byPosition.get(l.orderLinePosition) : undefined;
        return {
            position: l.position,
            description: orderLine?.lineLabel ?? l.externalItemId,
            quantity: l.quantity,
            unit: orderLine?.unitLabel ?? l.unitCode,
            warehouseCode: l.warehouseCode,
            lotCode: l.lotCode,
        };
    });

    const content: DeliveryNoteContent = {
        layout: DELIVERY_NOTE_LAYOUT,
        locale,
        noteNumber,
        orderNumber: order.orderNumber,
        customerReference: order.customerReference,
        shopReference: order.shopReference,
        deliveryReference: movement.deliveryReference,
        deliveredOn: deliveryDayOf(movement.occurredAt),
        seller: partyOfSeller(sellerOf(order.revision.sellerJson)),
        buyer: partyOfBuyer(buyer),
        deliverToAddress,
        lines,
        template: templateContent,
        values: values.value,
    };
    return {
        movement,
        order,
        templateId: template.id,
        version,
        content,
        contentHash: sha256Hex(canonicalDeliveryNoteContent(content)),
        deliverToAddress,
        fieldValuesText: canonicalFieldValues(templateContent.fields, values.value),
    };
}

export interface CrmDeliveryNotePreviewFile {
    bytes: Buffer;
    fileName: string;
    draft: true;
}

/** The note a delivery would get, as a DRAFT: unnumbered, watermarked, not stored. */
export async function previewCrmDeliveryNote(ctx: RequestContext, movementId: string, input: CrmDeliveryNoteDraftInput): Promise<CrmDeliveryNotePreviewFile> {
    await assertCrmFulfilment(ctx, 'CrmStockMovement', movementId);
    const plan = await runInTenantContext(crmFulfilmentDbContext(ctx), (db) => planNoteInTx(db, ctx, movementId, input, null));
    const bytes = await renderDeliveryNoteDocument({ content: plan.content, contentHash: plan.contentHash, issuedAt: new Date(), draft: true });
    return { bytes, fileName: `${salesOrderReference(plan.order.orderNumber)}-delivery-${plan.content.locale}-draft.pdf`, draft: true };
}

// ─── Issuing a note ─────────────────────────────────────────────────────────

export interface CrmDeliveryNoteIssueResult {
    note: CrmDeliveryNoteView;
    replayed: boolean;
}

function noteFingerprint(ctx: RequestContext, movementId: string, input: IssueCrmDeliveryNoteInput): string {
    return sha256Of({
        userId: ctx.userId,
        movementId,
        templateId: input.templateId,
        templateVersion: input.templateVersion,
        locale: String(input.locale ?? '').trim().toLowerCase(),
        deliverToAddress: addressField(input.deliverToAddress),
        fieldValues: input.fieldValues ?? {},
    });
}

/** The command's earlier note, replayed for the same input, or a 409. */
async function replayOf(db: PrismaTx, ctx: RequestContext, commandId: string, fingerprint: string): Promise<CrmDeliveryNoteView | null> {
    const prior = await db.crmDeliveryNote.findFirst({
        where: { tenantId: ctx.tenantId, commandId },
        select: { ...deliveryNoteSelect, commandFingerprint: true },
    });
    if (!prior) return null;
    if (prior.commandFingerprint !== fingerprint) {
        throw new ConflictError('That command id was used for another delivery note.', { reason: 'CRM_DELIVERY_NOTE_COMMAND_REUSED' });
    }
    return toDeliveryNoteView(prior);
}

async function assertMovementUnnoted(db: PrismaTx, ctx: RequestContext, movementId: string): Promise<void> {
    const existing = await db.crmDeliveryNote.findFirst({ where: { tenantId: ctx.tenantId, movementId }, select: { id: true, noteNumber: true } });
    if (existing) {
        throw new ConflictError('This delivery has its delivery note already.', {
            reason: 'CRM_DELIVERY_NOTE_EXISTS',
            noteId: existing.id,
            noteReference: deliveryNoteRef(existing.noteNumber),
        });
    }
}

async function nextNoteNumber(db: PrismaTx, tenantId: string): Promise<number> {
    const max = await db.crmDeliveryNote.aggregate({ where: { tenantId }, _max: { noteNumber: true } });
    return (max._max.noteNumber ?? 0) + 1;
}

async function lockNotes(db: PrismaTx, tenantId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-delivery-note:${tenantId}`);
}

function assertCommandId(value: string | null | undefined): void {
    if (!CRM_COMMAND_KEY.test(value ?? '')) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
}

/**
 * Issue the delivery note of one delivery. Answers the note, or the first
 * answer again for a command already applied.
 */
export async function issueCrmDeliveryNote(ctx: RequestContext, movementId: string, input: IssueCrmDeliveryNoteInput): Promise<CrmDeliveryNoteIssueResult> {
    await assertCrmFulfilment(ctx, 'CrmStockMovement', movementId);
    assertCommandId(input.commandId);
    const fingerprint = noteFingerprint(ctx, movementId, input);
    const issuedAt = new Date();
    const storage = getStorageProvider();

    for (let attempt = 0; attempt < CRM_DELIVERY_NOTE_ISSUE_ATTEMPTS; attempt++) { // guardrail-allow: n+1 — a bounded retry when another note took the number, not a per-row read
        const planned = await runInTenantContext(crmFulfilmentDbContext(ctx), async (db) => {
            const replay = await replayOf(db, ctx, input.commandId, fingerprint);
            if (replay) return { kind: 'replay', replay } as const;
            await assertMovementUnnoted(db, ctx, movementId);
            return { kind: 'plan', plan: await planNoteInTx(db, ctx, movementId, input, await nextNoteNumber(db, ctx.tenantId)) } as const;
        });
        if (planned.kind === 'replay') return { note: planned.replay, replayed: true };
        const plan = planned.plan;
        const noteNumber = plan.content.noteNumber as number;

        const bytes = await renderDeliveryNoteDocument({ content: plan.content, contentHash: plan.contentHash, issuedAt, draft: false });
        const sha256 = sha256Hex(bytes);
        const fileName = `${deliveryNoteRef(noteNumber)}-${plan.content.locale}.pdf`;
        const pathKey = buildTenantObjectKey(ctx.tenantId, 'reports', fileName);
        const { Readable: NodeReadable } = await import('node:stream');
        const written = await storage.write(pathKey, NodeReadable.from(bytes), { mimeType: 'application/pdf' });
        if (written.sha256 !== sha256 || written.sizeBytes !== bytes.length) {
            throw new ConflictError('The delivery note was not stored intact.', { reason: 'CRM_DELIVERY_NOTE_ALTERED' });
        }

        try {
            const committed = await runInTenantContext(crmFulfilmentDbContext(ctx), async (db) => {
                await lockNotes(db, ctx.tenantId);
                const replay = await replayOf(db, ctx, input.commandId, fingerprint);
                if (replay) return { note: replay, replayed: true } as const;
                await assertMovementUnnoted(db, ctx, movementId);
                // FOR SHARE: a retirement or a new version takes the template's
                // row lock, so it either committed before this read (and the
                // read sees it) or waits for this note to commit. A plain read
                // let a retirement land between the check and the insert, and
                // the insert's trigger then refused it as a raw database error
                // rather than this 409 (the merge queue of #6610 caught it).
                const [template] = await db.$queryRaw<Array<{ latestVersion: number; retiredAt: Date | null }>>`
                    SELECT "latestVersion", "retiredAt" FROM "CrmDeliveryNoteTemplate"
                    WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${plan.templateId}
                    FOR SHARE`;
                if (!template || template.retiredAt) {
                    throw new ConflictError('This template is retired; choose another.', { reason: 'CRM_DELIVERY_TEMPLATE_RETIRED' });
                }
                if (template.latestVersion !== plan.version.versionNumber) {
                    throw new ConflictError('The template changed since you read it; read it again and fill it in.', {
                        reason: 'CRM_DELIVERY_TEMPLATE_CHANGED',
                        latestVersion: template.latestVersion,
                    });
                }
                if ((await nextNoteNumber(db, ctx.tenantId)) !== noteNumber) return null;
                const file = await db.fileRecord.create({
                    data: {
                        tenantId: ctx.tenantId,
                        pathKey,
                        originalName: fileName,
                        mimeType: 'application/pdf',
                        sizeBytes: bytes.length,
                        sha256,
                        status: 'STORED',
                        uploadedByUserId: ctx.userId,
                        storedAt: new Date(),
                        storageProvider: storage.name,
                        domain: 'reports',
                        scanStatus: 'SKIPPED',
                    },
                    select: { id: true },
                });
                const note = await db.crmDeliveryNote.create({
                    data: {
                        tenantId: ctx.tenantId,
                        noteNumber,
                        orderId: plan.order.id,
                        movementId: plan.movement.id,
                        templateId: plan.templateId,
                        templateVersionId: plan.version.id,
                        locale: LOCALE_OF[plan.content.locale],
                        deliveredAt: plan.movement.occurredAt,
                        deliverToAddress: plan.deliverToAddress,
                        deliveryFieldValues: plan.fieldValuesText,
                        contentHash: plan.contentHash,
                        fileRecordId: file.id,
                        sha256,
                        sizeBytes: bytes.length,
                        issuedByUserId: ctx.userId as string,
                        issuedAt,
                        commandId: input.commandId,
                        commandFingerprint: fingerprint,
                    },
                    select: deliveryNoteSelect,
                });
                await appendTimeline(db, ctx, {
                    kind: 'ORDER_DELIVERY_NOTE_ISSUED',
                    accountId: plan.order.accountId,
                    data: {
                        orderId: plan.order.id,
                        orderNumber: plan.order.orderNumber,
                        orderReference: salesOrderReference(plan.order.orderNumber),
                        noteId: note.id,
                        noteReference: deliveryNoteRef(noteNumber),
                        movementId: plan.movement.id,
                        contentHash: plan.contentHash,
                        sha256,
                    },
                });
                await logEvent(db, ctx, {
                    action: 'CRM_DELIVERY_NOTE_ISSUED',
                    entityType: 'CrmDeliveryNote',
                    entityId: note.id,
                    details: 'Delivery note issued',
                    detailsJson: {
                        category: 'custom',
                        event: 'crm_delivery_note_issued',
                        noteNumber,
                        orderId: plan.order.id,
                        movementId: plan.movement.id,
                        templateId: plan.templateId,
                        templateVersionId: plan.version.id,
                        locale: plan.content.locale,
                        contentHash: plan.contentHash,
                        sha256,
                        sizeBytes: bytes.length,
                    },
                });
                return { note: toDeliveryNoteView(note), replayed: false } as const;
            });
            if (committed) return committed;
        } catch (err) {
            if (!isUniqueViolation(err)) throw err;
        }
    }
    throw new ConflictError('Other delivery notes were being issued at the same time; try again.', { reason: 'CRM_DELIVERY_NOTE_BUSY' });
}

// ─── Reading a stored note ──────────────────────────────────────────────────

export interface CrmDeliveryNoteFile {
    bytes: Buffer;
    fileName: string;
    note: CrmDeliveryNoteView;
}

/**
 * A stored note's PDF, after checking the bytes against the note and its
 * file record. Fulfilment reads any; anybody else reads one under `crm.view`
 * where they see its order.
 */
export async function getCrmDeliveryNoteDocument(ctx: RequestContext, noteId: string): Promise<CrmDeliveryNoteFile> {
    const fulfilment = isCrmFulfilmentWorker(ctx);
    if (!fulfilment) await assertCrm(ctx, 'view', 'CrmDeliveryNote', noteId);
    else await assertCrmFulfilment(ctx, 'CrmDeliveryNote', noteId);
    if (!isRecordId(noteId)) throw notFound('Delivery note not found.', { reason: 'CRM_DELIVERY_NOTE_NOT_FOUND' });
    const row = await runInTenantContext(crmFulfilmentDbContext(ctx), async (db) => {
        const note = await db.crmDeliveryNote.findFirst({
            where: { tenantId: ctx.tenantId, id: noteId },
            select: { ...deliveryNoteSelect, fileRecord: { select: { pathKey: true, sha256: true, scanStatus: true, storageProvider: true } } },
        });
        if (!note) throw notFound('Delivery note not found.', { reason: 'CRM_DELIVERY_NOTE_NOT_FOUND' });
        if (!fulfilment) {
            // An order out of the caller's sight hides its notes: the same 404 as no note.
            try {
                await readVisibleOrder(db, ctx, note.orderId);
            } catch (err) {
                if (err instanceof NotFoundError) throw notFound('Delivery note not found.', { reason: 'CRM_DELIVERY_NOTE_NOT_FOUND' });
                throw err;
            }
        }
        return note;
    });
    if (!isDownloadAllowed(row.fileRecord.scanStatus)) throw forbidden(getBlockedReason(row.fileRecord.scanStatus));
    if (row.fileRecord.sha256 !== row.sha256) {
        throw new ConflictError('The stored delivery note does not check out.', { reason: 'CRM_DELIVERY_NOTE_ALTERED' });
    }
    const provider = getProviderByName(row.fileRecord.storageProvider as StorageProviderType);
    const bytes = await readStoredBytes(provider.readStream(row.fileRecord.pathKey)).catch((err: unknown) => {
        if (err instanceof ConflictError) throw new ConflictError('The stored delivery note does not check out.', { reason: 'CRM_DELIVERY_NOTE_ALTERED' });
        throw err;
    });
    if (bytes.length !== row.sizeBytes || sha256Hex(bytes) !== row.sha256) {
        throw new ConflictError('The stored delivery note does not check out.', { reason: 'CRM_DELIVERY_NOTE_ALTERED' });
    }
    const note = toDeliveryNoteView(row);
    return { bytes, fileName: `${note.noteReference}-${note.locale}.pdf`, note };
}
