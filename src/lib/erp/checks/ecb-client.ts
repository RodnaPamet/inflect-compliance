/**
 * The one request to the European Central Bank (Inflect Business P30.2): its
 * published file of the last ninety days. It is the same request whoever asks,
 * so nothing about a company, a currency or a document leaves.
 *
 * @module lib/erp/checks/ecb-client
 */
import { parseEcbRates, type PublishedRate } from './ecb-rates';
import { askPublicSource } from './public-source';

const ECB_RATES_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml';
const ECB_TIMEOUT_MS = 20_000;
const ECB_MAX_BYTES = 2 * 1024 * 1024;

export type EcbReading = { readonly ok: true; readonly rates: PublishedRate[]; readonly text: string } | { readonly ok: false; readonly code: string };

export async function readEcbRates(): Promise<EcbReading> {
    const answer = await askPublicSource(ECB_RATES_URL, { accept: 'application/xml, text/xml' }, { timeoutMs: ECB_TIMEOUT_MS, maxBytes: ECB_MAX_BYTES });
    if (!answer.ok) return { ok: false, code: answer.code };
    if (answer.status !== 200) return { ok: false, code: 'SERVICE_UNAVAILABLE' };
    const rates = parseEcbRates(answer.text);
    return rates ? { ok: true, rates, text: answer.text } : { ok: false, code: 'UNEXPECTED_ANSWER' };
}
