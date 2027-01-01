/**
 * The one request to VIES (Inflect Business P30.1). Two VAT numbers leave and
 * nothing else; whatever comes back is read by `readViesAnswer`.
 *
 * @module lib/erp/checks/vies-client
 */
import { askPublicSource } from './public-source';
import { readViesAnswer, viesRequestBody, type ViesNumber, type ViesReading } from './vies-answer';

const VIES_CHECK_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';

/** A member state may be slow; a person is waiting. */
export const VIES_TIMEOUT_MS = 20_000;
const VIES_MAX_BYTES = 64 * 1024;

/** The reading, and the answer as it came (null when none did). */
export async function askVies(asked: ViesNumber, requester: ViesNumber | null): Promise<{ reading: ViesReading; text: string | null }> {
    const answer = await askPublicSource(VIES_CHECK_URL, { json: viesRequestBody(asked, requester), accept: 'application/json' }, { timeoutMs: VIES_TIMEOUT_MS, maxBytes: VIES_MAX_BYTES });
    if (!answer.ok) {
        return { reading: { outcome: 'UNKNOWN', serviceCode: answer.code, consultationNumber: null, answeredOn: null, traderName: null, traderAddress: null }, text: null };
    }
    return { reading: readViesAnswer(answer.status, answer.text, asked, requester !== null), text: answer.text };
}
