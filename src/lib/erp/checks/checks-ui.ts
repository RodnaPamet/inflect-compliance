/**
 * What the screens of ERP's checks read and send (Inflect Business P30).
 * Client-safe: the wire shapes come from the usecases by type alone.
 *
 * @module lib/erp/checks/checks-ui
 */
import type { ErpVatCheckView, ErpVatStanding, listErpVatChecks } from '@/app-layer/usecases/erp/vat-checks';
import type { getErpRateProposal, readErpReferenceRates } from '@/app-layer/usecases/erp/reference-rates';
import type { Wire } from '@/lib/erp/ledger-ui';
import { VIES_OWN_CODES, VIES_SERVICE_CODES } from './vies-answer';

export type VatCheckWire = Wire<ErpVatCheckView>;
export type VatStandingWire = Wire<ErpVatStanding>;
export type VatChecksWire = Wire<Awaited<ReturnType<typeof listErpVatChecks>>>;
/** What a document knew of a number at its own moment, and what is known now. */
export interface DocumentVatCheckWire {
    readonly now: VatStandingWire;
    readonly then: VatStandingWire | null;
}
export type RateProposalWire = Wire<Awaited<ReturnType<typeof getErpRateProposal>>>;
export type RateReadWire = Wire<Awaited<ReturnType<typeof readErpReferenceRates>>>;

export const VAT_CHECKS_PATH = '/erp/vat-checks';
export const VAT_CHECK_TYPED_PATH = '/erp/vat-checks/typed';
export const RATES_PATH = '/erp/reference-rates';
/** VIES's own page, where a person asks while the look-up is off. */
export const VIES_PAGE_URL = 'https://ec.europa.eu/taxation_customs/vies/';

export const vatChecksPath = (partyKind: 'CUSTOMER' | 'SUPPLIER', partyId: string) => `${VAT_CHECKS_PATH}?${new URLSearchParams({ partyKind, partyId })}`;
export const rateProposalPath = (currency: string, day: string) => `${RATES_PATH}?${new URLSearchParams({ currency, day })}`;

const WORDED: readonly string[] = [...VIES_OWN_CODES, ...VIES_SERVICE_CODES];
/** The message that says why an answer is unknown; an unworded code of VIES has the general one. */
export const serviceCodeKey = (code: string | null): string => `erp.checks.why.${code && WORDED.includes(code) ? code : 'OTHER'}`;

export const VAT_STATE_VARIANT = { VALID: 'success', INVALID: 'error', UNCHECKED: 'neutral' } as const;

/** A consultation number as VIES prints it. */
export const consultationLooksRight = (value: string): boolean => /^[A-Za-z0-9+/=_-]{4,60}$/.test(value.trim());
