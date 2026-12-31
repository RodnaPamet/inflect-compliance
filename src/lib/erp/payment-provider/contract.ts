/**
 * What a licensed payment provider is to ERP (Inflect Business P21.3): it
 * takes one batch under an idempotency key, once, and can be asked later what
 * became of it. ERP never holds a signing credential and never moves money by
 * itself.
 *
 * Only `REFUSED` says nothing was taken. Every other failure, and a line the
 * answer leaves out, is UNKNOWN: held for a person, and never sent again.
 *
 * @module lib/erp/payment-provider/contract
 */
export const PAYMENT_PROVIDERS = ['SYNTHETIC'] as const;
export type PaymentProviderName = (typeof PAYMENT_PROVIDERS)[number];

export interface PaymentRequestLine {
    readonly endToEndRef: string;
    readonly amountMinor: number;
    readonly payeeName: string;
    readonly payeeAccount: string;
    readonly payeeBic: string;
    readonly remittance: string;
}
export interface PaymentRequest {
    /** The same key is the same batch, however often it arrives. */
    readonly idempotencyKey: string;
    /** `TEST` while live payments are off; no other value is built today. */
    readonly environment: 'TEST';
    readonly executionDay: string;
    readonly currency: string;
    readonly lines: readonly PaymentRequestLine[];
}
export type PaymentProviderResult =
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly failure: 'REFUSED'; readonly code: string }
    | { readonly ok: false; readonly failure: 'TIMEOUT' | 'UNAVAILABLE' };

export interface PaymentProviderAdapter {
    submit(request: PaymentRequest): Promise<PaymentProviderResult>;
    /** What became of the batch under this key. Sends nothing. */
    statusOf(request: PaymentRequest): Promise<PaymentProviderResult>;
}
/** The methods an adapter has, and no other. */
export const PAYMENT_ADAPTER_METHODS = ['submit', 'statusOf'] as const;

export interface ProviderLineNotice {
    readonly noticeId: string;
    readonly endToEndRef: string;
    readonly state: 'ACCEPTED' | 'REJECTED' | 'SETTLED';
    readonly code: string | null;
    readonly at: Date;
    readonly providerLineRef: string | null;
}
export interface ProviderAnswer {
    /** False: the provider holds no batch under this key. */
    readonly known: boolean;
    readonly batchRef: string | null;
    readonly notices: readonly ProviderLineNotice[];
}

const REF = /^[A-Za-z0-9._:-]{1,120}$/;

/** An answer read strictly, or null: a shape ERP does not know settles nothing. */
export function readProviderAnswer(raw: unknown): ProviderAnswer | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const a = raw as Record<string, unknown>;
    if (a.known === false) return { known: false, batchRef: null, notices: [] };
    if (typeof a.batchRef !== 'string' || !REF.test(a.batchRef) || !Array.isArray(a.lines) || a.lines.length > 1000) return null;
    const notices: ProviderLineNotice[] = [];
    for (const row of a.lines) {
        if (typeof row !== 'object' || row === null) return null;
        const l = row as Record<string, unknown>;
        const at = typeof l.at === 'string' ? new Date(l.at) : null;
        if (typeof l.noticeId !== 'string' || !REF.test(l.noticeId) || typeof l.endToEndRef !== 'string'
            || (l.state !== 'ACCEPTED' && l.state !== 'REJECTED' && l.state !== 'SETTLED')
            || !at || Number.isNaN(at.getTime())
            || (l.code !== undefined && l.code !== null && (typeof l.code !== 'string' || !/^[A-Z0-9_]{2,40}$/.test(l.code)))
            || (l.providerLineRef !== undefined && l.providerLineRef !== null && (typeof l.providerLineRef !== 'string' || !REF.test(l.providerLineRef)))) return null;
        const code = typeof l.code === 'string' ? l.code : null;
        if (l.state === 'REJECTED' && code === null) return null;
        notices.push({
            noticeId: l.noticeId, endToEndRef: l.endToEndRef, state: l.state, code, at,
            providerLineRef: typeof l.providerLineRef === 'string' ? l.providerLineRef : null,
        });
    }
    return { known: true, batchRef: a.batchRef, notices };
}
