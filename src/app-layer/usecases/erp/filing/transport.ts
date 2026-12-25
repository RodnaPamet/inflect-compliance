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

/** The approved channel of every service, each decided by name. Null for all of them while U17 is open. */
const APPROVED_TRANSPORTS: { readonly [S in ErpPacketService]: FilingTransport<S> | null } = {
    CIT_ANNUAL_RETURN: null,
    SAF_T: null,
};

/** The direct channel approved for a service, or null. */
export function approvedTransportFor<S extends ErpPacketService>(service: S): FilingTransport<S> | null {
    return APPROVED_TRANSPORTS[service];
}
