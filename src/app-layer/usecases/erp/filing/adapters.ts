/**
 * How a prepared filing leaves Inflect (Inflect Business P19).
 *
 * It does not, today: НАП documents no programming interface for corporate
 * tax or SAF-T (U17 is open), so `approvedTransportFor` answers `null` for
 * every service and a person signs and uploads the file in the portal. The
 * seam is built and tested with an injected transport so that naming a
 * channel later changes this one answer and none of the rules around it.
 */
import { ConflictError, internal } from '@/lib/errors/types';
import { adapterMatches, filingAdapterFor, type FilingAdapter, type FilingChannel, type TransportUncertainCode } from '@/lib/erp/filing/adapters';
import type { ErpPacketService } from '@/lib/erp/filing/contract';
import { approvedTransportFor, type FilingTransport, type TransportFiling } from './transport';

export const TRANSPORT_TIMEOUT_MS = 30_000;

/** The adapter an attempt was prepared with, or a refusal when it is not its service's own. */
export function adapterOfAttempt(attempt: { readonly filingService: string; readonly adapterCode: string }): FilingAdapter {
    const adapter = filingAdapterFor(attempt.filingService);
    if (!adapter || !adapterMatches(adapter, attempt)) {
        throw new ConflictError('This attempt was prepared for another way of filing. Close it as not sent and prepare a new one.', { reason: 'ERP_FILING_ADAPTER_MISMATCH' });
    }
    return adapter;
}

/**
 * The adapter an attempt's answer is read by: the one its service uses
 * today. The attempt keeps the code of the one it was handed off with, but a
 * file already with НАП is decided whatever changed here since.
 */
export function answerAdapterOf(attempt: { readonly filingService: string }): FilingAdapter {
    const adapter = filingAdapterFor(attempt.filingService);
    if (!adapter) throw internal('An attempt names a service with no adapter.');
    return adapter;
}

/** Which way a new attempt goes. */
export function channelOf(service: ErpPacketService): FilingChannel {
    return approvedTransportFor(service) ? 'APPROVED_API' : 'PORTAL_HANDOFF';
}

/** The transport of an attempt that needs one, its service checked again. */
export function transportOfAttempt(attempt: { readonly filingService: string; readonly attemptChannel: string }): FilingTransport | null {
    if (attempt.attemptChannel === 'PORTAL_HANDOFF') return null;
    const transport = approvedTransportFor(attempt.filingService as ErpPacketService);
    if (!transport) throw new ConflictError('Direct submission is not enabled for this service; use the portal handoff.', { reason: 'ERP_FILING_CHANNEL_NOT_VERIFIED' });
    if (transport.service !== attempt.filingService) {
        throw new ConflictError('This attempt was prepared for another way of filing. Close it as not sent and prepare a new one.', { reason: 'ERP_FILING_ADAPTER_MISMATCH' });
    }
    return transport;
}

/** What is known after a transport was asked. Uncertain unless it is certain that nothing left. */
export type TransportOutcome = { readonly kind: 'NOT_SENT' } | { readonly kind: 'UNCERTAIN'; readonly code: TransportUncertainCode };

/**
 * Ask a transport once, never twice. A timeout, a thrown error and an answer
 * that cannot be read all mean the same: it may have arrived. Even a number
 * is not taken as a receipt, because a person confirms it in the portal.
 */
export async function askTransport(transport: FilingTransport, filing: TransportFiling, timeoutMs = TRANSPORT_TIMEOUT_MS): Promise<TransportOutcome> {
    let timer: NodeJS.Timeout | undefined;
    try {
        const answer: unknown = await Promise.race([
            transport.send(filing),
            new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
        ]);
        if (answer === null) return { kind: 'UNCERTAIN', code: 'NO_ANSWER' };
        const { sent, incomingNumber } = (typeof answer === 'object' ? answer : {}) as { sent?: unknown; incomingNumber?: unknown };
        if (sent === false) return { kind: 'NOT_SENT' };
        return { kind: 'UNCERTAIN', code: sent === true && typeof incomingNumber === 'string' && incomingNumber ? 'ANSWERED_UNCONFIRMED' : 'UNREADABLE_ANSWER' };
    } catch {
        return { kind: 'UNCERTAIN', code: 'NO_ANSWER' };
    } finally {
        clearTimeout(timer);
    }
}
