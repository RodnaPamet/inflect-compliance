/**
 * How each НАП service is filed, one adapter per service (Inflect Business
 * P19). Pure and client-safe.
 *
 * Corporate tax and SAF-T are separate services with their own forms, checks
 * and answers, so each has its own adapter and none speaks for another: the
 * type binds an adapter to its service, and `filingAdapterFor` is the only
 * way to one. VAT, VIES and the annual financial statements have no adapter
 * here at all.
 *
 * Every adapter hands a person the file to sign and upload in the portal.
 * НАП documents no programming interface for either service (U17), so no
 * adapter names one.
 */
import { ERP_PACKET_SERVICES, type ErpPacketService } from './contract';

export type FilingChannel = 'PORTAL_HANDOFF' | 'APPROVED_API';

/** Why nothing reached НАП. The last one is the only proof once an attempt is uncertain. */
export const NOT_SENT_CODES = ['CANCELLED_BEFORE_HANDOFF', 'NOT_SUBMITTED', 'NOT_IN_PORTAL'] as const;
export type NotSentCode = (typeof NOT_SENT_CODES)[number];
export const SIGNING_REFUSED_CODES = ['SIGNER_DECLINED', 'CERTIFICATE_EXPIRED', 'CERTIFICATE_REFUSED', 'MANDATE_MISSING'] as const;
export type SigningRefusedCode = (typeof SIGNING_REFUSED_CODES)[number];
/** What a person saw when it is not known whether the file arrived. */
export const UNCERTAIN_CODES = ['PORTAL_NO_ANSWER', 'CONNECTION_LOST', 'NUMBER_NOT_SHOWN'] as const;
export type UncertainCode = (typeof UNCERTAIN_CODES)[number];
/** Why a recorded incoming number is taken off an attempt. */
export const RECEIPT_WITHDRAWN_CODES = ['MISTYPED_NUMBER', 'ANOTHER_FILING', 'NOT_A_RECEIPT'] as const;
export type ReceiptWithdrawnCode = (typeof RECEIPT_WITHDRAWN_CODES)[number];
/** What Inflect saw when a direct channel was asked, were one ever approved. */
export type TransportUncertainCode = 'NO_ANSWER' | 'UNREADABLE_ANSWER' | 'ANSWERED_UNCONFIRMED';

export interface FilingAdapter<S extends ErpPacketService = ErpPacketService> {
    readonly service: S;
    /** Stored on every attempt, so what was followed can be read years later. */
    readonly adapterCode: string;
    readonly version: number;
    readonly channel: FilingChannel;
    readonly notSentCodes: readonly NotSentCode[];
    readonly signingRefusedCodes: readonly SigningRefusedCode[];
    readonly uncertainCodes: readonly UncertainCode[];
    readonly receiptWithdrawnCodes: readonly ReceiptWithdrawnCode[];
    /** How the service writes the codes of a refusal. Neither publishes a closed list. */
    readonly rejectionCode: RegExp;
}

const PORTAL = {
    version: 1, channel: 'PORTAL_HANDOFF', notSentCodes: NOT_SENT_CODES, signingRefusedCodes: SIGNING_REFUSED_CODES, uncertainCodes: UNCERTAIN_CODES,
    receiptWithdrawnCodes: RECEIPT_WITHDRAWN_CODES,
    rejectionCode: /^[\p{L}\p{N}][\p{L}\p{N} ._:/#№-]{0,119}$/u,
} as const;

export const FILING_ADAPTERS: { readonly [S in ErpPacketService]: FilingAdapter<S> } = {
    CIT_ANNUAL_RETURN: { ...PORTAL, service: 'CIT_ANNUAL_RETURN', adapterCode: 'NAP_CIT_PORTAL/1' },
    SAF_T: { ...PORTAL, service: 'SAF_T', adapterCode: 'NAP_SAFT_PORTAL/1' },
};

/** The adapter of a service, or null when it has none here. */
export function filingAdapterFor<S extends ErpPacketService>(service: S): FilingAdapter<S>;
export function filingAdapterFor(service: string): FilingAdapter | null;
export function filingAdapterFor(service: string): FilingAdapter | null {
    return (ERP_PACKET_SERVICES as readonly string[]).includes(service) ? FILING_ADAPTERS[service as ErpPacketService] : null;
}

/** Whether an attempt was prepared with the adapter its service uses today. */
export function adapterMatches(adapter: FilingAdapter, attempt: { readonly filingService: string; readonly adapterCode: string }): boolean {
    return adapter.service === attempt.filingService && adapter.adapterCode === attempt.adapterCode;
}
