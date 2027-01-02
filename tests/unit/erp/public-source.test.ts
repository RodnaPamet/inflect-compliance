/**
 * The two requests ERP makes to public services (Inflect Business P30): where
 * they go, all that is in them, and that no failure reads as an answer.
 */
import { safeFetch } from '@/app-layer/automation/webhook-safety';
import { readEcbRates } from '@/lib/erp/checks/ecb-client';
import { ERP_ECB_RATES_ACTIVE, ERP_VIES_LOOKUP_ACTIVE } from '@/lib/erp/checks/lookup-brake';
import { askPublicSource } from '@/lib/erp/checks/public-source';
import { askVies } from '@/lib/erp/checks/vies-client';

jest.mock('@/app-layer/automation/webhook-safety', () => ({ safeFetch: jest.fn() }));
const fetched = jest.mocked(safeFetch);
const DE = { country: 'DE', number: '123456789' };
const BG = { country: 'BG', number: '200000613' };
beforeEach(() => fetched.mockReset());

// The owner released both on 2027-01-01 (U33). Stopping one again moves this expectation with it.
it('ships with both look-ups on', () => {
    expect([ERP_VIES_LOOKUP_ACTIVE, ERP_ECB_RATES_ACTIVE]).toEqual([true, true]);
});


it('asks VIES with two VAT numbers, and its headers name nobody', async () => {
    fetched.mockResolvedValue(new Response('{}', { status: 200 }));
    await askVies(DE, BG);
    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe('https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number');
    expect(JSON.parse(String(init?.body))).toEqual({ countryCode: 'DE', vatNumber: '123456789', requesterMemberStateCode: 'BG', requesterNumber: '200000613' });
    expect(init?.headers).toEqual({ accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'InflectBusiness/1.0' });
});

it('asks the bank for the same file whoever asks', async () => {
    fetched.mockResolvedValue(new Response('<html/>', { status: 200 }));
    expect(await readEcbRates()).toEqual({ ok: false, code: 'UNEXPECTED_ANSWER' });
    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml');
    expect(init?.body).toBeUndefined();
    expect(init?.method).toBe('GET');
});

it('reads no rates from an error page', async () => {
    fetched.mockResolvedValue(new Response('down', { status: 503 }));
    expect(await readEcbRates()).toEqual({ ok: false, code: 'SERVICE_UNAVAILABLE' });
});

it('turns a refused connection, a slow answer and a huge one into codes', async () => {
    fetched.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    expect((await askVies(DE, BG)).reading).toMatchObject({ outcome: 'UNKNOWN', serviceCode: 'UNREACHABLE' });

    fetched.mockImplementationOnce((_url, init) => new Promise((_res, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))));
    expect(await askPublicSource('https://example.org/', { accept: '*/*' }, { timeoutMs: 20, maxBytes: 10 })).toEqual({ ok: false, code: 'TIMEOUT' });

    // The headers come at once and the body never ends: the deadline still holds.
    fetched.mockResolvedValueOnce(new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(2)) })));
    expect(await askPublicSource('https://example.org/', { accept: '*/*' }, { timeoutMs: 20, maxBytes: 10 })).toEqual({ ok: false, code: 'TIMEOUT' });

    fetched.mockResolvedValueOnce(new Response('x'.repeat(11)));
    expect(await askPublicSource('https://example.org/', { accept: '*/*' }, { timeoutMs: 1000, maxBytes: 10 })).toEqual({ ok: false, code: 'TOO_LARGE' });
});
