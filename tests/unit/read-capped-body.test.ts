/**
 * A request body is read under a byte cap, and the read stops at the cap.
 */
import { readCappedBody } from '@/lib/http/read-capped-body';

/** A request whose body is pulled chunk by chunk, counting what was pulled. */
function streamed(chunks: Uint8Array[], headers: Record<string, string> = {}) {
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
        {
            pull(controller) {
                if (pulled >= chunks.length) {
                    controller.close();
                    return;
                }
                controller.enqueue(chunks[pulled]);
                pulled += 1;
            },
            cancel() {
                cancelled = true;
            },
        },
        { highWaterMark: 0 },
    );
    const req = new Request('https://ic.example/hook', {
        method: 'POST',
        body,
        headers,
        duplex: 'half',
    } as RequestInit & { duplex: 'half' });
    return { req, pulled: () => pulled, cancelled: () => cancelled };
}

const bytes = (n: number) => new Uint8Array(n).fill(97);

describe('readCappedBody', () => {
    it('returns a body of exactly the cap', async () => {
        const { req } = streamed([bytes(6), bytes(4)]);
        await expect(readCappedBody(req, 10)).resolves.toEqual({ ok: true, body: 'a'.repeat(10) });
    });

    it('stops at the cap and cancels the rest', async () => {
        const source = streamed(Array.from({ length: 100 }, () => bytes(4)));
        await expect(readCappedBody(source.req, 10)).resolves.toEqual({ ok: false });
        expect(source.pulled()).toBeLessThanOrEqual(4);
        expect(source.cancelled()).toBe(true);
    });

    it('refuses a declared length over the cap without reading', async () => {
        const source = streamed([bytes(1)], { 'content-length': '11' });
        await expect(readCappedBody(source.req, 10)).resolves.toEqual({ ok: false });
        expect(source.pulled()).toBe(0);
    });

    it('does not take a small declared length for the size of the body', async () => {
        const { req } = streamed([bytes(8), bytes(8)], { 'content-length': '5' });
        await expect(readCappedBody(req, 10)).resolves.toEqual({ ok: false });
    });

    it('keeps a character whose bytes arrive in two chunks', async () => {
        const text = Buffer.from('фирма', 'utf8');
        const { req } = streamed([new Uint8Array(text.subarray(0, 3)), new Uint8Array(text.subarray(3))]);
        await expect(readCappedBody(req, 100)).resolves.toEqual({ ok: true, body: 'фирма' });
    });

    it('reads no body as empty text', async () => {
        const req = new Request('https://ic.example/hook', { method: 'POST' });
        await expect(readCappedBody(req, 10)).resolves.toEqual({ ok: true, body: '' });
    });
});
