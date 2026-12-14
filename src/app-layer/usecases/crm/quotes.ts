/**
 * CRM quotes (Inflect Business P06.1): a numbered offer on a deal, priced as
 * numbered revisions.
 *
 * A quote is seen exactly where its deal is seen (a private account's quotes
 * are its owner's alone), and written by whoever may work the deal: its owner
 * with `crm.deals_manage`, or a sales manager. A quote is opened, and a new
 * revision written, only while the deal is in an open stage.
 *
 * A revision is FROZEN the moment it is written: its lines, prices, buyer and
 * seller as offered, template, rounding rule, totals and content digest
 * (trigger `crm_quote_revision_guard`; lines by `crm_quote_line_guard`).
 * Repricing therefore never edits anything: it writes the next revision,
 * which supersedes the live one in the same transaction, and the partial
 * unique `CrmQuoteRevision_one_live_per_quote` keeps a quote to one live
 * revision whatever runs at once. An accepted quote takes no new revision
 * (the usecase and the trigger both refuse).
 *
 * Commands are idempotent. Opening takes an optional key (the same key from
 * the same person with the same input returns the first quote, anything else
 * is 409 `CRM_QUOTE_KEY_REUSED`); a revision takes a command id unique per
 * workspace and names the quote version it read (409 `CRM_STALE_VERSION`
 * otherwise; 409 `CRM_QUOTE_COMMAND_REUSED` for a reused id). Quote numbers
 * are allocated under a per-workspace advisory lock, so they have no gaps
 * from a race and no duplicates.
 */
import { createHash } from 'node:crypto';
import type { CrmQuotePriceBasis, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import { formatMinorAsDecimal } from '@/lib/crm/money';
import { priceQuote, QUOTE_LINES_MAX, type PricedQuote, type QuoteLineInput } from '@/lib/crm/quote-pricing';
import {
    CRM_QUOTE_TEMPLATE_VERSION,
    revisionContentHash,
    type QuoteBuyerSnapshot,
    type QuoteSellerSnapshot,
} from '@/lib/crm/quote-content';
import { assertCrm, assertMayWorkDeal, isRecordId, mayWorkDeal, visibleDealWhere, visiblePersonWhere } from './policy';
import { appendTimeline, isUniqueViolation, pageSize, staleVersion } from './records';
import { CRM_COMMAND_KEY, readVisibleDeal, type CrmDealRow } from './deals';
import { ensureQuoteSettingsInTx, sellerOf } from './quote-settings';
import { dayField, dayText, percentField, priceField, quoteText, utcToday } from './quote-values';
import {
    buyerOf,
    effectiveRevisionStatus,
    LIVE_REVISION_STATUSES,
    quoteReference,
    quoteRevisionSelect,
    toRevisionView,
    type CrmQuoteRevisionView,
    type QuoteRevisionRow,
} from './quote-views';
import { quoteDecisionPanelInTx, type CrmQuoteDecisionPanel } from './quote-decisions';
import { quoteFinanceViewInTx, type CrmQuoteFinanceView } from './invoice-intents';

/** A line's label, as printed. */
export const CRM_QUOTE_LINE_LABEL_MAX = 500;
export const CRM_QUOTE_UNIT_LABEL_MAX = 20;
export const CRM_QUOTE_BILLING_ADDRESS_MAX = 500;
/** How far ahead a revision's last valid day may be. */
export const CRM_QUOTE_VALIDITY_MAX_DAYS = 365;
/** Identifiers copied into a buyer snapshot, at most. */
const BUYER_IDENTIFIERS_MAX = 10;
const DAY_MS = 86_400_000;

// ─── Inputs ─────────────────────────────────────────────────────────────────

export interface CrmQuoteLineInput {
    /** A catalogue product to start from; absent for a line of its own. */
    productId?: string | null;
    /** Required for a line of its own; a product line defaults to the product's name. */
    lineLabel?: string | null;
    unitLabel?: string | null;
    /** Decimal text, more than zero. */
    quantity: string;
    /** Decimal text in major units; a product line defaults to the product's price. */
    unitPrice?: string | null;
    /** Percentage text; default 0. */
    discountPercent?: string | null;
    /** Percentage text; default the product's rate, else the workspace's default. */
    taxRatePercent?: string | null;
}

interface RevisionTerms {
    lines: CrmQuoteLineInput[];
    /** Default NET; a revision keeps the quote's previous basis unless it names one. */
    priceBasis?: CrmQuotePriceBasis | null;
    /** `YYYY-MM-DD`; default today plus the workspace's default validity. */
    validUntil?: string | null;
    /** A person at the account; null clears it on a revision. */
    contactPersonId?: string | null;
    /** Null clears it on a revision. */
    billingAddress?: string | null;
}

export interface CreateCrmQuoteInput extends RevisionTerms {
    dealId: string;
    /** The caller's idempotency key for this command. */
    createKey?: string | null;
}

export interface ReviseCrmQuoteInput extends RevisionTerms {
    /** The quote version the caller read. */
    expectedVersion: number;
    /** The caller's id for this command, unique per workspace. */
    commandId: string;
}

// ─── Views ──────────────────────────────────────────────────────────────────

const quoteSelect = {
    id: true,
    dealId: true,
    quoteNumber: true,
    currency: true,
    latestRevision: true,
    version: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
    deal: { select: { id: true, title: true, accountId: true, ownerUserId: true, account: { select: { name: true } } } },
} as const;

type QuoteRow = Prisma.CrmQuoteGetPayload<{ select: typeof quoteSelect }>;

const revisionSummarySelect = {
    id: true,
    revisionNumber: true,
    status: true,
    statusChangedAt: true,
    validUntil: true,
    currency: true,
    grossMinor: true,
    createdAt: true,
} as const;

type RevisionSummaryRow = Prisma.CrmQuoteRevisionGetPayload<{ select: typeof revisionSummarySelect }>;

export interface CrmQuoteRevisionSummary {
    id: string;
    revisionNumber: number;
    status: RevisionSummaryRow['status'];
    effectiveStatus: RevisionSummaryRow['status'];
    statusChangedAt: Date;
    validUntil: string;
    grossMinor: number;
    gross: string;
    createdAt: Date;
}

export interface CrmQuoteView {
    id: string;
    dealId: string;
    dealTitle: string;
    accountId: string;
    accountName: string;
    quoteNumber: number;
    /** `Q-0001`. */
    reference: string;
    currency: string;
    latestRevision: number;
    version: number;
    createdByUserId: string | null;
    createdAt: Date;
    updatedAt: Date;
    /** Whether the caller may write a revision, as the server decides (the deal's rule). */
    canWork: boolean;
    /** The newest revision, summarised. */
    latest: CrmQuoteRevisionSummary | null;
}

function toSummary(row: RevisionSummaryRow, today: Date): CrmQuoteRevisionSummary {
    return {
        id: row.id,
        revisionNumber: row.revisionNumber,
        status: row.status,
        effectiveStatus: effectiveRevisionStatus(row.status, row.validUntil, today),
        statusChangedAt: row.statusChangedAt,
        validUntil: dayText(row.validUntil),
        grossMinor: row.grossMinor,
        gross: formatMinorAsDecimal(row.grossMinor, row.currency),
        createdAt: row.createdAt,
    };
}

function toQuoteView(ctx: RequestContext, row: QuoteRow, latest: RevisionSummaryRow | null, today: Date): CrmQuoteView {
    return {
        id: row.id,
        dealId: row.dealId,
        dealTitle: row.deal.title,
        accountId: row.deal.accountId,
        accountName: row.deal.account.name,
        quoteNumber: row.quoteNumber,
        reference: quoteReference(row.quoteNumber),
        currency: row.currency,
        latestRevision: row.latestRevision,
        version: row.version,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        canWork: mayWorkDeal(ctx, row.deal),
        latest: latest ? toSummary(latest, today) : null,
    };
}

/** A quote the caller may see (its deal's rule), or not found. */
async function readVisibleQuote(db: PrismaTx, ctx: RequestContext, quoteId: string): Promise<QuoteRow> {
    if (!isRecordId(quoteId)) throw notFound('Quote not found.', { reason: 'CRM_QUOTE_NOT_FOUND' });
    const row = await db.crmQuote.findFirst({
        where: { id: quoteId, tenantId: ctx.tenantId, deal: visibleDealWhere(ctx) },
        select: quoteSelect,
    });
    if (!row) throw notFound('Quote not found.', { reason: 'CRM_QUOTE_NOT_FOUND' });
    return row;
}

export interface CrmQuoteDetail {
    quote: CrmQuoteView;
    /** Every revision, newest first. */
    revisions: CrmQuoteRevisionSummary[];
    /** The newest revision in full. */
    current: CrmQuoteRevisionView;
    /** The newest revision's approval need, decisions and the caller's affordances (P06.2). */
    decision: CrmQuoteDecisionPanel;
    /** The accepted revision's place in the finance queue, and whether the caller may offer it (P06.3b). */
    finance: CrmQuoteFinanceView;
}

/** One revision in full, with its decision panel (P06.2). */
export type CrmQuoteRevisionDetail = CrmQuoteRevisionView & { decision: CrmQuoteDecisionPanel };

async function quoteDetail(db: PrismaTx, ctx: RequestContext, quoteId: string): Promise<CrmQuoteDetail> {
    const quote = await readVisibleQuote(db, ctx, quoteId);
    const today = utcToday();
    const [revisions, current] = await Promise.all([
        db.crmQuoteRevision.findMany({
            where: { tenantId: ctx.tenantId, quoteId },
            orderBy: { revisionNumber: 'desc' },
            take: 200,
            select: revisionSummarySelect,
        }),
        db.crmQuoteRevision.findFirst({
            where: { tenantId: ctx.tenantId, quoteId, revisionNumber: quote.latestRevision },
            select: quoteRevisionSelect,
        }),
    ]);
    if (!current) throw internal('CRM quote has no current revision');
    const currentView = toRevisionView(ctx.tenantId, quote.quoteNumber, current, today);
    const deal = await readVisibleDeal(db, ctx, quote.dealId);
    const currentWithQuote = {
        ...current,
        quote: { id: quote.id, quoteNumber: quote.quoteNumber, latestRevision: quote.latestRevision, dealId: quote.dealId },
    };
    return {
        quote: toQuoteView(ctx, quote, revisions[0] ?? null, today),
        revisions: revisions.map((r) => toSummary(r, today)),
        current: currentView,
        decision: await quoteDecisionPanelInTx(db, ctx, currentView, quote),
        finance: await quoteFinanceViewInTx(db, ctx, currentWithQuote, deal),
    };
}

// ─── Reads ──────────────────────────────────────────────────────────────────

export interface CrmQuoteListInput {
    dealId?: string;
    accountId?: string;
    limit?: number;
    cursor?: string;
}

/** Quotes the caller may see, newest change first. */
export async function listCrmQuotes(
    ctx: RequestContext,
    input: CrmQuoteListInput = {},
): Promise<{ quotes: CrmQuoteView[]; nextCursor: string | null }> {
    await assertCrm(ctx, 'view', 'CrmQuote');
    const take = pageSize(input.limit);
    if ((input.dealId && !isRecordId(input.dealId)) || (input.accountId && !isRecordId(input.accountId))) {
        return { quotes: [], nextCursor: null };
    }
    const today = utcToday();
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmQuote.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(input.dealId ? { dealId: input.dealId } : {}),
                deal: { ...visibleDealWhere(ctx), ...(input.accountId ? { accountId: input.accountId } : {}) },
            },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(input.cursor && isRecordId(input.cursor) ? { cursor: { id: input.cursor }, skip: 1 } : {}),
            select: quoteSelect,
        });
        const more = rows.length > take;
        const page = more ? rows.slice(0, take) : rows;
        const latest = page.length === 0 ? [] : await db.crmQuoteRevision.findMany({
            where: {
                tenantId: ctx.tenantId,
                OR: page.map((q) => ({ quoteId: q.id, revisionNumber: q.latestRevision })),
            },
            take: page.length,
            select: { ...revisionSummarySelect, quoteId: true },
        });
        const byQuote = new Map(latest.map((r) => [r.quoteId, r]));
        return {
            quotes: page.map((q) => toQuoteView(ctx, q, byQuote.get(q.id) ?? null, today)),
            nextCursor: more ? page[page.length - 1].id : null,
        };
    });
}

/** One quote: its summary, every revision, and the newest in full. */
export async function getCrmQuote(ctx: RequestContext, quoteId: string): Promise<CrmQuoteDetail> {
    await assertCrm(ctx, 'view', 'CrmQuote', quoteId);
    return runInTenantContext(ctx, (db) => quoteDetail(db, ctx, quoteId));
}

/** One revision in full, under its quote's visibility, with its decision panel. */
export async function getCrmQuoteRevision(ctx: RequestContext, revisionId: string): Promise<CrmQuoteRevisionDetail> {
    await assertCrm(ctx, 'view', 'CrmQuoteRevision', revisionId);
    if (!isRecordId(revisionId)) throw notFound('Quote revision not found.', { reason: 'CRM_QUOTE_REVISION_NOT_FOUND' });
    return runInTenantContext(ctx, async (db) => {
        const row = await db.crmQuoteRevision.findFirst({
            where: { id: revisionId, tenantId: ctx.tenantId, quote: { deal: visibleDealWhere(ctx) } },
            select: { ...quoteRevisionSelect, quote: { select: { quoteNumber: true, dealId: true, latestRevision: true } } },
        });
        if (!row) throw notFound('Quote revision not found.', { reason: 'CRM_QUOTE_REVISION_NOT_FOUND' });
        const { quote, ...revision } = row;
        const view = toRevisionView(ctx.tenantId, quote.quoteNumber, revision as QuoteRevisionRow);
        return { ...view, decision: await quoteDecisionPanelInTx(db, ctx, view, quote) };
    });
}

// ─── Writing a revision ─────────────────────────────────────────────────────

interface BuiltLine {
    position: number;
    productId: string | null;
    lineLabel: string;
    unitLabel: string;
    input: QuoteLineInput;
}

function lineError(message: string, reason: string, line: number, field?: string) {
    return badRequest(message, { reason, line, ...(field ? { field: `lines[${line - 1}].${field}` } : {}) });
}

/**
 * Each line as it will be priced and printed. A product line copies the
 * product's name, unit, price and rate unless the line names its own, and
 * keeps the product's price as its list price; a line of its own names
 * everything but its rate.
 */
async function buildLines(
    db: PrismaTx,
    ctx: RequestContext,
    currency: string,
    defaultTaxRateBp: number,
    lines: CrmQuoteLineInput[],
): Promise<BuiltLine[]> {
    if (lines.length > QUOTE_LINES_MAX) {
        throw badRequest('The quote lines cannot be priced.', { reason: 'CRM_QUOTE_TOO_MANY_LINES', max: QUOTE_LINES_MAX });
    }
    const productIds = [...new Set(lines.map((l) => l.productId).filter((id): id is string => !!id && isRecordId(id)))];
    const products = productIds.length === 0 ? [] : await db.crmProduct.findMany({
        where: { tenantId: ctx.tenantId, id: { in: productIds } },
        take: productIds.length,
        select: { id: true, productName: true, unitLabel: true, unitPrice: true, currency: true, taxRateBp: true, active: true },
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    return lines.map((line, i) => {
        const position = i + 1;
        const label = quoteText(line.lineLabel, CRM_QUOTE_LINE_LABEL_MAX, `lines[${i}].lineLabel`);
        const unit = quoteText(line.unitLabel, CRM_QUOTE_UNIT_LABEL_MAX, `lines[${i}].unitLabel`);
        const price = line.unitPrice !== null && line.unitPrice !== undefined
            ? priceField(line.unitPrice, `lines[${i}].unitPrice`)
            : null;
        const discountBp = line.discountPercent !== null && line.discountPercent !== undefined
            ? percentField(line.discountPercent, `lines[${i}].discountPercent`)
            : 0;
        const statedRate = line.taxRatePercent !== null && line.taxRatePercent !== undefined
            ? percentField(line.taxRatePercent, `lines[${i}].taxRatePercent`)
            : null;
        if (line.productId) {
            const product = byId.get(line.productId);
            if (!product || !product.active || product.currency !== currency) {
                throw lineError('A product line needs an active product in the quote’s currency.', 'CRM_QUOTE_PRODUCT_UNAVAILABLE', position, 'productId');
            }
            return {
                position,
                productId: product.id,
                lineLabel: label ?? product.productName,
                unitLabel: unit ?? product.unitLabel,
                input: {
                    quantity: line.quantity,
                    unitPrice: price ?? product.unitPrice,
                    discountBp,
                    taxRateBp: statedRate ?? product.taxRateBp,
                    listUnitPrice: product.unitPrice,
                },
            };
        }
        if (label === null || unit === null || price === null) {
            throw lineError('A line of its own needs a label, a unit and a price.', 'CRM_QUOTE_CUSTOM_LINE_INCOMPLETE', position);
        }
        return {
            position,
            productId: null,
            lineLabel: label,
            unitLabel: unit,
            input: { quantity: line.quantity, unitPrice: price, discountBp, taxRateBp: statedRate ?? defaultTaxRateBp, listUnitPrice: null },
        };
    });
}

function priced(built: BuiltLine[], currency: string, basis: CrmQuotePriceBasis): PricedQuote {
    const result = priceQuote(built.map((b) => b.input), currency, basis);
    if (!result.ok) {
        throw badRequest('The quote lines cannot be priced.', {
            reason: `CRM_QUOTE_${result.reason}`,
            ...(result.line ? { line: result.line } : {}),
        });
    }
    return result.quote;
}

/** The last valid day: as named (today to a year ahead), else today plus the default. */
function validUntilOf(value: string | null | undefined, defaultDays: number): Date {
    const today = utcToday();
    if (value === null || value === undefined || value === '') return new Date(today.getTime() + defaultDays * DAY_MS);
    const d = dayField(value, 'validUntil');
    if (d.getTime() < today.getTime() || d.getTime() > today.getTime() + CRM_QUOTE_VALIDITY_MAX_DAYS * DAY_MS) {
        throw badRequest('An offer stands from today for at most 365 days.', { reason: 'CRM_QUOTE_VALID_UNTIL_INVALID' });
    }
    return d;
}

/** The buyer as offered: the account's name and identifiers, a person at it, a billing address. */
async function buyerSnapshot(
    db: PrismaTx,
    ctx: RequestContext,
    deal: CrmDealRow,
    contactPersonId: string | null,
    billingAddress: string | null,
): Promise<QuoteBuyerSnapshot> {
    const identifiers = await db.crmIdentifier.findMany({
        where: { tenantId: ctx.tenantId, accountId: deal.accountId },
        orderBy: [{ kind: 'asc' }, { jurisdiction: 'asc' }, { value: 'asc' }],
        take: BUYER_IDENTIFIERS_MAX,
        select: { kind: true, jurisdiction: true, value: true, verified: true },
    });
    let contactName: string | null = null;
    if (contactPersonId !== null) {
        const person = isRecordId(contactPersonId)
            ? await db.crmPerson.findFirst({
                where: {
                    id: contactPersonId,
                    tenantId: ctx.tenantId,
                    ...visiblePersonWhere(ctx),
                    accounts: { some: { accountId: deal.accountId } },
                },
                select: { fullName: true },
            })
            : null;
        if (!person) {
            throw badRequest('The contact must be a person at the account.', { reason: 'CRM_QUOTE_CONTACT_INVALID', field: 'contactPersonId' });
        }
        contactName = person.fullName;
    }
    return {
        accountId: deal.accountId,
        name: deal.account.name,
        identifiers: identifiers.map((i) => ({ kind: i.kind, jurisdiction: i.jurisdiction, value: i.value, verified: i.verified })),
        contactPersonId,
        contactName,
        billingAddress,
    };
}

/** The deal a quote is written for: visible, workable by the caller, in an open stage. */
async function workableOpenDeal(db: PrismaTx, ctx: RequestContext, dealId: string): Promise<CrmDealRow> {
    const deal = await readVisibleDeal(db, ctx, dealId);
    await assertMayWorkDeal(ctx, deal);
    if (deal.stage.kind !== 'OPEN') {
        throw new ConflictError('A quote is written only while its deal is open.', { reason: 'CRM_QUOTE_DEAL_CLOSED' });
    }
    return deal;
}

function sellerReady(json: Prisma.JsonValue): QuoteSellerSnapshot {
    const seller = sellerOf(json);
    if (!seller.legalName) {
        throw new ConflictError('Set the seller’s legal name in the quote settings first.', { reason: 'CRM_QUOTE_SELLER_MISSING' });
    }
    return seller;
}

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The command's input as asked (before defaults), with who asked: a replay must match it exactly. */
function fingerprintOf(ctx: RequestContext, scope: string, terms: RevisionTerms, extra: Record<string, unknown>): string {
    return sha256(canonicalJson({
        scope,
        userId: ctx.userId ?? null,
        ...extra,
        priceBasis: terms.priceBasis ?? null,
        validUntil: terms.validUntil ?? null,
        contactPersonId: terms.contactPersonId === undefined ? '(unchanged)' : terms.contactPersonId,
        billingAddress: terms.billingAddress === undefined ? '(unchanged)' : terms.billingAddress,
        lines: terms.lines.map((l) => ({
            productId: l.productId ?? null,
            lineLabel: l.lineLabel ?? null,
            unitLabel: l.unitLabel ?? null,
            quantity: l.quantity,
            unitPrice: l.unitPrice ?? null,
            discountPercent: l.discountPercent ?? null,
            taxRatePercent: l.taxRatePercent ?? null,
        })),
    }));
}

interface WrittenRevision {
    id: string;
    revisionNumber: number;
    grossMinor: number;
    lineCount: number;
    maxDiscountBp: number;
    customLineCount: number;
    contentHash: string;
}

/** Insert one DRAFT revision and its lines; every amount is the pricing rule's. */
async function writeRevision(
    db: PrismaTx,
    ctx: RequestContext,
    args: {
        quoteId: string;
        quoteNumber: number;
        revisionNumber: number;
        currency: string;
        priceBasis: CrmQuotePriceBasis;
        validUntil: Date;
        buyer: QuoteBuyerSnapshot;
        seller: QuoteSellerSnapshot;
        built: BuiltLine[];
        commandId: string;
        commandFingerprint: string;
    },
): Promise<WrittenRevision> {
    const quote = priced(args.built, args.currency, args.priceBasis);
    const lines = quote.lines.map((p, i) => ({
        position: args.built[i].position,
        productId: args.built[i].productId,
        lineLabel: args.built[i].lineLabel,
        unitLabel: args.built[i].unitLabel,
        quantity: p.quantity,
        unitPrice: p.unitPrice,
        listUnitPrice: p.listUnitPrice,
        discountBp: p.discountBp,
        taxRateBp: p.taxRateBp,
        netMinor: p.netMinor,
        taxMinor: p.taxMinor,
        grossMinor: p.grossMinor,
    }));
    const contentHash = revisionContentHash({
        tenantId: ctx.tenantId,
        quoteId: args.quoteId,
        quoteNumber: args.quoteNumber,
        revisionNumber: args.revisionNumber,
        currency: args.currency,
        priceBasis: args.priceBasis,
        roundingRule: quote.roundingRule,
        templateVersion: CRM_QUOTE_TEMPLATE_VERSION,
        validUntil: dayText(args.validUntil),
        buyer: args.buyer,
        seller: args.seller,
        lines,
        netMinor: quote.netMinor,
        taxMinor: quote.taxMinor,
        grossMinor: quote.grossMinor,
        maxDiscountBp: quote.maxDiscountBp,
        taxBreakdown: quote.taxBreakdown,
    });
    const revision = await db.crmQuoteRevision.create({
        data: {
            tenantId: ctx.tenantId,
            quoteId: args.quoteId,
            revisionNumber: args.revisionNumber,
            currency: args.currency,
            priceBasis: args.priceBasis,
            roundingRule: quote.roundingRule,
            templateVersion: CRM_QUOTE_TEMPLATE_VERSION,
            validUntil: args.validUntil,
            buyerJson: { ...args.buyer } as unknown as Prisma.InputJsonObject,
            sellerJson: { ...args.seller } as unknown as Prisma.InputJsonObject,
            lineCount: lines.length,
            netMinor: quote.netMinor,
            taxMinor: quote.taxMinor,
            grossMinor: quote.grossMinor,
            taxBreakdownJson: quote.taxBreakdown.map((b) => ({ ...b })),
            maxDiscountBp: quote.maxDiscountBp,
            contentHash,
            commandId: args.commandId,
            commandFingerprint: args.commandFingerprint,
            createdByUserId: ctx.userId ?? null,
        },
        select: { id: true },
    });
    await db.crmQuoteLine.createMany({
        data: lines.map((l) => ({ tenantId: ctx.tenantId, revisionId: revision.id, ...l })),
    });
    return {
        id: revision.id,
        revisionNumber: args.revisionNumber,
        grossMinor: quote.grossMinor,
        lineCount: lines.length,
        maxDiscountBp: quote.maxDiscountBp,
        customLineCount: quote.customLineCount,
        contentHash,
    };
}

function revisionAuditDetails(quoteId: string, dealId: string, currency: string, written: WrittenRevision) {
    return {
        category: 'custom' as const,
        quoteId,
        dealId,
        revisionId: written.id,
        revisionNumber: written.revisionNumber,
        currency,
        grossMinor: written.grossMinor,
        lineCount: written.lineCount,
        customLineCount: written.customLineCount,
        maxDiscountBp: written.maxDiscountBp,
        contentHash: written.contentHash,
    };
}

function assertCommandKey(value: string | null | undefined, reason: string, field: string): void {
    if (value === null || value === undefined) return;
    if (!CRM_COMMAND_KEY.test(value)) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason, field });
    }
}

// ─── Commands ───────────────────────────────────────────────────────────────

/** A seller opens a quote on a deal they may work, with its first revision. */
export async function createCrmQuote(
    ctx: RequestContext,
    input: CreateCrmQuoteInput,
): Promise<{ detail: CrmQuoteDetail; replayed: boolean }> {
    await assertCrm(ctx, 'deals_manage', 'CrmQuote');
    const createKey = input.createKey ?? null;
    assertCommandKey(createKey, 'CRM_COMMAND_KEY_INVALID', 'createKey');
    if (!isRecordId(input.dealId)) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
    const fingerprint = fingerprintOf(ctx, 'create', input, { dealId: input.dealId });
    const billingAddress = quoteText(input.billingAddress, CRM_QUOTE_BILLING_ADDRESS_MAX, 'billingAddress');
    return runInTenantContext(ctx, async (db) => {
        // One lock per workspace: it serialises quote numbers, and with them
        // a concurrent first use of the same key.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-quote-number:${ctx.tenantId}`);
        if (createKey) {
            const found = await db.crmQuote.findFirst({
                where: { tenantId: ctx.tenantId, createKey },
                select: { id: true, createdByUserId: true, createFingerprint: true },
            });
            if (found) {
                if (found.createdByUserId !== (ctx.userId ?? null) || found.createFingerprint !== fingerprint) {
                    throw new ConflictError('That key was already used for another quote.', { reason: 'CRM_QUOTE_KEY_REUSED' });
                }
                return { detail: await quoteDetail(db, ctx, found.id), replayed: true };
            }
        }
        const deal = await workableOpenDeal(db, ctx, input.dealId);
        const settings = await ensureQuoteSettingsInTx(db, ctx);
        const seller = sellerReady(settings.sellerJson);
        const built = await buildLines(db, ctx, deal.currency, settings.defaultTaxRateBp, input.lines);
        const validUntil = validUntilOf(input.validUntil, settings.defaultValidityDays);
        const buyer = await buyerSnapshot(db, ctx, deal, input.contactPersonId ?? null, billingAddress);
        const priceBasis = input.priceBasis ?? 'NET';

        const last = await db.crmQuote.aggregate({ where: { tenantId: ctx.tenantId }, _max: { quoteNumber: true } });
        const quoteNumber = (last._max.quoteNumber ?? 0) + 1;
        const quote = await db.crmQuote.create({
            data: {
                tenantId: ctx.tenantId,
                dealId: deal.id,
                quoteNumber,
                currency: deal.currency,
                createKey,
                createFingerprint: createKey ? fingerprint : null,
                createdByUserId: ctx.userId ?? null,
            },
            select: { id: true },
        });
        const written = await writeRevision(db, ctx, {
            quoteId: quote.id,
            quoteNumber,
            revisionNumber: 1,
            currency: deal.currency,
            priceBasis,
            validUntil,
            buyer,
            seller,
            built,
            // `/` is outside every caller's key alphabet, so no command id collides with it.
            commandId: `open/${quote.id}`,
            commandFingerprint: fingerprint,
        });
        await appendTimeline(db, ctx, {
            kind: 'QUOTE_CREATED',
            accountId: deal.accountId,
            data: { quoteId: quote.id, dealId: deal.id, revisionId: written.id, revisionNumber: 1 },
        });
        await logEvent(db, ctx, {
            action: 'CRM_QUOTE_CREATED',
            entityType: 'CrmQuote',
            entityId: quote.id,
            details: 'Quote created',
            detailsJson: { ...revisionAuditDetails(quote.id, deal.id, deal.currency, written), event: 'crm_quote_created', quoteNumber },
        });
        return { detail: await quoteDetail(db, ctx, quote.id), replayed: false };
    });
}

/**
 * Write the quote's next revision. The live revision, if any, is superseded
 * in the same transaction, so what was approved or presented before is never
 * the offer once the price changes.
 */
export async function reviseCrmQuote(
    ctx: RequestContext,
    quoteId: string,
    input: ReviseCrmQuoteInput,
): Promise<{ detail: CrmQuoteDetail; replayed: boolean }> {
    await assertCrm(ctx, 'deals_manage', 'CrmQuote', quoteId);
    if (!CRM_COMMAND_KEY.test(input.commandId ?? '')) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw badRequest('Name the version of the quote you read.', { reason: 'CRM_EXPECTED_VERSION_REQUIRED' });
    }
    const fingerprint = fingerprintOf(ctx, 'revise', input, { quoteId, expectedVersion: input.expectedVersion });
    const billingInput = input.billingAddress === undefined
        ? undefined
        : quoteText(input.billingAddress, CRM_QUOTE_BILLING_ADDRESS_MAX, 'billingAddress');

    const replayOf = async (db: PrismaTx, recorded: { quoteId: string; createdByUserId: string | null; commandFingerprint: string }) => {
        if (recorded.quoteId !== quoteId || recorded.createdByUserId !== (ctx.userId ?? null) || recorded.commandFingerprint !== fingerprint) {
            throw new ConflictError('That command id was already used for another revision.', { reason: 'CRM_QUOTE_COMMAND_REUSED' });
        }
        return { detail: await quoteDetail(db, ctx, quoteId), replayed: true };
    };
    const recordedCommand = (db: PrismaTx) => db.crmQuoteRevision.findFirst({
        where: { tenantId: ctx.tenantId, commandId: input.commandId },
        select: { quoteId: true, createdByUserId: true, commandFingerprint: true },
    });

    return runInTenantContext(ctx, async (db) => {
        const prior = await recordedCommand(db);
        if (prior) return replayOf(db, prior);

        const quote = await readVisibleQuote(db, ctx, quoteId);
        const deal = await workableOpenDeal(db, ctx, quote.dealId);
        const accepted = await db.crmQuoteRevision.findFirst({
            where: { tenantId: ctx.tenantId, quoteId, status: 'ACCEPTED' },
            select: { id: true },
        });
        if (accepted) {
            throw new ConflictError('An accepted quote takes no new revision.', { reason: 'CRM_QUOTE_ACCEPTED' });
        }
        if (quote.version !== input.expectedVersion) throw staleVersion('CrmQuote', quote.version);

        const previous = await db.crmQuoteRevision.findFirst({
            where: { tenantId: ctx.tenantId, quoteId, revisionNumber: quote.latestRevision },
            select: { priceBasis: true, buyerJson: true },
        });
        const prevBuyer = previous ? buyerOf(previous.buyerJson) : null;
        const settings = await ensureQuoteSettingsInTx(db, ctx);
        const seller = sellerReady(settings.sellerJson);
        const built = await buildLines(db, ctx, quote.currency, settings.defaultTaxRateBp, input.lines);
        const validUntil = validUntilOf(input.validUntil, settings.defaultValidityDays);
        const contactPersonId = input.contactPersonId === undefined ? (prevBuyer?.contactPersonId ?? null) : input.contactPersonId;
        const billingAddress = billingInput === undefined ? (prevBuyer?.billingAddress ?? null) : billingInput;
        const buyer = await buyerSnapshot(db, ctx, deal, contactPersonId, billingAddress);
        const priceBasis = input.priceBasis ?? previous?.priceBasis ?? 'NET';
        const revisionNumber = quote.latestRevision + 1;

        // The quote row is the revision's lock: a concurrent revision or
        // decision waits here, then finds the version moved.
        const moved = await db.crmQuote.updateMany({
            where: { id: quoteId, tenantId: ctx.tenantId, version: input.expectedVersion },
            data: { version: { increment: 1 }, latestRevision: revisionNumber },
        });
        if (moved.count === 0) {
            const raced = await recordedCommand(db);
            if (raced) return replayOf(db, raced);
            const now = await readVisibleQuote(db, ctx, quoteId);
            throw staleVersion('CrmQuote', now.version);
        }
        const superseded = await db.crmQuoteRevision.updateMany({
            where: { tenantId: ctx.tenantId, quoteId, status: { in: [...LIVE_REVISION_STATUSES] } },
            data: { status: 'SUPERSEDED', statusChangedAt: new Date() },
        });
        let written: WrittenRevision;
        try {
            written = await writeRevision(db, ctx, {
                quoteId,
                quoteNumber: quote.quoteNumber,
                revisionNumber,
                currency: quote.currency,
                priceBasis,
                validUntil,
                buyer,
                seller,
                built,
                commandId: input.commandId,
                commandFingerprint: fingerprint,
            });
        } catch (err) {
            // The quote row serialises this quote's revisions, so the only
            // unique a revision can meet here is the workspace's command id,
            // taken meanwhile by a revision of another quote.
            if (isUniqueViolation(err)) {
                throw new ConflictError('That command id was already used for another revision.', { reason: 'CRM_QUOTE_COMMAND_REUSED' });
            }
            throw err;
        }
        await appendTimeline(db, ctx, {
            kind: 'QUOTE_REVISED',
            accountId: deal.accountId,
            data: { quoteId, dealId: deal.id, revisionId: written.id, revisionNumber },
        });
        await logEvent(db, ctx, {
            action: 'CRM_QUOTE_REVISED',
            entityType: 'CrmQuote',
            entityId: quoteId,
            details: 'Quote revised',
            detailsJson: {
                ...revisionAuditDetails(quoteId, deal.id, quote.currency, written),
                event: 'crm_quote_revised',
                supersededCount: superseded.count,
            },
        });
        return { detail: await quoteDetail(db, ctx, quoteId), replayed: false };
    });
}
