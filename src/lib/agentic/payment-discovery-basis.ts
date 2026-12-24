/**
 * What "no agent was found able to pay without a declaration" rests on.
 *
 * Inflect learns that an agent can pay in one way: a harness scan reads the
 * agent's code and finds a payment-client library in it, and the ingest raises
 * `SPENDING_AGENT_UNDECLARED` for a registered agent with no envelope. So a zero
 * of those findings says something only when a scan LOOKED, and this module is
 * the one rule for whether it did. The monthly evidence
 * (`spending-authority-evidence.ts`) asks it of a month, the governance pack's
 * spending report asks it of today, and both print its sentences.
 *
 * Three answers, and the difference between the first two is the point:
 *
 *   • NOT_RUN: nothing that reads agent code is set up. No scanner holds a
 *     trusted key, or every trusted scanner reported and none of them lists code
 *     as a source. Nobody claimed to have looked.
 *   • INCOMPLETE: something was meant to look and fell short: a scanner that sent
 *     nothing (its sources are unknown, so it may be the one that reads code), a
 *     scan that did not read its sources in full or found no agent, or a scan
 *     under a contract older than `inflect-agent-harness/4`, which reads code but
 *     does not look for payment clients.
 *   • COMPLETE: at least one trusted scanner reads code, and every one that does
 *     read it in full under a contract that looks.
 *
 * A stored scan with no contract id (one ingested before the id was kept) is not
 * known to have looked, so it counts as INCOMPLETE and never as a zero.
 *
 * Client-safe: no server imports.
 */
import {
    HARNESS_CONTRACT_V2,
    HARNESS_CONTRACT_V3,
    HARNESS_CONTRACT_V4,
    HARNESS_CONTRACT_V5,
    HARNESS_CONTRACT_V6,
    HARNESS_CONTRACT_V7,
    type HarnessContractId,
} from './harness-contract-rules';
import type { HarnessScanCompleteness } from './harness-read-model';

/**
 * Whether a report under this contract says which payment clients an agent's code
 * uses. `paymentCapabilities` arrived with `/4`. Exhaustive over the accepted
 * ids, so a contract the package adds does not compile until it is classified.
 */
const LOOKS_FOR_PAYMENT_CLIENTS: Readonly<Record<HarnessContractId, boolean>> = {
    [HARNESS_CONTRACT_V2]: false,
    [HARNESS_CONTRACT_V3]: false,
    [HARNESS_CONTRACT_V4]: true,
    [HARNESS_CONTRACT_V5]: true,
    [HARNESS_CONTRACT_V6]: true,
    [HARNESS_CONTRACT_V7]: true,
};

/** `null`, and any id this build does not know, is not known to have looked. */
export function contractLooksForPaymentClients(contract: string | null): boolean {
    return contract !== null
        && Object.prototype.hasOwnProperty.call(LOOKS_FOR_PAYMENT_CLIENTS, contract)
        && LOOKS_FOR_PAYMENT_CLIENTS[contract as HarnessContractId];
}

/** The source kind that reads agent code, the only one a payment client is seen through. */
const CODE_SOURCE = 'code';

/** One scanner holding a trusted key, with its latest scan, or `null` when it sent none. */
export interface PaymentDiscoveryScanner {
    readonly scannerAgentId: string;
    readonly latest: {
        readonly contract: string | null;
        readonly completeness: HarnessScanCompleteness;
        /** `null` = the stored sources failed re-validation, so what the scan read is unknown. */
        readonly sources: readonly { readonly kind: string; readonly rows: number }[] | null;
    } | null;
}

export type PaymentDiscoveryReasonCode =
    | 'NO_TRUSTED_SCANNER'
    | 'NO_CODE_SOURCE'
    | 'SCANNERS_UNREAD'
    | 'SCANNER_SILENT'
    | 'SOURCES_UNREADABLE'
    | 'SCAN_INCOMPLETE'
    | 'SCAN_EMPTY'
    | 'NO_CODE_READ'
    | 'CONTRACT_DOES_NOT_LOOK';

export interface PaymentDiscoveryReason {
    readonly code: PaymentDiscoveryReasonCode;
    /** The register id of the scanner the reason is about, or `null` when it is about none. */
    readonly scannerAgentId: string | null;
}

export type PaymentDiscoveryState = 'NOT_RUN' | 'INCOMPLETE' | 'COMPLETE';

export interface PaymentDiscoveryBasis {
    readonly state: PaymentDiscoveryState;
    /** Why it is not COMPLETE, in a fixed order; empty exactly when it is. */
    readonly reasons: readonly PaymentDiscoveryReason[];
}

/**
 * The basis for one window's scanners. `truncated` says more scanners hold a
 * trusted key than the caller read, so one that reads code may be missing here.
 */
export function paymentDiscoveryBasis(input: {
    readonly scanners: readonly PaymentDiscoveryScanner[];
    readonly truncated: boolean;
}): PaymentDiscoveryBasis {
    const short: PaymentDiscoveryReason[] = [];
    let codeReaders = 0;
    if (input.truncated) short.push({ code: 'SCANNERS_UNREAD', scannerAgentId: null });

    const scanners = [...input.scanners].sort((a, b) => (a.scannerAgentId < b.scannerAgentId ? -1 : 1));
    for (const { scannerAgentId, latest } of scanners) {
        const fallsShort = (code: PaymentDiscoveryReasonCode) => short.push({ code, scannerAgentId });
        if (latest === null) {
            fallsShort('SCANNER_SILENT');
            continue;
        }
        if (latest.sources === null) {
            fallsShort('SOURCES_UNREADABLE');
            continue;
        }
        const code = latest.sources.find((s) => s.kind === CODE_SOURCE);
        // A scanner that does not read code never claimed to look for a payment
        // client, so its other sources falling short is not this question's gap.
        if (code === undefined) continue;
        codeReaders += 1;
        if (latest.completeness === 'INCOMPLETE') fallsShort('SCAN_INCOMPLETE');
        else if (latest.completeness === 'EMPTY') fallsShort('SCAN_EMPTY');
        else if (code.rows === 0) fallsShort('NO_CODE_READ');
        if (!contractLooksForPaymentClients(latest.contract)) fallsShort('CONTRACT_DOES_NOT_LOOK');
    }

    if (short.length > 0) return { state: 'INCOMPLETE', reasons: short };
    // Zero is never complete: with nobody reading code, "none found" is a
    // statement about nothing, whatever the other sources held.
    if (codeReaders === 0) {
        return {
            state: 'NOT_RUN',
            reasons: [{ code: scanners.length === 0 ? 'NO_TRUSTED_SCANNER' : 'NO_CODE_SOURCE', scannerAgentId: null }],
        };
    }
    return { state: 'COMPLETE', reasons: [] };
}

const REASON_SENTENCE: Readonly<Record<PaymentDiscoveryReasonCode, (scanner: string) => string>> = {
    NO_TRUSTED_SCANNER: () => 'no scanner holds a trusted key',
    NO_CODE_SOURCE: () => 'no scanner reads agent code, which is the only place a payment client is seen',
    SCANNERS_UNREAD: () => 'more scanners hold a trusted key than were read, so one that reads code may be missing here',
    SCANNER_SILENT: (s) => `scanner ${s} holds a trusted key and sent no scan`,
    SOURCES_UNREADABLE: (s) => `what scanner ${s}'s latest scan read could not be re-read from its record`,
    SCAN_INCOMPLETE: (s) => `scanner ${s}'s latest scan did not read all of its sources in full`,
    SCAN_EMPTY: (s) => `scanner ${s}'s latest scan found no agent, and an empty population evidences nothing`,
    NO_CODE_READ: (s) => `scanner ${s}'s latest scan read its code source and found nothing in it`,
    CONTRACT_DOES_NOT_LOOK: (s) =>
        `scanner ${s}'s latest scan is not known to have looked for payment clients (reports do from ${HARNESS_CONTRACT_V4} on)`,
};

/** Every reason as a clause a document can join, in the basis's order. */
export function paymentDiscoveryReasonClauses(basis: PaymentDiscoveryBasis): string[] {
    return basis.reasons.map((r) => REASON_SENTENCE[r.code](r.scannerAgentId ?? ''));
}
