/**
 * Retrieving a received email from the mail provider: one GET to the fixed host
 * with the deployment's key, and which failures a retry can fix. A terminal one
 * carries its code; a passing one is a plain error the job tries again.
 */
import { RECEIVED_EMAIL_JSON_MAX_BYTES, RESEND_API_ORIGIN, ResendTerminalError, retrieveReceivedEmail } from '@/lib/pm/intake/email/resend-api';

const VARIABLE = 'PM_RESEND_API_KEY';
const KEY = 'a-key-for-this-test';
const realFetch = global.fetch;
const realKey = process.env[VARIABLE];
const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();

beforeEach(() => {
    process.env[VARIABLE] = KEY;
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterAll(() => {
    global.fetch = realFetch;
    if (realKey === undefined) delete process.env[VARIABLE];
    else process.env[VARIABLE] = realKey;
});

const answers = (status: number, body = '') => fetchMock.mockResolvedValue(new Response(body, { status }));
const answersJson = (body: unknown) => answers(200, JSON.stringify(body));

async function refusal(): Promise<unknown> {
    return retrieveReceivedEmail('em_1').then(
        () => null,
        (err: unknown) => err,
    );
}

describe('the request', () => {
    it('is one GET to the fixed host with the key, following no redirect, the id encoded', async () => {
        answersJson({ id: 'em_1' });
        await retrieveReceivedEmail('../domains?x=1');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe(`${RESEND_API_ORIGIN}/emails/receiving/..%2Fdomains%3Fx%3D1`);
        expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/json' } });
        expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it('is not made without a key', async () => {
        delete process.env[VARIABLE];
        expect(await refusal()).toMatchObject({ name: 'ResendTerminalError', code: 'NO_API_KEY' });
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('the email', () => {
    it('is read field by field', async () => {
        answersJson({ id: 'em_1', from: 'ann@sender.example', subject: 'Leak', message_id: '<m1@sender.example>', text: 'Hi', html: '<p>Hi</p>', download_url: 'https://files.example/top', raw: { download_url: 'https://files.example/raw' }, attachments: [{}, {}], extra: 1 });
        expect(await retrieveReceivedEmail('em_1')).toEqual({ id: 'em_1', from: 'ann@sender.example', subject: 'Leak', messageId: '<m1@sender.example>', text: 'Hi', html: '<p>Hi</p>', downloadUrl: 'https://files.example/top', attachments: 2 });
    });

    it('takes the signed address from under `raw` when it is not at the top', async () => {
        answersJson({ id: 'em_1', download_url: null, raw: { download_url: 'https://files.example/raw' } });
        expect((await retrieveReceivedEmail('em_1')).downloadUrl).toBe('https://files.example/raw');
    });

    it.each([
        ['absent', { id: 'em_1' }],
        ['null', { id: 'em_1', from: null, subject: null, message_id: null, text: null, html: null, raw: null, attachments: null }],
        ['an empty `raw`', { id: 'em_1', raw: {} }],
    ])('has null for what is %s, and no attachments', async (_what, body) => {
        answersJson(body);
        expect(await retrieveReceivedEmail('em_1')).toEqual({ id: 'em_1', from: null, subject: null, messageId: null, text: null, html: null, downloadUrl: null, attachments: 0 });
    });
});

describe('a failure', () => {
    it.each([
        [404, 'NOT_FOUND'],
        [401, 'UNAUTHORISED'],
        [403, 'UNAUTHORISED'],
    ])('of status %i is terminal: %s', async (status, code) => {
        answers(status);
        const err = await refusal();
        expect(err).toBeInstanceOf(ResendTerminalError);
        expect(err).toMatchObject({ code });
    });

    it.each([429, 500, 503])('of status %i may pass, so it is no terminal one', async (status) => {
        answers(status);
        const err = await refusal();
        expect(err).toEqual(new Error(`Resend answered ${status} for a received email.`));
        expect(err).not.toBeInstanceOf(ResendTerminalError);
    });

    it('of the network is passed on as it is', async () => {
        const cut = new TypeError('fetch failed');
        fetchMock.mockRejectedValue(cut);
        expect(await refusal()).toBe(cut);
    });

    it.each([
        ['is not JSON', '<html>'],
        ['is larger than an email may be', JSON.stringify({ id: 'em_1', text: 'x'.repeat(RECEIVED_EMAIL_JSON_MAX_BYTES) })],
        ['carries no id', '{}'],
        ['carries an empty id', '{"id":""}'],
        ['carries a field of another type', '{"id":"em_1","subject":5}'],
        ['is no object', 'null'],
    ])('is terminal when the answer %s', async (_what, body) => {
        answers(200, body);
        expect(await refusal()).toMatchObject({ code: 'MALFORMED' });
    });
});
