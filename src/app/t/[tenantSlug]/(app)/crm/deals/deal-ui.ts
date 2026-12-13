/**
 * What the CRM deal screens share (Inflect Business P04.3): the row shapes a
 * server page hands its client (dates as ISO strings, the shape the CRM API
 * returns as JSON), what a move needs from the person, how the board lays a
 * move it has sent over the deals it read, and how an amount is shown.
 *
 * Pure, so a server page and a client island import the same shapes.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';

export type CrmStageKindValue = 'OPEN' | 'WON' | 'LOST';
export const STAGE_KIND_VARIANT: Record<CrmStageKindValue, StatusBadgeVariant> = { OPEN: 'info', WON: 'success', LOST: 'neutral' };
export const CRM_DEAL_LOST_REASONS = ['PRICE', 'COMPETITOR', 'NO_BUDGET', 'NO_DECISION', 'TIMING', 'OTHER'] as const;
export type CrmDealLostReasonValue = (typeof CRM_DEAL_LOST_REASONS)[number];

export interface CrmDealRow {
    id: string;
    pipelineId: string;
    stageId: string;
    stageName: string;
    stageKind: CrmStageKindValue;
    accountId: string;
    accountName: string;
    title: string;
    amountMinor: number;
    /** Decimal text in major units, e.g. `"1250.00"`. */
    amount: string;
    currency: string;
    expectedCloseDate: string | null;
    ownerUserId: string | null;
    lostReason: CrmDealLostReasonValue | null;
    closedAt: string | null;
    stageEnteredAt: string;
    version: number;
    createdAt: string;
    updatedAt: string;
    canWork: boolean;
}

export interface CrmStageRow {
    id: string;
    name: string;
    kind: CrmStageKindValue;
    position: number | null;
    retiredAt: string | null;
}

export interface CrmPipelineRow {
    id: string;
    name: string;
    isDefault: boolean;
    version: number;
    stages: CrmStageRow[];
    retiredStages: CrmStageRow[];
}

export interface CrmMoneyTotalRow {
    currency: string;
    count: number;
    sumMinor: string;
    sum: string;
}

export interface CrmPipelineSummaryRow {
    pipelineId: string;
    stages: Array<{ stageId: string; name: string; kind: CrmStageKindValue; count: number; totals: CrmMoneyTotalRow[] }>;
    totals: { all: CrmMoneyTotalRow[]; open: CrmMoneyTotalRow[]; won: CrmMoneyTotalRow[]; lost: CrmMoneyTotalRow[] };
    asOf: string;
    watermark: string | null;
}

export interface CrmStageChangeRow {
    id: string;
    kind: string;
    fromStageId: string | null;
    toStageId: string;
    fromPipelineId: string | null;
    toPipelineId: string;
    fromVersion: number | null;
    toVersion: number;
    lostReason: CrmDealLostReasonValue | null;
    moveNote: string | null;
    correctsChangeId: string | null;
    actorUserId: string | null;
    createdAt: string;
}

export interface CrmDealDetail {
    deal: CrmDealRow;
    history: CrmStageChangeRow[];
    historyTruncated: boolean;
}

const iso = (d: Date | string | null | undefined): string | null =>
    d == null ? null : typeof d === 'string' ? d : d.toISOString();

/** A deal row for a client, from the usecase's view. */
export function dealRowOf(d: {
    id: string;
    pipelineId: string;
    stageId: string;
    stageName: string;
    stageKind: string;
    accountId: string;
    accountName: string;
    title: string;
    amountMinor: number;
    amount: string;
    currency: string;
    expectedCloseDate: string | null;
    ownerUserId: string | null;
    lostReason: string | null;
    closedAt: Date | string | null;
    stageEnteredAt: Date | string;
    version: number;
    createdAt: Date | string;
    updatedAt: Date | string;
    canWork: boolean;
}): CrmDealRow {
    return {
        id: d.id,
        pipelineId: d.pipelineId,
        stageId: d.stageId,
        stageName: d.stageName,
        stageKind: d.stageKind as CrmStageKindValue,
        accountId: d.accountId,
        accountName: d.accountName,
        title: d.title,
        amountMinor: d.amountMinor,
        amount: d.amount,
        currency: d.currency,
        expectedCloseDate: d.expectedCloseDate,
        ownerUserId: d.ownerUserId,
        lostReason: d.lostReason as CrmDealLostReasonValue | null,
        closedAt: iso(d.closedAt),
        stageEnteredAt: iso(d.stageEnteredAt)!,
        version: d.version,
        createdAt: iso(d.createdAt)!,
        updatedAt: iso(d.updatedAt)!,
        canWork: d.canWork,
    };
}

function stageRowOf(s: { id: string; name: string; kind: string; position: number | null; retiredAt: Date | string | null }): CrmStageRow {
    return { id: s.id, name: s.name, kind: s.kind as CrmStageKindValue, position: s.position, retiredAt: iso(s.retiredAt) };
}

/** A pipeline for a client, from the usecase's view. */
export function pipelineRowOf(p: {
    id: string;
    name: string;
    isDefault: boolean;
    version: number;
    stages: Array<{ id: string; name: string; kind: string; position: number | null; retiredAt: Date | string | null }>;
    retiredStages: Array<{ id: string; name: string; kind: string; position: number | null; retiredAt: Date | string | null }>;
}): CrmPipelineRow {
    return {
        id: p.id,
        name: p.name,
        isDefault: p.isDefault,
        version: p.version,
        stages: p.stages.map(stageRowOf),
        retiredStages: p.retiredStages.map(stageRowOf),
    };
}

/** The pipeline report for a client, from the usecase's summary. */
export function summaryRowOf(s: {
    pipelineId: string;
    stages: Array<{ stageId: string; name: string; kind: string; count: number; totals: CrmMoneyTotalRow[] }>;
    totals: { all: CrmMoneyTotalRow[]; open: CrmMoneyTotalRow[]; won: CrmMoneyTotalRow[]; lost: CrmMoneyTotalRow[] };
    asOf: Date | string;
    watermark: Date | string | null;
}): CrmPipelineSummaryRow {
    return {
        pipelineId: s.pipelineId,
        stages: s.stages.map((x) => ({ ...x, kind: x.kind as CrmStageKindValue })),
        totals: s.totals,
        asOf: iso(s.asOf)!,
        watermark: iso(s.watermark),
    };
}

/**
 * What the person must give for a move, as the server asks it: a reason code
 * to lose a deal, and a sentence to reopen a won or lost one.
 */
export function moveNeeds(fromKind: CrmStageKindValue, toKind: CrmStageKindValue): { lostReason: boolean; note: boolean } {
    return { lostReason: toKind === 'LOST', note: fromKind !== 'OPEN' };
}

/**
 * One command id per move the person makes: kept when the same move is sent
 * again, so a retry is answered with the first result and never moves twice.
 * The server's shape: 8 to 128 letters, digits, `_` or `-`.
 */
export function newCommandId(): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `mv-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `mv-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * A deal the board knows more recently than the list it read: a move it has
 * sent (`pending`), the server's answer to one, or the deal as the server
 * returned it with a refusal. It stands until the list reads the deal at the
 * same version or later.
 */
export interface DealOverride {
    deal: CrmDealRow;
    pending: boolean;
}

/**
 * The deals as the board shows them: each listed deal at its latest known
 * state. Only a listed deal can be moved, so nothing is added; a deal whose
 * move takes it out of what the filters name drops off when the list is read
 * again, and the totals say so.
 */
export function effectiveDeals(rows: readonly CrmDealRow[], overrides: ReadonlyMap<string, DealOverride>): CrmDealRow[] {
    const out: CrmDealRow[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const o = overrides.get(row.id);
        out.push(o && (o.pending || o.deal.version >= row.version) ? o.deal : row);
    }
    return out;
}

/** The overrides the list has caught up with: the list now reads the deal at that version or later. */
export function settledOverrides(rows: readonly CrmDealRow[], overrides: ReadonlyMap<string, DealOverride>): string[] {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const done: string[] = [];
    for (const [id, o] of overrides) {
        const row = byId.get(id);
        if (!o.pending && row && row.version >= o.deal.version) done.push(id);
    }
    return done;
}

/** The deal placed in another stage, as the board shows it while the move is on its way. */
export function movedDeal(deal: CrmDealRow, to: CrmStageRow): CrmDealRow {
    return { ...deal, stageId: to.id, stageName: to.name, stageKind: to.kind };
}

/**
 * A deal amount or total, exactly, in its own ISO currency, never converted:
 * decimal text in, so no total passes through a binary float on its way to
 * the screen. It is not `formatCompactCurrency` (risk-coherence.ts), which
 * rounds a float to €1.3M under the workspace's one symbol: a CRM figure
 * carries its own currency per record, and the board's totals must read to
 * the cent (CRM.md: "retain source decimals, currency and tax basis").
 */
export function formatDealAmount(sum: string, currency: string, locale: string): string {
    const text = /^-?\d+(\.\d+)?$/.test(sum) ? (sum as `${number}`) : ('0' as `${number}`);
    // A whole amount is shown whole (€4,650); a fraction keeps the currency's digits.
    const whole = !/\.\d*[1-9]/.test(text);
    try {
        return new Intl.NumberFormat(locale, {
            style: 'currency',
            currency,
            ...(whole ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
        }).format(text);
    } catch {
        return `${sum} ${currency}`;
    }
}

/** EUR is the first reporting currency; the rest follow by code. Totals are never converted. */
export function inReportingOrder<T extends { currency: string }>(totals: readonly T[]): T[] {
    return [...totals].sort((a, b) =>
        a.currency === b.currency ? 0 : a.currency === 'EUR' ? -1 : b.currency === 'EUR' ? 1 : a.currency.localeCompare(b.currency),
    );
}

export type CrmBoardColumn = CrmPipelineSummaryRow['stages'][number];

/**
 * The board's columns: the report's stages in board order (open stages by
 * position, then won, then lost; a retired stage only while it still holds a
 * deal), narrowed to the stage or outcome the filters name.
 */
export function boardColumns(
    summary: CrmPipelineSummaryRow,
    filter: { stageId?: string; outcome?: 'open' | 'won' | 'lost' },
): CrmBoardColumn[] {
    const kind = filter.outcome ? (filter.outcome.toUpperCase() as CrmStageKindValue) : null;
    return summary.stages.filter((s) => (!filter.stageId || s.stageId === filter.stageId) && (!kind || s.kind === kind));
}

/** The deals on screen, by stage, in the order the list read them. */
export function dealsByStage(deals: readonly CrmDealRow[]): Map<string, CrmDealRow[]> {
    const by = new Map<string, CrmDealRow[]>();
    for (const d of deals) {
        const list = by.get(d.stageId) ?? [];
        list.push(d);
        by.set(d.stageId, list);
    }
    return by;
}

/**
 * A column's totals in every currency on screen, a currency the column holds
 * no deal in shown as zero (moving the only €1,250 deal out of New leaves
 * New at €0), so the columns line up and a move reads the same everywhere.
 */
export function totalsWithZeros(totals: readonly CrmMoneyTotalRow[], currencies: readonly string[]): CrmMoneyTotalRow[] {
    const byCurrency = new Map(totals.map((x) => [x.currency, x]));
    const out = currencies.map((c) => byCurrency.get(c) ?? { currency: c, count: 0, sum: '0.00', sumMinor: '0' });
    for (const x of totals) if (!currencies.includes(x.currency)) out.push(x);
    return out;
}
