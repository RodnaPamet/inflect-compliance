/**
 * Which filings a year asks of a book, and how each one stands (Inflect
 * Business P19). Pure and client-safe. Nothing here is stored: the calendar is
 * worked out from decisions, packets and attempts each time it is read, so it
 * cannot say something they do not.
 */
import { filingDeadline, type FilingDeadline } from './calendar';
import { datasetKindOf, filingPeriodBounds, type ErpDatasetKind, type ErpPacketService, type ErpScopeDecision } from './contract';

/** An approved decision, as far as a period's position needs it. */
export interface ScopeSpan {
    readonly revision: number;
    readonly service: string;
    readonly scopeDecision: ErpScopeDecision;
    readonly effectiveFrom: string;
    readonly effectiveTo: string | null;
}

/** The newest approved decision covering the period's first day, exactly as the server reads it before a packet. */
export function positionOf(spans: readonly ScopeSpan[], service: ErpPacketService, periodLabel: string): ErpScopeDecision | 'UNDECIDED' {
    const first = filingPeriodBounds(periodLabel).startsOn;
    let newest: ScopeSpan | null = null;
    for (const s of spans) {
        if (s.service === service && s.effectiveFrom <= first && (s.effectiveTo === null || s.effectiveTo >= first) && (!newest || s.revision > newest.revision)) newest = s;
    }
    return newest?.scopeDecision ?? 'UNDECIDED';
}

export interface ExpectedFiling {
    readonly service: ErpPacketService;
    readonly datasetKind: ErpDatasetKind;
    readonly periodLabel: string;
    readonly deadline: FilingDeadline | null;
}

export const monthsOf = (year: number): string[] => Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);

/**
 * Every corporate tax and SAF-T filing of a year from the book's first day on,
 * with the on-demand files somebody asked for (`onDemand`). A period nobody
 * decided is listed too, because an undecided duty is the one that is missed.
 */
export function expectedFilings(year: number, bookStartsOn: string | null, onDemand: readonly string[]): ExpectedFiling[] {
    const labels: [ErpPacketService, string][] = [
        ['CIT_ANNUAL_RETURN', String(year)], ['SAF_T', String(year)], ...monthsOf(year).map((m): [ErpPacketService, string] => ['SAF_T', m]),
        ...[...new Set(onDemand)].sort().map((p): [ErpPacketService, string] => ['SAF_T', p]),
    ];
    return labels.flatMap(([service, periodLabel]) => {
        const datasetKind = datasetKindOf(service, periodLabel);
        if (!datasetKind || (bookStartsOn !== null && filingPeriodBounds(periodLabel).endsOn < bookStartsOn)) return [];
        return [{ service, datasetKind, periodLabel, deadline: filingDeadline(service, periodLabel) }];
    });
}
