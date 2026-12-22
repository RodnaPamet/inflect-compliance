/**
 * The collaboration server's private port (Islestone module A25; Islestone's
 * `tests/unit/collab/internal.test.ts`, sub-phase 4.1b, same licensor; its
 * owner decision 361): one spelling of a signature, 30 seconds, the exact
 * body; and the app's client answering 503 when the server cannot be reached,
 * so a deployment without it changes nothing.
 */
import { CollaborationRefusedError, CollaborationUnavailableError, INTERNAL_MAX_AGE_MS, PageChangeSchema, applyPageChange, signInternalRequest, verifyInternalRequest } from '@/lib/pm/collab/internal';

const NOW = 1_800_000_000_000;
const body = '{"tenantId":"t1","pageId":"p1","actorUserId":"u1","change":{"kind":"replace","contentJson":{"type":"doc"}}}';

describe('the private port', () => {
    it('verifies its own signature over the exact body, fresh', () => {
        const h = signInternalRequest(body, NOW);
        const ts = h['x-inflect-pm-collab-timestamp'];
        const sig = h['x-inflect-pm-collab-signature'];
        expect(verifyInternalRequest(body, ts, sig, NOW + 1_000)).toBe(true);
        expect(verifyInternalRequest(`${body} `, ts, sig, NOW)).toBe(false);
        expect(verifyInternalRequest(body, ts, sig, NOW + INTERNAL_MAX_AGE_MS + 1)).toBe(false);
        expect(verifyInternalRequest(body, String(NOW + 1), sig, NOW)).toBe(false);
        expect(verifyInternalRequest(body, ts, `${sig}A`, NOW)).toBe(false);
        expect(verifyInternalRequest(body, `0${ts}`, sig, NOW)).toBe(false);
        expect(verifyInternalRequest(body, undefined, sig, NOW)).toBe(false);
    });

    it('answers 503 when the server is unset, unreachable or refuses the caller, and 409 when it refuses the content', async () => {
        const change = { tenantId: 't1', pageId: 'p1', actorUserId: 'u1', change: { kind: 'replace' as const, contentJson: { type: 'doc' } } };
        const base = 'http://collab:1235';
        const answering = (status: number) => (async () => new Response('', { status })) as unknown as typeof fetch;
        const never = jest.fn();
        await expect(applyPageChange(change, never as unknown as typeof fetch, undefined)).rejects.toBeInstanceOf(CollaborationUnavailableError);
        expect(never).not.toHaveBeenCalled();
        const refusedConnection = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
        await expect(applyPageChange(change, refusedConnection, base)).rejects.toMatchObject({ status: 503 });
        for (const status of [401, 403, 500]) await expect(applyPageChange(change, answering(status), base)).rejects.toMatchObject({ status: 503 });
        await expect(applyPageChange(change, answering(400), base)).rejects.toBeInstanceOf(CollaborationRefusedError);
        // Operations a canvas does not take (A29a): refused whole, nothing changed.
        await expect(applyPageChange(change, answering(422), base)).rejects.toMatchObject({ status: 409, refusal: 'content' });
        // A version the page does not hold (A27a): refused, and the usecase says it as a 404.
        await expect(applyPageChange(change, answering(404), base)).rejects.toMatchObject({ status: 409, refusal: 'not_found' });
        // A 200 that is not an answer of this port is not taken for one.
        await expect(applyPageChange(change, (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch, base)).rejects.toMatchObject({ status: 503 });

        const seen: string[] = [];
        await applyPageChange(change, (async (url: URL, init: RequestInit) => {
            const headers = init.headers as Record<string, string>;
            seen.push(String(url));
            seen.push(String(verifyInternalRequest(String(init.body), headers['x-inflect-pm-collab-timestamp'], headers['x-inflect-pm-collab-signature'])));
            return new Response('{"applied":true}', { status: 200 });
        }) as unknown as typeof fetch, base);
        expect(seen).toEqual(['http://collab:1235/internal/pages/p1/apply', 'true']);
    });

    it('takes four kinds of change, strictly', () => {
        const base = { tenantId: 't1', pageId: 'p1', actorUserId: 'u1' };
        const replace = { kind: 'replace', contentJson: { type: 'doc' } };
        expect(PageChangeSchema.safeParse({ ...base, change: replace }).success).toBe(true);
        expect(PageChangeSchema.safeParse({ ...base, change: { ...replace, extra: 1 } }).success).toBe(false);
        expect(PageChangeSchema.safeParse({ ...base, change: replace, extra: 1 }).success).toBe(false);
        expect(PageChangeSchema.safeParse({ ...base, change: { kind: 'saveVersion', name: null } }).success).toBe(true);
        expect(PageChangeSchema.safeParse({ ...base, change: { kind: 'saveVersion', name: '' } }).success).toBe(false);
        expect(PageChangeSchema.safeParse({ ...base, change: { kind: 'saveVersion', name: 'x'.repeat(121) } }).success).toBe(false);
        expect(PageChangeSchema.safeParse({ ...base, change: { kind: 'restoreVersion', versionId: 'v1' } }).success).toBe(true);
        expect(PageChangeSchema.safeParse({ ...base, change: { kind: 'restoreVersion', versionId: 'v1', contentJson: {} } }).success).toBe(false);
        const remove = { op: 'remove', ids: ['shape:a'] };
        expect(PageChangeSchema.safeParse({ ...base, change: { kind: 'canvas', operations: [remove] } }).success).toBe(true);
        expect(PageChangeSchema.safeParse({ ...base, change: { kind: 'canvas', operations: [] } }).success).toBe(false);
        expect(PageChangeSchema.safeParse({ ...base, change: { kind: 'canvas', operations: [{ ...remove, extra: 1 }] } }).success).toBe(false);
        expect(PageChangeSchema.safeParse({ ...base, pageId: '../x', change: replace }).success).toBe(false);
    });
});
