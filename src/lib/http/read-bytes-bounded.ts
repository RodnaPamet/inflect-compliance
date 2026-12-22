/**
 * Read a response's bytes up to a limit, for a file another service serves.
 *
 * The body is counted as it arrives and the transfer is cancelled the moment it
 * passes the limit. A length check after `res.arrayBuffer()` would come once the
 * whole file is in memory. The declared `content-length` is only a free early
 * refusal: the other side states it, and a chunked response has none.
 */
export async function readBytesBounded(res: Response, maxBytes: number): Promise<ArrayBuffer | null> {
    const declared = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        return null;
    }
    if (!res.body) return new ArrayBuffer(0);

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return null;
        }
        chunks.push(value);
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes.buffer;
}
