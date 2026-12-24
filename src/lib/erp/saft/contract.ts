/**
 * What the screens know about the SAF-T export (Inflect Business P19). Pure
 * and client-safe: it carries no code list longer than a page.
 */
import type { SaftAddress, SaftPartyDetails, SaftProfile } from './profile-rules';
import type { SaftMappingDetail, SaftMappingKind, SaftSuggestion } from './mappings';
import type { SaftWarningCode } from './warnings';

export type { SaftAddress, SaftPartyDetails, SaftProfile, SaftMappingDetail, SaftMappingKind, SaftSuggestion };
export { SAFT_ACCOUNTING_BASES, SAFT_GROUP_POSITIONS, checkSaftParty, checkSaftProfile } from './profile-rules';
export { SAFT_IDENTIFIER_KINDS } from './identification';
export { SAFT_AREAS, SAFT_TAX_CATEGORIES, SAFT_VALUATION_CLASSES } from './codes';

export type SaftPartyKind = 'CUSTOMER' | 'SUPPLIER';

export interface SaftPartyListItem {
    readonly partyId: string;
    readonly legalName: string;
    readonly countryCode: string;
    readonly revision: number;
    /** Whether the file has an address and a number for it. */
    readonly complete: boolean;
}

/** One of our codes, what it is set to, and what a plain rule would suggest. */
export interface SaftMappingRow {
    readonly sourceKey: string;
    readonly label: string;
    readonly targetCode: string | null;
    readonly targetName: string | null;
    readonly detail: SaftMappingDetail | null;
    /** 0 while nothing was ever set. */
    readonly revision: number;
    /** Never used in a file until a person sets it. */
    readonly suggestion: (SaftSuggestion & { readonly targetName: string | null }) | null;
}

export interface SaftMappingChange {
    readonly sourceKey: string;
    /** Null takes the mapping away. */
    readonly targetCode: string | null;
    readonly detail?: SaftMappingDetail | null;
    readonly expectedRevision: number;
}

/** What stands between a period and its file, by code. `subjects` are ids and codes, never names. */
export interface SaftReadinessItem<Code extends string = SaftGapCode> {
    readonly code: Code;
    readonly count: number;
    /** The first of them. */
    readonly subjects: readonly string[];
}

/** Every refusal a build would end in for want of something the company can supply. */
export const SAFT_GAP_CODES = [
    'PERIOD_NOT_LOCKED', 'PROFILE_MISSING', 'VAT_NUMBER_MISSING', 'ACCOUNT_UNMAPPED', 'VAT_TREATMENT_UNMAPPED', 'UNIT_UNMAPPED', 'ITEM_UNMAPPED', 'ASSET_CLASS_UNMAPPED',
    'CUSTOMER_DETAILS_MISSING', 'SUPPLIER_DETAILS_MISSING', 'PARTY_NUMBER', 'VAT_DECISION_MISSING', 'STOCK_SOURCE_MISSING', 'STOCK_KIND_UNKNOWN',
] as const;
export type SaftGapCode = (typeof SAFT_GAP_CODES)[number];

export interface SaftReadiness {
    readonly periodLabel: string;
    readonly datasetKind: 'MONTHLY' | 'ANNUAL' | 'ON_DEMAND';
    /** Nothing is missing. The figures are compared only when the file is prepared. */
    readonly ready: boolean;
    /** False when the period has more records than one answer reads, so more may be missing. */
    readonly complete: boolean;
    readonly gaps: readonly SaftReadinessItem[];
    /** Worth a person's look before the file is prepared. They do not make the period unready. */
    readonly warnings: readonly SaftReadinessItem<SaftWarningCode>[];
}

export const SAFT_MAPPING_CHANGES_MAX = 200;
/** The most a mapping list or a readiness answer names of one kind. */
export const SAFT_SUBJECTS_MAX = 50;
