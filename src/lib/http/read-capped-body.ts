/**
 * Reading a request body under a byte cap.
 *
 * The body is read through its stream and the read ENDS at the cap. A length
 * check after `req.text()` or `req.json()` is not a cap: the whole body is
 * already in memory by the time it can be measured. A declared `content-length`
 * over the cap is a free early refusal, never the check, because a chunked
 * request declares none.
 *
 * The bytes are decoded as UTF-8 and otherwise left exactly as they arrived, so
 * the string is what a signature over the body is verified against.
 */
export type CappedBody = { readonly ok: true; readonly body: string } | { readonly ok: false };

export async function readCappedBody(req: Request, maxBytes: number): Promise<CappedBody> {
    const declared = Number(req.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > maxBytes) return { ok: false };

    const reader = req.body?.getReader();
    if (!reader) return { ok: true, body: '' };

    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false };
        }
        chunks.push(value);
    }
    return { ok: true, body: Buffer.concat(chunks).toString('utf8') };
}
