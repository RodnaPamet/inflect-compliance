/**
 * How the ERP screens send a change and read its refusal: the server's own
 * sentence, reason code and details come back, and nothing is ever thrown.
 */
import { erpRefusalReasonOf, erpSend } from '@/lib/erp/send-ui';

const realFetch = global.fetch;
const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
});
afterAll(() => {
    global.fetch = realFetch;
});

const answers = (status: number, body: string) => fetchMock.mockResolvedValueOnce(new Response(body, { status }));
const refusal = (details: unknown, message = 'The month is closed.') => ({ error: { code: 'CONFLICT', message, details } });
const FALLBACK = 'Could not save.';

describe('the reason code of a refusal', () => {
    it('is the one in the error details', () => {
        expect(erpRefusalReasonOf(refusal({ reason: 'ERP_PERIOD_CLOSED' }))).toBe('ERP_PERIOD_CLOSED');
    });

    it.each([
        ['no body', null],
        ['a body that is text', 'ERP_PERIOD_CLOSED'],
        ['no error', {}],
        ['an error that is a sentence', { error: 'ERP_PERIOD_CLOSED' }],
        ['no details', { error: { code: 'CONFLICT' } }],
        ['details that are a list of field problems', refusal([{ reason: 'ERP_PERIOD_CLOSED' }])],
        ['details that are text', refusal('ERP_PERIOD_CLOSED')],
        ['details without a reason', refusal({ field: 'memo' })],
        ['a reason that is a number', refusal({ reason: 7 })],
        ['a reason that is a sentence', refusal({ reason: 'The month is closed.' })],
        ['a reason in lower case', refusal({ reason: 'erp_period_closed' })],
        ['a reason of one letter', refusal({ reason: 'E' })],
        ['a reason too long to be a code', refusal({ reason: 'E'.repeat(65) })],
    ])('is null for %s', (_name, body) => {
        expect(erpRefusalReasonOf(body)).toBeNull();
    });
});

describe('sending a change', () => {
    it('posts JSON unless it is told otherwise, and returns what the server saved', async () => {
        answers(201, '{"id":"j1"}');
        await expect(erpSend('/api/x', { memo: 'm' }, FALLBACK)).resolves.toEqual({ ok: true, body: { id: 'j1' } });
        expect(fetchMock).toHaveBeenCalledWith('/api/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"memo":"m"}' });
        for (const method of ['PATCH', 'PUT'] as const) {
            answers(200, '{}');
            await erpSend('/api/x', {}, FALLBACK, method);
            expect(fetchMock).toHaveBeenLastCalledWith('/api/x', expect.objectContaining({ method }));
        }
    });

    it('is saved also when the answer has no body', async () => {
        answers(200, '');
        await expect(erpSend('/api/x', {}, FALLBACK)).resolves.toEqual({ ok: true, body: null });
    });

    it("returns the server's sentence, its reason and its details", async () => {
        const details = { reason: 'ERP_STALE_VERSION', latest: 4 };
        answers(409, JSON.stringify(refusal(details)));
        await expect(erpSend('/api/x', {}, FALLBACK)).resolves.toEqual({
            ok: false, message: 'The month is closed.', status: 409, reason: 'ERP_STALE_VERSION', details,
        });
    });

    it("says the screen's own sentence when the refusal cannot be read, and keeps its status", async () => {
        answers(502, '<html>Bad gateway</html>');
        await expect(erpSend('/api/x', {}, FALLBACK)).resolves.toEqual({ ok: false, message: FALLBACK, status: 502, reason: null, details: null });
    });

    it('is a refusal with status 0, not a throw, when no answer arrives', async () => {
        fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await expect(erpSend('/api/x', {}, FALLBACK)).resolves.toEqual({ ok: false, message: FALLBACK, status: 0, reason: null, details: null });
    });
});
