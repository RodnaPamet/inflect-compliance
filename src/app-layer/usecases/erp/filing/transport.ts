/**
 * The direct channels approved for filing: none (Inflect Business P19, U17).
 *
 * On its own so a test can put a channel in its place. Naming a real one is a
 * reviewed change here, once НАП documents it.
 */
import type { ErpPacketService } from '@/lib/erp/filing/contract';

/** What a direct channel would be asked to file. The files are read by the packet's id and hash. */
export interface TransportFiling<S extends ErpPacketService = ErpPacketService> {
    readonly service: S;
    readonly attemptId: string;
    readonly adapterCode: string;
    readonly packetId: string;
    readonly packetHash: string;
    readonly periodLabel: string;
}

export interface FilingTransport<S extends ErpPacketService = ErpPacketService> {
    readonly service: S;
    /** `sent: false` only when nothing left at all. Anything it cannot say for certain it throws. */
    send(filing: TransportFiling<S>): Promise<{ readonly sent: false } | { readonly sent: true; readonly incomingNumber: string }>;
}

/** The direct channel approved for a service, or null. Null for every service while U17 is open. */
export function approvedTransportFor<S extends ErpPacketService>(_service: S): FilingTransport<S> | null {
    return null;
}
