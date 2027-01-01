/**
 * Reading an invoice intent's balance observations and status facts, and the
 * dimensions they give (Inflect Business P07.3b). The rules are the pure
 * `src/lib/crm/invoice-status.ts`; this reads the rows for one intent, inside
 * the caller's transaction. Writing them is `invoice-status.ts`.
 *
 * Every reader of the intent sees its dimensions (issued, delivered, paid,
 * partly paid or unpaid and as of when, void, disputed). How much is unpaid or
 * settled, and the history behind it with finance's notes, are finance's
 * alone: a seller reads whether the invoice is paid, never an amount.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import {
    CRM_INVOICE_BALANCE_STALE_MS,
    invoiceDimensions,
    withoutAmounts,
    type CrmInvoiceAmounts,
    type CrmInvoiceBalanceCorrection,
    type CrmInvoiceBalanceSource,
    type CrmInvoiceDimensions,
    type CrmInvoiceFactKind,
    type InvoiceBalanceObservationFacts,
    type InvoiceStatusFactFacts,
} from '@/lib/crm/invoice-status';

/**
 * The most balance observations, and the most status facts, an intent keeps
 * (a write past it is refused), so one read of either is the whole history.
 * One more is read anyway, to tell if that ever stops holding.
 */
export const CRM_INVOICE_STATUS_ROWS_MAX = 500;

export const observationSelect = {
    id: true,
    intentId: true,
    linkId: true,
    observationSource: true,
    connectionId: true,
    currency: true,
    amountMinor: true,
    unpaidMinor: true,
    operationCount: true,
    sourceTimestamp: true,
    observedAt: true,
    recordedByUserId: true,
    correctsObservationId: true,
    correctionCode: true,
    observationNote: true,
    commandId: true,
    commandFingerprint: true,
} as const;
export type ObservationRow = Prisma.CrmInvoiceBalanceObservationGetPayload<{ select: typeof observationSelect }>;

export const factSelect = {
    id: true,
    intentId: true,
    linkId: true,
    factKind: true,
    factCode: true,
    occurredAt: true,
    externalReference: true,
    retractsFactId: true,
    factNote: true,
    recordedByUserId: true,
    recordedAt: true,
    commandId: true,
    commandFingerprint: true,
} as const;
export type FactRow = Prisma.CrmInvoiceStatusFactGetPayload<{ select: typeof factSelect }>;

/** One balance observation in the history. */
export interface CrmInvoiceBalanceObservationView {
    id: string;
    linkId: string;
    source: CrmInvoiceBalanceSource;
    /** A connection read's connection. */
    connectionId: string | null;
    currency: string;
    /** Null on a withdrawal. */
    amountMinor: number | null;
    unpaidMinor: number | null;
    /** How many closing operations the book listed, when it listed them. */
    operationCount: number | null;
    /** The time its source states; null on a withdrawal. */
    sourceTimestamp: Date | null;
    observedAt: Date;
    recordedByUserId: string;
    correctsObservationId: string | null;
    correctionCode: CrmInvoiceBalanceCorrection | null;
    note: string | null;
    /** The observation that corrected it, if one did. */
    correctedById: string | null;
}

/** One status fact in the history. */
export interface CrmInvoiceStatusFactView {
    id: string;
    linkId: string;
    kind: CrmInvoiceFactKind;
    code: string;
    occurredAt: Date | null;
    /** A void's credit note number, when finance gave one. */
    externalReference: string | null;
    retractsFactId: string | null;
    note: string | null;
    recordedByUserId: string;
    recordedAt: Date;
    /** The fact that retracted it, if one did. */
    retractedById: string | null;
}

export interface CrmInvoiceStatusView {
    /** `FINANCE_ONLY`: the reader is not finance, so the payment carries its state and no amount. */
    amounts: CrmInvoiceAmounts;
    dimensions: CrmInvoiceDimensions;
    /** When a balance reads stale. */
    staleAfterMs: number;
    /** Finance's history behind the dimensions, newest first; null for anybody else. */
    history: {
        observations: CrmInvoiceBalanceObservationView[];
        facts: CrmInvoiceStatusFactView[];
        /** More rows exist than were read. */
        truncated: boolean;
    } | null;
}

export function toObservationFacts(row: ObservationRow): InvoiceBalanceObservationFacts {
    return {
        id: row.id,
        linkId: row.linkId,
        observationSource: row.observationSource as CrmInvoiceBalanceSource,
        currency: row.currency,
        amountMinor: row.amountMinor,
        unpaidMinor: row.unpaidMinor,
        sourceTimestamp: row.sourceTimestamp,
        observedAt: row.observedAt,
        correctsObservationId: row.correctsObservationId,
    };
}

export function toFactFacts(row: FactRow): InvoiceStatusFactFacts {
    return {
        id: row.id,
        linkId: row.linkId,
        factKind: row.factKind as CrmInvoiceFactKind,
        factCode: row.factCode,
        occurredAt: row.occurredAt,
        recordedAt: row.recordedAt,
        retractsFactId: row.retractsFactId,
    };
}

export function toObservationView(row: ObservationRow, correctedById: string | null): CrmInvoiceBalanceObservationView {
    return {
        id: row.id,
        linkId: row.linkId,
        source: row.observationSource as CrmInvoiceBalanceSource,
        connectionId: row.connectionId,
        currency: row.currency,
        amountMinor: row.amountMinor,
        unpaidMinor: row.unpaidMinor,
        operationCount: row.operationCount,
        sourceTimestamp: row.sourceTimestamp,
        observedAt: row.observedAt,
        recordedByUserId: row.recordedByUserId,
        correctsObservationId: row.correctsObservationId,
        correctionCode: row.correctionCode as CrmInvoiceBalanceCorrection | null,
        note: row.observationNote,
        correctedById,
    };
}

export function toFactView(row: FactRow, retractedById: string | null): CrmInvoiceStatusFactView {
    return {
        id: row.id,
        linkId: row.linkId,
        kind: row.factKind as CrmInvoiceFactKind,
        code: row.factCode,
        occurredAt: row.occurredAt,
        externalReference: row.externalReference,
        retractsFactId: row.retractsFactId,
        note: row.factNote,
        recordedByUserId: row.recordedByUserId,
        recordedAt: row.recordedAt,
        retractedById,
    };
}

/** An intent's observations and facts, newest first, at most `CRM_INVOICE_STATUS_ROWS_MAX` of each. */
export async function readInvoiceStatusRows(
    db: PrismaTx,
    ctx: RequestContext,
    intentId: string,
): Promise<{ observations: ObservationRow[]; facts: FactRow[]; truncated: boolean }> {
    const [observations, facts] = await Promise.all([
        db.crmInvoiceBalanceObservation.findMany({
            where: { tenantId: ctx.tenantId, intentId },
            orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
            take: CRM_INVOICE_STATUS_ROWS_MAX + 1,
            select: observationSelect,
        }),
        db.crmInvoiceStatusFact.findMany({
            where: { tenantId: ctx.tenantId, intentId },
            orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
            take: CRM_INVOICE_STATUS_ROWS_MAX + 1,
            select: factSelect,
        }),
    ]);
    const truncated = observations.length > CRM_INVOICE_STATUS_ROWS_MAX || facts.length > CRM_INVOICE_STATUS_ROWS_MAX;
    return {
        observations: observations.slice(0, CRM_INVOICE_STATUS_ROWS_MAX),
        facts: facts.slice(0, CRM_INVOICE_STATUS_ROWS_MAX),
        truncated,
    };
}

/**
 * The status of an intent's invoice: its dimensions for every reader, and its
 * amounts and the history behind them for finance (`finance`) alone.
 */
export async function invoiceStatusInTx(
    db: PrismaTx,
    ctx: RequestContext,
    intent: { id: string; status: string },
    effectiveLinkId: string | null,
    finance: boolean,
    now: Date = new Date(),
): Promise<CrmInvoiceStatusView> {
    const rows = await readInvoiceStatusRows(db, ctx, intent.id);
    const dimensions = invoiceDimensions({
        intentStatus: intent.status,
        effectiveLinkId,
        observations: rows.observations.map(toObservationFacts),
        facts: rows.facts.map(toFactFacts),
        now,
    });
    if (!finance) {
        return { amounts: 'FINANCE_ONLY', dimensions: withoutAmounts(dimensions), staleAfterMs: CRM_INVOICE_BALANCE_STALE_MS, history: null };
    }
    const correctedBy = new Map(rows.observations.filter((o) => o.correctsObservationId).map((o) => [o.correctsObservationId!, o.id]));
    const retractedBy = new Map(rows.facts.filter((f) => f.retractsFactId).map((f) => [f.retractsFactId!, f.id]));
    return {
        amounts: 'SHOWN',
        dimensions,
        staleAfterMs: CRM_INVOICE_BALANCE_STALE_MS,
        history: {
            observations: rows.observations.map((o) => toObservationView(o, correctedBy.get(o.id) ?? null)),
            facts: rows.facts.map((f) => toFactView(f, retractedBy.get(f.id) ?? null)),
            truncated: rows.truncated,
        },
    };
}
