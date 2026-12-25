/**
 * The synthetic payment provider: in process, no network, no money. What it
 * says is read off the payee's name, so a rehearsal can ask for each case:
 *
 *   `SYN REFUSE …`   the whole batch is refused
 *   `SYN TIMEOUT …`  the batch is taken and the answer is lost
 *   `SYN REJECT …`   this payment is rejected (AC04, a closed account)
 *   `SYN SILENT …`   nothing is said about this payment until it is asked
 *
 * Anything else is accepted.
 *
 * @module lib/erp/payment-provider/synthetic
 */
import type { PaymentProviderAdapter, PaymentRequest, PaymentRequestLine } from './contract';

const says = (l: PaymentRequestLine, word: string): boolean => l.payeeName.toUpperCase().startsWith(`SYN ${word}`);

function answer(request: PaymentRequest, asked: boolean): unknown {
    const at = `${request.executionDay}T06:00:00.000Z`;
    const lines = request.lines
        .filter((l) => asked || !says(l, 'SILENT'))
        .map((l) => ({
            noticeId: `${l.endToEndRef}:${says(l, 'REJECT') ? 'RJCT' : 'ACCP'}`, endToEndRef: l.endToEndRef, at,
            ...(says(l, 'REJECT') ? { state: 'REJECTED', code: 'AC04' } : { state: 'ACCEPTED', providerLineRef: `SYN-${l.endToEndRef}` }),
        }));
    return { known: true, batchRef: `SYN-${request.idempotencyKey}`.slice(0, 120), lines };
}

export const syntheticPaymentProvider: PaymentProviderAdapter = {
    submit: async (request) => {
        if (request.lines.some((l) => says(l, 'REFUSE'))) return { ok: false, failure: 'REFUSED', code: 'BATCH_REFUSED' };
        if (request.lines.some((l) => says(l, 'TIMEOUT'))) return { ok: false, failure: 'TIMEOUT' };
        return { ok: true, value: answer(request, false) };
    },
    statusOf: async (request) => ({ ok: true, value: request.lines.some((l) => says(l, 'REFUSE')) ? { known: false } : answer(request, true) }),
};
