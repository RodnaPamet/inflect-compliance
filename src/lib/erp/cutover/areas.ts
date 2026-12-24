/**
 * The areas of ERP that are switched on by themselves, and who writes in each
 * (Inflect Business P27). Pure, and safe in the browser.
 *
 * In each area of a book there is one writer: the former system, or ERP. ERP is
 * the writer only while a cutover made the area NATIVE and its first day has
 * come. FROZEN means neither writes: the figures are being handed over.
 */
export const ERP_AREAS = ['SALES', 'PAYMENTS', 'FILINGS', 'PAYROLL', 'STOCK'] as const;
export type ErpArea = (typeof ERP_AREAS)[number];

export const ERP_AREA_STATES = ['PLANNED', 'FROZEN', 'NATIVE', 'RETURNED', 'ABANDONED'] as const;
export type ErpAreaState = (typeof ERP_AREA_STATES)[number];

/** The states of which a book has at most one row per area. */
export const ERP_LIVE_AREA_STATES = ['PLANNED', 'FROZEN', 'NATIVE'] as const satisfies readonly ErpAreaState[];

/**
 * ISSUE: a legal document or a binding approval, kept inside ERP.
 * SEND: something that leaves ERP, or a file made to be sent.
 * A rehearsal may do the first and never the second.
 */
export type ErpEffectAct = 'ISSUE' | 'SEND';

export type ErpAreaRefusal = 'ERP_AUTHORITY_EXTERNAL' | 'ERP_CUTOVER_FROZEN' | 'ERP_AUTHORITY_NOT_YET' | 'ERP_REHEARSAL_WORKSPACE';

export interface ErpAreaFacts {
    readonly rehearsal: boolean;
    readonly area: { readonly domainState: string; readonly nativeFrom: string | null } | null;
    /** The book's own calendar day, YYYY-MM-DD. */
    readonly today: string;
}

/** Why ERP may not act in the area now, or null. An unknown state refuses. */
export function areaRefusal(facts: ErpAreaFacts, act: ErpEffectAct): ErpAreaRefusal | null {
    if (facts.rehearsal) return act === 'SEND' ? 'ERP_REHEARSAL_WORKSPACE' : null;
    const area = facts.area;
    if (area?.domainState === 'FROZEN') return 'ERP_CUTOVER_FROZEN';
    if (area?.domainState !== 'NATIVE' || !area.nativeFrom) return 'ERP_AUTHORITY_EXTERNAL';
    return area.nativeFrom <= facts.today ? null : 'ERP_AUTHORITY_NOT_YET';
}

/** Every number a rehearsal gives starts with this, so none can pass for a real one. */
export const REHEARSAL_NUMBER_PREFIX = 'TEST' as const;
