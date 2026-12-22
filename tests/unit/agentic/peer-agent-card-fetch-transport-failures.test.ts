/**
 * Reading a peer's agent card when the transport misbehaves: with no test seam
 * the guarded fetch is used, a rejected request is refused or timed out by
 * whether the deadline fired, a failed body read is refused, and a bodiless
 * answer is handled without reading anything.
 */
const mockSafeFetch = jest.fn();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    safeFetch: (...args: unknown[]) => mockSafeFetch(...args),
}));

import { fetchAgentCard } from '@/lib/agentic/peer-agent-card-fetch';

const CARD = {
    name: 'Partner Reconciler',
    description: 'Reconciles supplier invoices.',
    url: 'https://agents.partner.example/a2a',
    skills: [{ id: 'reconcile', name: 'Reconcile', description: 'Matches an invoice.' }],
};

beforeEach(() => mockSafeFetch.mockReset());

describe('fetchAgentCard transport', () => {
    it('goes through the guarded fetch when no test seam is given', async () => {
        mockSafeFetch.mockResolvedValue(new Response(JSON.stringify(CARD), { status: 200 }));
        const r = await fetchAgentCard('https://partner.example/.well-known/agent-card.json');
        expect(r.ok).toBe(true);
        expect(mockSafeFetch).toHaveBeenCalledWith(
            'https://partner.example/.well-known/agent-card.json',
            expect.objectContaining({ method: 'GET' }),
        );
    });

    it('refuses a request the egress guard rejects before the deadline', async () => {
        mockSafeFetch.mockRejectedValue(new Error('private address'));
        await expect(fetchAgentCard('https://partner.example/c', {})).resolves.toEqual({
            ok: false,
            reason: 'EGRESS_REFUSED',
        });
    });

    it('calls a request that fails after the deadline a timeout', async () => {
        const fetchImpl = (_url: string, init: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
                init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            });
        await expect(fetchAgentCard('https://partner.example/c', { fetchImpl, timeoutMs: 5 })).resolves.toEqual({
            ok: false,
            reason: 'TIMEOUT',
        });
    });

    it('answers an error status with no body without trying to cancel one', async () => {
        const fetchImpl = jest.fn(async () => new Response(null, { status: 503 }));
        await expect(fetchAgentCard('https://partner.example/c', { fetchImpl })).resolves.toEqual({
            ok: false,
            reason: 'HTTP_ERROR',
        });
    });

    it('refuses a body whose stream fails part way', async () => {
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.error(new Error('connection reset'));
            },
        });
        const fetchImpl = jest.fn(async () => new Response(stream, { status: 200 }));
        await expect(fetchAgentCard('https://partner.example/c', { fetchImpl })).resolves.toEqual({
            ok: false,
            reason: 'EGRESS_REFUSED',
        });
    });

    it('reads a bodiless 200 as empty text, which is not a card', async () => {
        const fetchImpl = jest.fn(async () => new Response(null, { status: 200 }));
        const r = await fetchAgentCard('https://partner.example/c', { fetchImpl });
        expect(r.ok).toBe(false);
        expect(r.ok === false && r.reason).toBe('NOT_JSON');
    });
});
