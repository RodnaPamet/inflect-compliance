/**
 * What the unconfirmed-effect watch and the authority check decide (Inflect
 * Business P27). Pure, and safe in the browser.
 */
import { areaRefusal, type ErpArea, type ErpAreaFacts } from './areas';
import type { UnsettledEffect, UnsettledEffectKind } from './unsettled';

/** The record an event about each kind names. */
export const UNSETTLED_EFFECT_ENTITY = {
    PAYMENT_DISPATCH: 'ErpPaymentDispatch',
    PAYMENT_LINE: 'ErpPaymentInstruction',
    FILING_ATTEMPT: 'ErpFilingAttempt',
    FILING_HANDOFF: 'ErpFilingObligation',
    DECLARATION_ATTEMPT: 'ErpDeclarationAttempt',
    NOI_PAPER: 'ErpDeclarationAttempt',
    REGISTER_RECORD: 'ErpEmploymentSubmission',
    EXTERNAL_INVOICE: 'ErpRoutedSource',
    LOST_EFFECT: 'ErpLostEffect',
} as const satisfies Record<UnsettledEffectKind, string>;

/** The area whose writer sends each kind; null where the effect belongs to no writer now. */
const AREA_OF: Record<UnsettledEffectKind, ErpArea | null> = {
    PAYMENT_DISPATCH: 'PAYMENTS',
    PAYMENT_LINE: 'PAYMENTS',
    FILING_ATTEMPT: 'FILINGS',
    FILING_HANDOFF: 'FILINGS',
    DECLARATION_ATTEMPT: 'PAYROLL',
    NOI_PAPER: 'PAYROLL',
    REGISTER_RECORD: 'PAYROLL',
    // The former system's own invoice, and what a restore lost, wait whoever writes.
    EXTERNAL_INVOICE: null,
    LOST_EFFECT: null,
};

const isPayment = (e: UnsettledEffect): boolean => e.kind === 'PAYMENT_DISPATCH' || e.kind === 'PAYMENT_LINE';

/** Every effect one task is about: a batch is one, a filing is one per attempt. */
export const watchSubjectOf = (e: UnsettledEffect): string => (isPayment(e) ? `batch:${e.subjectId}` : `${UNSETTLED_EFFECT_ENTITY[e.kind]}:${e.id}`);

/**
 * A task is read by everybody who reads ERP. A tax filing or an invoice is the
 * books' and is named. Anything about payroll or illness is not even hinted at.
 */
export function watchTitleOf(e: UnsettledEffect): string {
    if (isPayment(e)) return 'Find out whether a payment batch was paid';
    if (e.access !== 'BOOKS') return 'Find out what happened to something ERP sent';
    if (e.kind === 'EXTERNAL_INVOICE') return 'Find out whether the former system issued an invoice';
    if (e.kind === 'LOST_EFFECT') return 'Record again what a database restore lost';
    return 'Find out whether a tax filing arrived';
}

/** The same for the controller, once the day has passed. It names no more than the first. */
export const overdueTitleOf = (e: UnsettledEffect): string => `Overdue: ${watchTitleOf(e)}`;

export const ERP_AUTHORITY_MISMATCHES = [
    /** ERP issues the invoices, and new sales still go to the former system. */
    'ROUTE_STILL_EXTERNAL',
    /** New sales come to ERP, and ERP may not issue. */
    'ROUTE_ALREADY_NATIVE',
    /** Something ERP sent has no outcome in an area ERP does not write. */
    'OPEN_EFFECTS_OUTSIDE_ERP',
] as const;
export type ErpAuthorityMismatchCode = (typeof ERP_AUTHORITY_MISMATCHES)[number];

export interface ErpAuthorityMismatch {
    readonly code: ErpAuthorityMismatchCode;
    readonly area: ErpArea;
    /** How many open effects; 0 where the mismatch is a route. */
    readonly count: number;
}

/**
 * Where the records disagree about who acts. A rehearsal has no former system
 * to disagree with, and a frozen area has no writer, so its route is not wrong.
 */
export function authorityMismatches(input: {
    readonly rehearsal: boolean;
    readonly today: string;
    readonly areas: Readonly<Partial<Record<ErpArea, NonNullable<ErpAreaFacts['area']>>>>;
    readonly issuerInForce: string | null;
    readonly effects: readonly UnsettledEffect[];
}): ErpAuthorityMismatch[] {
    if (input.rehearsal) return [];
    const refusalOf = (area: ErpArea) => areaRefusal({ rehearsal: false, area: input.areas[area] ?? null, today: input.today }, 'ISSUE');
    const found: ErpAuthorityMismatch[] = [];
    const sales = refusalOf('SALES');
    const nativeRoute = input.issuerInForce === 'NATIVE_ERP';
    if (sales === null && !nativeRoute) found.push({ code: 'ROUTE_STILL_EXTERNAL', area: 'SALES', count: 0 });
    if (sales !== null && sales !== 'ERP_CUTOVER_FROZEN' && nativeRoute) found.push({ code: 'ROUTE_ALREADY_NATIVE', area: 'SALES', count: 0 });
    for (const area of ['PAYMENTS', 'FILINGS', 'PAYROLL'] as const) {
        const count = input.effects.filter((e) => AREA_OF[e.kind] === area).length;
        if (count > 0 && refusalOf(area) !== null) found.push({ code: 'OPEN_EFFECTS_OUTSIDE_ERP', area, count });
    }
    return found;
}
