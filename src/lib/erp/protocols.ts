/**
 * The pure rules of self-charge protocols (ЗДДС чл. 117): which ground a
 * supplier's country allows, how long after the tax point one may be issued,
 * and what its frozen content is. Client-safe.
 */
import { EU_COUNTRIES, PROTOCOL_DAYS_ALLOWED } from './pricing';

export const ERP_PROTOCOL_GROUNDS = ['SERVICE_FROM_EU', 'SERVICE_FROM_OUTSIDE_EU', 'GOODS_FROM_EU'] as const;
export type ErpProtocolGround = (typeof ERP_PROTOCOL_GROUNDS)[number];

export const ERP_PROTOCOL_VOID_CODES = ['ISSUED_IN_ERROR', 'SUPPLY_CANCELLED'] as const;
export type ErpProtocolVoidCode = (typeof ERP_PROTOCOL_VOID_CODES)[number];

/** The rate a book charges itself: the standard one. */
export const PROTOCOL_RATE_BP = 2000;

/** The VAT code the protocol's bill is reported under. */
export const PROTOCOL_TAX_CODE: Readonly<Record<ErpProtocolGround, 'IN_SERVICE_RC' | 'IN_EU_GOODS_RC'>> = {
    SERVICE_FROM_EU: 'IN_SERVICE_RC', SERVICE_FROM_OUTSIDE_EU: 'IN_SERVICE_RC', GOODS_FROM_EU: 'IN_EU_GOODS_RC',
};

/** The grounds a supplier's country leaves: none at home. */
export function protocolGroundsFor(countryCode: string): readonly ErpProtocolGround[] {
    if (countryCode === 'BG') return [];
    return EU_COUNTRIES.has(countryCode) ? ['SERVICE_FROM_EU', 'GOODS_FROM_EU'] : ['SERVICE_FROM_OUTSIDE_EU'];
}

/** Whether a protocol may carry this day: the tax point or one of the fifteen after it. */
export function protocolDayAllowed(taxPointDay: string, protocolDay: string): boolean {
    const days = (Date.parse(`${protocolDay}T00:00:00Z`) - Date.parse(`${taxPointDay}T00:00:00Z`)) / 86_400_000;
    return Number.isInteger(days) && days >= 0 && days <= PROTOCOL_DAYS_ALLOWED;
}

/** What a protocol freezes, as hashed and printed. */
export interface ErpProtocolContent {
    readonly documentNumber: string;
    readonly taxPointDay: string;
    readonly protocolDay: string;
    readonly groundCode: ErpProtocolGround;
    readonly chargedRateBp: number;
    readonly supplier: { readonly legalName: string; readonly countryCode: string; readonly vatNumber: string | null };
    readonly book: { readonly entityLabel: string; readonly taxpayerId: string; readonly vatNumber: string | null };
    readonly bill: {
        readonly number: string; readonly day: string; readonly currency: string; readonly netMinor: number;
        readonly eurRate: string | null; readonly eurRateDay: string | null;
    };
    readonly supplyLabel: string;
    readonly baseMinor: number;
    readonly vatMinor: number;
    readonly currency: string;
}
