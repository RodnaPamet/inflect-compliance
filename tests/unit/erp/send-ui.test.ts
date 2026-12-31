/**
 * How the ERP screens send a change and read its refusal
 * (`src/lib/erp/send-ui.ts`): the server's own sentence, status, reason code
 * and details come back as a value, and nothing the network or a proxy does
 * becomes a throw in a dialog.
 */
import { erpRefusalReasonOf, erpSend, erpSendForm } from '@/lib/erp/send-ui';

const FALLBACK = 'Could not save.';
const realFetch = global.fetch;
const fetchMock = jest.fn();

beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterAll(() => { global.fetch = realFetch; });

const answer = (status: number, body: unknown) =>
    fetchMock.mockResolvedValue({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('sending a change', () => {
    test.each(['POST', 'PATCH', 'PUT'] as const)('%s carries the body as JSON and returns the answer', async (method) => {
        answer(200, { id: 'a' });
        expect(await erpSend('/x', { label: 'Main' }, FALLBACK, method)).toEqual({ ok: true, body: { id: 'a' } });
        expect(fetchMock).toHaveBeenCalledWith('/x', { method, headers: { 'Content-Type': 'application/json' }, body: '{"label":"Main"}' });
    });

    test('a change is a POST unless the caller says otherwise', async () => {
        answer(201, {});
        await erpSend('/x', {}, FALLBACK);
        expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    });

    test('a file goes without a content type, so the browser writes the multipart boundary', async () => {
        answer(200, { ok: 1 });
        const form = new FormData();
        form.set('file', 'day;amount');
        expect(await erpSendForm('/files', form, FALLBACK)).toEqual({ ok: true, body: { ok: 1 } });
        expect(fetchMock).toHaveBeenCalledWith('/files', { method: 'POST', body: form });
    });
});

describe('a refusal', () => {
    test('keeps the sentence, the status, the reason and the details', async () => {
        const details = { reason: 'ERP_STALE_VERSION', latest: { version: 3 } };
        answer(409, { error: { message: 'This match changed.', details } });
        expect(await erpSend('/x', {}, FALLBACK)).toEqual({
            ok: false, message: 'This match changed.', status: 409, reason: 'ERP_STALE_VERSION', details,
        });
    });

    test('a page that is not JSON gives the fallback sentence and still its status', async () => {
        fetchMock.mockResolvedValue({ ok: false, status: 502, json: async () => { throw new SyntaxError('<html>'); } });
        expect(await erpSend('/x', {}, FALLBACK)).toEqual({ ok: false, message: FALLBACK, status: 502, reason: null, details: null });
    });

    test('an answer that never came is status 0, never a throw', async () => {
        fetchMock.mockRejectedValue(new TypeError('network'));
        expect(await erpSendForm('/x', new FormData(), FALLBACK)).toEqual({ ok: false, message: FALLBACK, status: 0, reason: null, details: null });
    });
});

describe('the reason code', () => {
    test('is read from error.details.reason', () => {
        expect(erpRefusalReasonOf({ error: { details: { reason: 'ERP_BANK_SELF_APPROVAL' } } })).toBe('ERP_BANK_SELF_APPROVAL');
    });

    test.each([
        ['no body', null],
        ['a body that is text', 'ERP_STALE_VERSION'],
        ['no error', {}],
        ['an error that is text', { error: 'ERP_STALE_VERSION' }],
        ['no details', { error: { message: 'x' } }],
        ['details as a list', { error: { details: [{ reason: 'ERP_STALE_VERSION' }] } }],
        ['a reason that is not text', { error: { details: { reason: 7 } } }],
        ['a sentence in place of a code', { error: { details: { reason: 'Something went wrong' } } }],
        ['a code longer than any of ours', { error: { details: { reason: `E${'X'.repeat(80)}` } } }],
    ])('is null for %s', (_name, body) => {
        expect(erpRefusalReasonOf(body)).toBeNull();
    });
});
