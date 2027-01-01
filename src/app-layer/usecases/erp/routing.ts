/**
 * ERP issuer routing (Inflect Business P14.3): route once.
 *
 * A book's issuer authority is a timeline of revisions, each naming who
 * issues its sales documents from a cutover day on: the external handoff
 * (CRM's invoice handoff or external books) or ERP itself. A revision is
 * written once; a new one starts after every earlier one, never inside a
 * closed period and never on or before a day that already has a routed
 * source, so two issuers are never in force on one day.
 *
 * A source revision (a native order, a manual entry, or a CRM invoice
 * request accepted by value through `crm-invoice-request/1`) is bound once
 * to the route in force on its day, with the hash of what ERP received. The
 * same revision, or the same event id, replays the first binding with its
 * original issuer, so one approved revision yields at most one document
 * whatever the route. A late prior-period entry, a correction across the
 * cutover and an unresolved external result wait for review by somebody
 * other than who bound them.
 *
 * A preview journal is computed, never posted, and is offered before any
 * cutover exists. Nothing here issues a document or contacts a provider.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, EURO_CHANGEOVER_DATE, isCalendarDay, periodOfDay } from '@/lib/erp/books';
import { ERP_VAT_GROUNDS, lineDetailProblem, needsEurRate, type ErpVatGround } from '@/lib/erp/pricing';
import {
    contractFor,
    correctsExternalDocument,
    ERP_SOURCE_MAX_LINES,
    ERP_VAT_RATES_BP,
    holdFor,
    previewSaleJournal,
    priceSale,
    routeInForce,
    sourceContentHash,
    takesReferenceAfterReview,
    type ErpIssuerCode,
    type ErpSourceKindCode,
    type SaleLine,
} from '@/lib/erp/routing';
import { ERP_ROUTING_INTAKE_ACTIVE } from '@/lib/erp/routing-brake';
import { readPolicyInForceInTx } from './books';
import { correctionNeedsSecondApproverInTx } from './correction-approval';
import { isErpRehearsalInTx } from './cutover/authority';
import { appendErpAuthorityChangedInTx } from './cutover/events';
import { journalTriggerReason } from './journals';
import { assertErp, assertErpPerson, erpStaleVersion, isErpRecordId } from './policy';
import { lockErpBook } from './book-lock';

const SOURCE_REF = /^[A-Za-z0-9._:-]{1,64}$/;
const EVENT_ID = /^[A-Za-z0-9._:-]{8,100}$/;
const EXTERNAL_REF = /^[A-Za-z\u0400-\u04FF0-9 ._:/#№-]{1,120}$/u;
const MAX_LINE_MINOR = 1_000_000_000;
const MAX_GROSS_MINOR = 2_000_000_000;

export const ERP_ISSUERS = ['EXTERNAL_HANDOFF', 'NATIVE_ERP'] as const;
export const ERP_SOURCE_KINDS = ['NATIVE_ORDER', 'MANUAL_ENTRY', 'CRM_INVOICE_REQUEST'] as const;
export const ERP_ROUTING_REVIEW_CODES = ['CONFIRMED', 'VOIDED'] as const;

const routeSelect = {
    id: true, bookId: true, revision: true, issuer: true, effectiveFrom: true, createdByUserId: true, createdAt: true,
} satisfies Prisma.ErpIssuerRouteSelect;

const bindingSelect = {
    id: true, bookId: true, routeId: true, issuer: true, sourceKind: true, sourceRef: true, sourceRevision: true,
    sourceHash: true, contractVersion: true, eventId: true, documentDay: true, currency: true, grossMinor: true,
    status: true, holdCode: true, externalDocumentRef: true, firstApprovedByUserId: true, firstApprovedAt: true, reviewCode: true, reviewedByUserId: true, reviewedAt: true,
    boundByUserId: true, version: true, createdAt: true,
} satisfies Prisma.ErpRoutedSourceSelect;

type RouteRow = Prisma.ErpIssuerRouteGetPayload<{ select: typeof routeSelect }>;
type BindingRow = Prisma.ErpRoutedSourceGetPayload<{ select: typeof bindingSelect }>;

function routeView(r: RouteRow) {
    return { ...r, effectiveFrom: dateAsDay(r.effectiveFrom) };
}

function bindingView(b: BindingRow) {
    return { ...b, documentDay: dateAsDay(b.documentDay) };
}

async function readBookOrThrow(db: PrismaTx, ctx: RequestContext, bookId: string) {
    if (!isErpRecordId(bookId)) throw notFound('Book not found.');
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { id: true, status: true } });
    if (!book) throw notFound('Book not found.');
    return book;
}

async function readRoutes(db: PrismaTx, ctx: RequestContext, bookId: string) {
    const rows = await db.erpIssuerRoute.findMany({
        where: { tenantId: ctx.tenantId, bookId }, orderBy: { revision: 'asc' }, take: 500, select: routeSelect,
    });
    return rows.map(routeView);
}

export function cleanLines(value: unknown): SaleLine[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > ERP_SOURCE_MAX_LINES) {
        throw badRequest('A source carries 1 to 200 lines.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    }
    return value.map((l) => {
        const line = (l ?? {}) as Record<string, unknown>;
        const label = typeof line.label === 'string' ? sanitizePlainText(line.label).trim().slice(0, 200) : '';
        if (!Number.isInteger(line.netMinor) || Math.abs(line.netMinor as number) > MAX_LINE_MINOR) {
            throw badRequest('A line amount is a whole number of minor units.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
        }
        if (!(ERP_VAT_RATES_BP as readonly number[]).includes(line.vatRateBp as number)) {
            throw badRequest('A VAT rate is 20 %, 9 % or 0 %, in basis points.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
        }
        return { label, netMinor: line.netMinor as number, vatRateBp: line.vatRateBp as number, ...cleanDetails(line) };
    });
}

/** What the VAT Act also asks of a line, when it states any of it: all of it, and it has to come to the line's own net. */
function cleanDetails(line: Record<string, unknown>): Partial<SaleLine> {
    const { quantity, unit, unitPrice, discountBp, ground } = line;
    if ([quantity, unit, unitPrice, discountBp, ground].every((v) => v === undefined || v === null)) return {};
    if (ground !== undefined && ground !== null && !(ERP_VAT_GROUNDS as readonly unknown[]).includes(ground)) {
        throw badRequest('The ground for charging no VAT is one of the listed ones.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    }
    const details = {
        quantity: typeof quantity === 'string' ? quantity.trim() : '', unit: typeof unit === 'string' ? sanitizePlainText(unit).trim() : '',
        unitPrice: typeof unitPrice === 'string' ? unitPrice.trim() : '', ...(discountBp ? { discountBp: discountBp as number } : {}),
        ...(ground ? { ground: ground as ErpVatGround } : {}),
    };
    const problem = lineDetailProblem({ label: '-', netMinor: line.netMinor as number, vatRateBp: line.vatRateBp as number, ...details });
    if (problem) {
        throw badRequest('A line states its quantity, unit and unit price, they come to its amount, and a line with no VAT says why.', {
            reason: 'ERP_LINE_DETAILS', field: 'lines', problem,
        });
    }
    return details;
}

/** New bindings stop while the brake is off; results, reviews, authority revisions and reads go on. */
function assertIntakeActive() {
    if (!ERP_ROUTING_INTAKE_ACTIVE) {
        throw new ConflictError('ERP routing is paused while in-flight sources are reconciled.', { reason: 'ERP_ROUTING_PAUSED' });
    }
}

function currencyOfDay(day: string): 'BGN' | 'EUR' {
    return day < EURO_CHANGEOVER_DATE ? 'BGN' : 'EUR';
}

// ─── The issuer authority ─────────────────────────────────────────────────

/**
 * Add the next revision of a book's issuer authority. It starts after every
 * earlier revision, never inside a closed period and never on or before a
 * day that already has a routed source. The same issuer on the same day as
 * the latest revision replays it.
 */
export async function createErpIssuerRoute(
    ctx: RequestContext,
    bookId: string,
    input: { issuer: ErpIssuerCode; effectiveFrom: string },
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpIssuerRoute', bookId);
    if (!(ERP_ISSUERS as readonly string[]).includes(input.issuer)) throw badRequest('Unknown issuer.', { reason: 'ERP_FIELD_INVALID', field: 'issuer' });
    if (!isCalendarDay(input.effectiveFrom)) throw badRequest('The cutover day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'effectiveFrom' });
    return runInTenantContext(ctx, (db) => addErpIssuerRouteInTx(db, ctx, bookId, input));
}

/** The same in the caller's transaction, with its checks and its lock on the book. A cutover (P27.3) starts and ends ERP's own issuing with it. */
export async function addErpIssuerRouteInTx(db: PrismaTx, ctx: RequestContext, bookId: string, input: { issuer: ErpIssuerCode; effectiveFrom: string }) {
    const book = await readBookOrThrow(db, ctx, bookId);
    if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
    await lockErpBook(db, bookId);
    const routes = await readRoutes(db, ctx, bookId);
    const last = routes[routes.length - 1];
    if (last && last.effectiveFrom === input.effectiveFrom && last.issuer === input.issuer) return { ...last, replayed: true };
    if (last && input.effectiveFrom <= last.effectiveFrom) {
        throw new ConflictError('A new authority starts after every earlier one.', { reason: 'ERP_ROUTE_OVERLAP', latest: last });
    }
    if (last && last.issuer === input.issuer) {
        throw new ConflictError('This issuer is already in force; a new authority names another issuer.', { reason: 'ERP_ROUTE_UNCHANGED' });
    }
    const closed = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId, status: 'CLOSED', endsOn: { gte: dayAsDate(input.effectiveFrom) } }, select: { id: true },
    });
    if (closed) throw new ConflictError('An authority never takes effect inside a closed period.', { reason: 'ERP_ROUTE_IN_CLOSED_PERIOD' });
    const routed = await db.erpRoutedSource.findFirst({
        where: { tenantId: ctx.tenantId, bookId, documentDay: { gte: dayAsDate(input.effectiveFrom) } }, select: { id: true },
    });
    if (routed) {
        throw new ConflictError('An authority starts after every day already routed.', { reason: 'ERP_ROUTE_BEHIND_BOUND_SOURCES' });
    }
    const route = await db.erpIssuerRoute.create({
        data: {
            tenantId: ctx.tenantId, bookId, revision: (last?.revision ?? 0) + 1, issuer: input.issuer,
            effectiveFrom: dayAsDate(input.effectiveFrom), createdByUserId: ctx.userId as string,
        },
        select: routeSelect,
    }).catch((err: unknown) => {
        if (journalTriggerReason(err) !== 'ERP_ROUTE_NEEDS_CUTOVER') throw err;
        throw new ConflictError('ERP issues sales documents only from the day its cutover gives it. Finish the cutover first.', { reason: 'ERP_ROUTE_NEEDS_CUTOVER' });
    });
    await logEvent(db, ctx, {
        action: 'ERP_ROUTE_ADDED', entityType: 'ErpIssuerRoute', entityId: route.id,
        detailsJson: { category: 'custom', event: 'erp_route_added', bookId, revision: route.revision, issuer: route.issuer, effectiveFrom: input.effectiveFrom },
    });
    await appendErpAuthorityChangedInTx(db, ctx, { routeId: route.id });
    return { ...routeView(route), replayed: false };
}

/** A book's issuer authority timeline and the revision in force on a day. */
export async function getErpRouting(ctx: RequestContext, bookId: string, today: string = new Date().toISOString().slice(0, 10)) {
    await assertErp(ctx, 'view', 'ErpIssuerRoute', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readBookOrThrow(db, ctx, bookId);
        const routes = await readRoutes(db, ctx, bookId);
        return { routes, routeInForce: routeInForce(routes, today)?.id ?? null };
    });
}

// ─── Binding sources ──────────────────────────────────────────────────────

export interface ErpSourceInput {
    bookId: string;
    eventId: string;
    sourceKind: ErpSourceKindCode;
    sourceRef: string;
    sourceRevision: number;
    contractVersion: string;
    documentDay: string;
    currency: string;
    lines: SaleLine[];
}

/**
 * Bind one approved source revision to the route in force on its day. The
 * same revision, or the same event id with the same content, replays the
 * first binding and its issuer, whenever it arrives.
 */
export async function bindErpSource(ctx: RequestContext, input: ErpSourceInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpRoutedSource', input.bookId);
    return runInTenantContext(ctx, (db) => bindErpSourceInTx(db, ctx, input));
}

/** `bindErpSource` inside the caller's transaction. The caller has asked who may. */
export async function bindErpSourceInTx(db: PrismaTx, ctx: RequestContext, input: ErpSourceInput) {
    assertIntakeActive();
    if (!(ERP_SOURCE_KINDS as readonly string[]).includes(input.sourceKind)) throw badRequest('Unknown source kind.', { reason: 'ERP_FIELD_INVALID', field: 'sourceKind' });
    if (typeof input.sourceRef !== 'string' || !SOURCE_REF.test(input.sourceRef)) {
        throw badRequest('A source reference is 1 to 64 letters, digits or ._:-.', { reason: 'ERP_FIELD_INVALID', field: 'sourceRef' });
    }
    if (typeof input.eventId !== 'string' || !EVENT_ID.test(input.eventId)) {
        throw badRequest('An event id is 8 to 100 letters, digits or ._:-.', { reason: 'ERP_FIELD_INVALID', field: 'eventId' });
    }
    if (!Number.isInteger(input.sourceRevision) || input.sourceRevision < 1) {
        throw badRequest('A source revision is a whole number from 1.', { reason: 'ERP_FIELD_INVALID', field: 'sourceRevision' });
    }
    if (input.contractVersion !== contractFor(input.sourceKind)) {
        throw badRequest('This source kind arrives through another contract version.', { reason: 'ERP_CONTRACT_UNSUPPORTED', field: 'contractVersion' });
    }
    if (!isCalendarDay(input.documentDay)) throw badRequest('The document day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'documentDay' });
    // Another currency is stated at a rate per euro when the invoice is issued, so from 2026 on.
    const tender = currencyOfDay(input.documentDay);
    const foreign = tender === 'EUR' && /^[A-Z]{3}$/.test(input.currency) && needsEurRate(input.currency);
    if (input.currency !== tender && !foreign) {
        throw badRequest('The currency is the euro or, before 2026, the lev. From 2026 a source may also be in another currency, which is never the lev.', { reason: 'ERP_SOURCE_CURRENCY', field: 'currency' });
    }
    const lines = cleanLines(input.lines);
    const priced = priceSale(lines);
    if (Math.abs(priced.grossMinor) > MAX_GROSS_MINOR) throw badRequest('The source total is out of range.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    const sourceHash = sourceContentHash({ ...input, lines });
    const same = (b: BindingRow) =>
        b.sourceKind === input.sourceKind && b.sourceRef === input.sourceRef && b.sourceRevision === input.sourceRevision && b.sourceHash === sourceHash;

    const book = await readBookOrThrow(db, ctx, input.bookId);
    await lockErpBook(db, input.bookId);
    const byEvent = await db.erpRoutedSource.findFirst({ where: { tenantId: ctx.tenantId, eventId: input.eventId }, select: bindingSelect });
    if (byEvent) {
        if (same(byEvent)) return { ...bindingView(byEvent), replayed: true };
        throw new ConflictError('This event id was used for another source.', { reason: 'ERP_EVENT_REUSED' });
    }
    const prior = await db.erpRoutedSource.findMany({
        where: { tenantId: ctx.tenantId, sourceKind: input.sourceKind, sourceRef: input.sourceRef },
        orderBy: { sourceRevision: 'desc' }, take: 50, select: bindingSelect,
    });
    const sameRevision = prior.find((p) => p.sourceRevision === input.sourceRevision);
    if (sameRevision) {
        if (sameRevision.sourceHash === sourceHash) return { ...bindingView(sameRevision), replayed: true };
        throw new ConflictError('An approved revision never changes; send a new revision.', { reason: 'ERP_SOURCE_REVISION_CHANGED' });
    }
    // A binding is an answer to CRM, and a rehearsal never answers a live CRM.
    if (input.sourceKind === 'CRM_INVOICE_REQUEST' && (await isErpRehearsalInTx(db, ctx.tenantId))) {
        throw new ConflictError('This workspace is a rehearsal. It takes no invoice request from CRM.', { reason: 'ERP_REHEARSAL_WORKSPACE' });
    }
    if (prior.some((p) => p.sourceRevision > input.sourceRevision)) {
        throw new ConflictError('A later revision of this source is already routed.', { reason: 'ERP_SOURCE_REVISION_SUPERSEDED' });
    }
    if (prior.some((p) => p.bookId !== input.bookId)) {
        throw new ConflictError('This source is routed in another book.', { reason: 'ERP_SOURCE_OTHER_BOOK' });
    }
    if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
    const period = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId: input.bookId, periodCode: periodOfDay(input.documentDay) }, select: { status: true },
    });
    if (!period) throw new ConflictError('The document day is in a period this book has not opened.', { reason: 'ERP_PERIOD_NOT_OPEN' });
    const route = routeInForce(await readRoutes(db, ctx, input.bookId), input.documentDay);
    if (!route) throw new ConflictError('No issuer is in force on the document day.', { reason: 'ERP_NO_ROUTE' });
    const holdCode = holdFor({ periodStatus: period.status, earlier: prior, issuer: route.issuer });
    const binding = await db.erpRoutedSource.create({
        data: {
            tenantId: ctx.tenantId, bookId: input.bookId, routeId: route.id, issuer: route.issuer,
            sourceKind: input.sourceKind, sourceRef: input.sourceRef, sourceRevision: input.sourceRevision, sourceHash,
            contractVersion: input.contractVersion, eventId: input.eventId, documentDay: dayAsDate(input.documentDay),
            currency: input.currency, grossMinor: priced.grossMinor, status: holdCode ? 'HELD_FOR_REVIEW' : 'ROUTED', holdCode,
            boundByUserId: ctx.userId as string,
        },
        select: bindingSelect,
    });
    await logEvent(db, ctx, {
        action: holdCode ? 'ERP_SOURCE_HELD' : 'ERP_SOURCE_ROUTED', entityType: 'ErpRoutedSource', entityId: binding.id,
        detailsJson: {
            category: 'custom', event: holdCode ? 'erp_source_held' : 'erp_source_routed', bookId: input.bookId,
            routeRevision: route.revision, issuer: route.issuer, sourceKind: input.sourceKind, sourceRevision: input.sourceRevision,
            eventId: input.eventId, ...(holdCode ? { holdCode } : {}),
        },
    });
    return { ...bindingView(binding), replayed: false };
}

/** A workspace's routed sources, newest first. */
export async function listErpRoutedSources(ctx: RequestContext, query: { bookId?: string; status?: BindingRow['status'] } = {}) {
    await assertErp(ctx, 'view', 'ErpRoutedSource');
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpRoutedSource.findMany({
            where: { tenantId: ctx.tenantId, ...(query.bookId ? { bookId: query.bookId } : {}), ...(query.status ? { status: query.status } : {}) },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 200, select: bindingSelect,
        });
        return rows.map(bindingView);
    });
}

async function readBinding(db: PrismaTx, ctx: RequestContext, bindingId: string) {
    if (!isErpRecordId(bindingId)) throw notFound('Routed source not found.');
    const b = await db.erpRoutedSource.findFirst({ where: { id: bindingId, tenantId: ctx.tenantId }, select: bindingSelect });
    if (!b) throw notFound('Routed source not found.');
    return b;
}

/**
 * Record what the external issuer answered for a source routed to it: the
 * document it issued, or that the result is unresolved, which holds the
 * source for review. Never a guess: nothing is issued here.
 *
 * A held external source that a reviewer CONFIRMED stays REVIEWED and may
 * take its document's reference afterwards, once. One voided, or issued by
 * ERP itself, never does (usecase and trigger).
 */
export async function recordErpExternalResult(
    ctx: RequestContext,
    bindingId: string,
    input: { outcome: 'ISSUED' | 'UNRESOLVED'; externalDocumentRef?: string; expectedVersion: number },
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpRoutedSource', bindingId);
    if (input.outcome !== 'ISSUED' && input.outcome !== 'UNRESOLVED') throw badRequest('Unknown outcome.', { reason: 'ERP_FIELD_INVALID', field: 'outcome' });
    const ref = input.outcome === 'ISSUED' && typeof input.externalDocumentRef === 'string' ? sanitizePlainText(input.externalDocumentRef).trim() : '';
    if (input.outcome === 'ISSUED' && !EXTERNAL_REF.test(ref)) {
        throw badRequest('An issued result names the document reference.', { reason: 'ERP_FIELD_INVALID', field: 'externalDocumentRef' });
    }
    return runInTenantContext(ctx, async (db) => {
        const b = await readBinding(db, ctx, bindingId);
        await lockErpBook(db, b.bookId);
        const fresh = await readBinding(db, ctx, bindingId);
        // A replay repeats the same answer: the same document, or the same
        // unresolved hold. Another document for the same revision is never
        // folded into the first, whichever of the two versions it names.
        const replayed = fresh.version === input.expectedVersion + 1;
        const answered = input.outcome === 'ISSUED'
            ? fresh.externalDocumentRef !== null && (replayed || fresh.version === input.expectedVersion)
            : fresh.status === 'HELD_FOR_REVIEW' && replayed;
        if (answered) {
            if (input.outcome === 'ISSUED' && fresh.externalDocumentRef === ref) return { ...bindingView(fresh), replayed: true };
            if (input.outcome === 'UNRESOLVED' && fresh.holdCode === 'EXTERNAL_RESULT_UNRESOLVED') return { ...bindingView(fresh), replayed: true };
            throw new ConflictError('Another result is already recorded for this source.', { reason: 'ERP_EXTERNAL_RESULT_DIFFERS' });
        }
        if (fresh.issuer !== 'EXTERNAL_HANDOFF') throw new ConflictError('This source is issued by ERP, not externally.', { reason: 'ERP_SOURCE_NOT_EXTERNAL' });
        if (fresh.version !== input.expectedVersion) throw erpStaleVersion('routed source', bindingView(fresh));
        // A held source a reviewer confirmed stays REVIEWED and takes its
        // document's reference once; a voided one never does.
        const afterReview = input.outcome === 'ISSUED' && takesReferenceAfterReview(fresh);
        if (fresh.status !== 'ROUTED' && !afterReview) throw new ConflictError('This source is not waiting for an external result.', { reason: 'ERP_SOURCE_STATE' });
        const done = await db.erpRoutedSource.update({
            where: { id: fresh.id },
            data: input.outcome === 'ISSUED'
                ? { status: afterReview ? 'REVIEWED' : 'EXTERNAL_CONFIRMED', externalDocumentRef: ref, version: fresh.version + 1 }
                : { status: 'HELD_FOR_REVIEW', holdCode: 'EXTERNAL_RESULT_UNRESOLVED', version: fresh.version + 1 },
            select: bindingSelect,
        });
        await logEvent(db, ctx, {
            action: input.outcome === 'ISSUED' ? 'ERP_SOURCE_EXTERNAL_CONFIRMED' : 'ERP_SOURCE_HELD',
            entityType: 'ErpRoutedSource', entityId: done.id,
            detailsJson: { category: 'custom', event: input.outcome === 'ISSUED' ? 'erp_source_external_confirmed' : 'erp_source_held', holdCode: done.holdCode, afterReview },
        });
        return { ...bindingView(done), replayed: false };
    });
}

/**
 * Decide a held source: confirm it on its route, or void it. Never by who
 * bound it (usecase and CHECK).
 *
 * Where the workspace asks for a second approver, ERP's own correction of
 * something the external issuer already issued takes two: the first
 * confirmation is recorded and the source stays held
 * (`awaitsSecondApproval`), and somebody else's confirms it. Voiding takes
 * one, since nothing is then issued.
 */
export async function reviewErpRoutedSource(
    ctx: RequestContext,
    bindingId: string,
    input: { decision: (typeof ERP_ROUTING_REVIEW_CODES)[number]; expectedVersion: number },
    now: Date = new Date(),
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpRoutedSource', bindingId);
    if (!(ERP_ROUTING_REVIEW_CODES as readonly string[]).includes(input.decision)) {
        throw badRequest('A review confirms or voids.', { reason: 'ERP_FIELD_INVALID', field: 'decision' });
    }
    return runInTenantContext(ctx, async (db) => {
        const b = await readBinding(db, ctx, bindingId);
        await lockErpBook(db, b.bookId);
        const fresh = await readBinding(db, ctx, bindingId);
        if (fresh.status === 'REVIEWED' && fresh.reviewCode === input.decision && fresh.reviewedByUserId === ctx.userId) {
            return { ...bindingView(fresh), awaitsSecondApproval: false, replayed: true };
        }
        if (fresh.boundByUserId === ctx.userId) {
            throw new ConflictError('A held source is reviewed by somebody other than who bound it.', { reason: 'ERP_ROUTING_SELF_REVIEW' });
        }
        if (fresh.status === 'HELD_FOR_REVIEW' && input.decision === 'CONFIRMED' && fresh.firstApprovedByUserId === ctx.userId && input.expectedVersion === fresh.version - 1) {
            return { ...bindingView(fresh), awaitsSecondApproval: true, replayed: true };
        }
        if (fresh.version !== input.expectedVersion) throw erpStaleVersion('routed source', bindingView(fresh));
        if (fresh.status !== 'HELD_FOR_REVIEW') throw new ConflictError('This source is not held for review.', { reason: 'ERP_SOURCE_STATE' });
        if (input.decision === 'CONFIRMED') {
            const earlier = await db.erpRoutedSource.findMany({
                where: {
                    tenantId: ctx.tenantId, sourceKind: fresh.sourceKind, sourceRef: fresh.sourceRef, sourceRevision: { lt: fresh.sourceRevision },
                },
                orderBy: { sourceRevision: 'desc' }, take: 50, select: bindingSelect,
            });
            // A correction across the cutover is confirmed on its new issuer
            // only once every earlier revision sent to the other issuer has
            // settled, whatever it is held for, so the two issuers never both
            // hold the source open.
            const inFlight = earlier.find((e) => e.issuer !== fresh.issuer && (e.status === 'ROUTED' || e.status === 'HELD_FOR_REVIEW'));
            if (inFlight) {
                throw new ConflictError('An earlier revision is still open with the other issuer; settle it first.', {
                    reason: 'ERP_EARLIER_REVISION_IN_FLIGHT', bindingId: inFlight.id, sourceRevision: inFlight.sourceRevision,
                });
            }
            if (correctsExternalDocument({ issuer: fresh.issuer, earlier }) && (await correctionNeedsSecondApproverInTx(db, ctx.tenantId))) {
                if (fresh.firstApprovedByUserId === ctx.userId) {
                    throw new ConflictError('You gave the first approval; somebody else gives the second.', { reason: 'ERP_ROUTING_SECOND_APPROVER' });
                }
                if (fresh.firstApprovedByUserId === null) {
                    const first = await db.erpRoutedSource.update({
                        where: { id: fresh.id },
                        data: { firstApprovedByUserId: ctx.userId, firstApprovedAt: now, version: fresh.version + 1 },
                        select: bindingSelect,
                    });
                    await logEvent(db, ctx, {
                        action: 'ERP_SOURCE_FIRST_APPROVED', entityType: 'ErpRoutedSource', entityId: first.id,
                        detailsJson: { category: 'custom', event: 'erp_source_first_approved', holdCode: first.holdCode },
                    });
                    return { ...bindingView(first), awaitsSecondApproval: true, replayed: false };
                }
            }
        }
        const done = await db.erpRoutedSource.update({
            where: { id: fresh.id },
            data: { status: 'REVIEWED', reviewCode: input.decision, reviewedByUserId: ctx.userId, reviewedAt: now, version: fresh.version + 1 },
            select: bindingSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_SOURCE_REVIEWED', entityType: 'ErpRoutedSource', entityId: done.id,
            detailsJson: { category: 'custom', event: 'erp_source_reviewed', decision: input.decision, holdCode: done.holdCode },
        });
        return { ...bindingView(done), awaitsSecondApproval: false, replayed: false };
    });
}

// ─── Preview ──────────────────────────────────────────────────────────────

/**
 * Preview the journal a sale would make on a day: the period's currency,
 * the policy in force and its VAT status, and the issuer that would issue
 * it, if any is in force yet. Computed only: nothing is written or posted,
 * so it is offered before any cutover exists.
 */
export async function previewErpSale(ctx: RequestContext, bookId: string, input: { documentDay: string; lines: SaleLine[] }) {
    await assertErp(ctx, 'view', 'ErpRoutedSource', bookId);
    if (!isCalendarDay(input.documentDay)) throw badRequest('The document day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'documentDay' });
    const lines = cleanLines(input.lines);
    return runInTenantContext(ctx, async (db) => {
        await readBookOrThrow(db, ctx, bookId);
        const [policy, routes] = await Promise.all([
            readPolicyInForceInTx(db, ctx.tenantId, bookId, input.documentDay),
            readRoutes(db, ctx, bookId),
        ]);
        const route = routeInForce(routes, input.documentDay);
        const vatRegistered = policy ? policy.vatStatus === 'REGISTERED' : false;
        const preview = previewSaleJournal({ lines, vatRegistered });
        return {
            bookId,
            documentDay: input.documentDay,
            currency: currencyOfDay(input.documentDay),
            policyRevision: policy?.revision ?? null,
            vatRegistered,
            issuer: route?.issuer ?? null,
            routeRevision: route?.revision ?? null,
            ...preview,
            warnings: policy ? preview.warnings : [...preview.warnings, 'NO_POLICY_IN_FORCE'],
            posted: false as const,
        };
    });
}
