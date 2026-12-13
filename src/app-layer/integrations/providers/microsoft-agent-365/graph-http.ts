/**
 * The two Microsoft hosts the Agent 365 connection talks to, and the capped
 * body reader every answer from them is read through.
 *
 * Constants, not configuration: no field of the connection names a host, so
 * nothing a tenant writes can point a request somewhere else.
 *
 * @module app-layer/integrations/providers/microsoft-agent-365/graph-http
 */

/** Entra's token endpoint host. */
export const MICROSOFT_LOGIN_ORIGIN = 'https://login.microsoftonline.com';

/** Microsoft Graph. */
export const GRAPH_ORIGIN = 'https://graph.microsoft.com';

/**
 * The body as JSON, or null — read through a byte cap that STOPS at the cap,
 * never `res.json()`, which has buffered the whole body before anything could
 * measure it.
 */
export async function readCappedJson(res: Response, maxBytes: number): Promise<unknown> {
    const declared = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        return null;
    }
    const stream = res.body;
    if (!stream) return null;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => undefined);
                return null;
            }
            text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
        return text ? (JSON.parse(text) as unknown) : null;
    } catch {
        return null;
    }
}
