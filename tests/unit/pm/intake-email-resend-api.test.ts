/**
 * One received email, asked of Resend by its id (Islestone module A9c; Islestone's
 * owner decision 122). Which failures end the message and which are tried again is
 * what the intake job acts on: a missing key, a refused key, an unknown email and an
 * answer that is not one end it; an error of Resend's own does not.
 */
const mockEnv: { PM_RESEND_API_KEY?: string } = {};
jest.mock('@/env', () => ({ env: mockEnv }));

import { RECEIVED_EMAIL_JSON_MAX_BYTES, retrieveReceivedEmail } from '@/lib/pm/intake/email/resend-api';

const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
const realFetch = global.fetch;
beforeEach(() => {
    mockEnv.PM_RESEND_API_KEY = 'test-key';
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterAll(() => {
    global.fetch = realFetch;
});
const answers = (body: unknown, status = 200) => fetchMock.mockResolvedValue(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));

it("asks Resend's own address, follows no redirect and reads the email", async () => {
    answers({
        id: 'em_1', from: 'Ana <ana@example.com>', subject: 'Pump', message_id: '<1@example.com>', text: 'It leaks', html: '<p>It leaks</p>',
        download_url: 'https://files.example.com/em_1', attachments: [{ id: 'a' }, { id: 'b' }], something_new: true,
    });
    expect(await retrieveReceivedEmail('em_1/../../domains')).toEqual({
        id: 'em_1', from: 'Ana <ana@example.com>', subject: 'Pump', messageId: '<1@example.com>', text: 'It leaks', html: '<p>It leaks</p>',
        downloadUrl: 'https://files.example.com/em_1', attachments: 2,
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails/receiving/em_1%2F..%2F..%2Fdomains');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer test-key' } });
});

it('reads an email that says nothing but its id, and a download address under `raw`', async () => {
    answers({ id: 'em_2' });
    expect(await retrieveReceivedEmail('em_2')).toEqual({ id: 'em_2', from: null, subject: null, messageId: null, text: null, html: null, downloadUrl: null, attachments: 0 });
    answers({ id: 'em_3', subject: null, raw: { download_url: 'https://files.example.com/em_3' } });
    expect(await retrieveReceivedEmail('em_3')).toMatchObject({ downloadUrl: 'https://files.example.com/em_3' });
});

it('asks nothing without a key', async () => {
    delete mockEnv.PM_RESEND_API_KEY;
    await expect(retrieveReceivedEmail('em_1')).rejects.toMatchObject({ name: 'ResendTerminalError', code: 'NO_API_KEY' });
    expect(fetchMock).not.toHaveBeenCalled();
});

it.each<[string, unknown, number, string]>([
    ['an email Resend does not know', {}, 404, 'NOT_FOUND'],
    ['a key it does not take', {}, 401, 'UNAUTHORISED'],
    ['a key that may not read this', {}, 403, 'UNAUTHORISED'],
    ['an answer that is not JSON', '<html>', 200, 'MALFORMED'],
    ['an answer that is no email', { object: 'list', data: [] }, 200, 'MALFORMED'],
    ['an answer larger than any email', `{"id":"${'x'.repeat(RECEIVED_EMAIL_JSON_MAX_BYTES)}"}`, 200, 'MALFORMED'],
])('%s is final', async (_what, body, status, code) => {
    answers(body, status);
    await expect(retrieveReceivedEmail('em_1')).rejects.toMatchObject({ name: 'ResendTerminalError', code });
});

it("an error of Resend's own, or none at all, may be tried again", async () => {
    answers({}, 503);
    await expect(retrieveReceivedEmail('em_1')).rejects.toMatchObject({ name: 'Error', message: 'Resend answered 503 for a received email.' });
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(retrieveReceivedEmail('em_1')).rejects.toBeInstanceOf(TypeError);
});
