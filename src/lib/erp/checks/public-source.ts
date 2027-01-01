/**
 * One request to a public source named in code (Inflect Business P30).
 *
 * The address is a literal of the caller, never a workspace's. It goes through
 * `safeFetch` (https, public addresses only, pinned, no redirect), under one
 * deadline for the connection and the body, and the body is dropped at its cap
 * rather than measured after. The agent names no company, person or host.
 *
 * It never throws: whatever goes wrong is a code, because neither source's
 * silence may read as an answer.
 *
 * @module lib/erp/checks/public-source
 */
import { safeFetch } from '@/app-layer/automation/webhook-safety';

export type PublicSourceFailure = 'TIMEOUT' | 'UNREACHABLE' | 'TOO_LARGE';
export type PublicSourceAnswer = { readonly ok: true; readonly status: number; readonly text: string } | { readonly ok: false; readonly code: PublicSourceFailure };

const AGENT = 'InflectBusiness/1.0';

async function cappedText(res: Response, maxBytes: number, signal: AbortSignal): Promise<string | null> {
    if (!res.body) return '';
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    const stop = () => void reader.cancel().catch(() => undefined);
    signal.addEventListener('abort', stop, { once: true });
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (signal.aborted) throw signal.reason;
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) {
                stop();
                return null;
            }
            chunks.push(value);
        }
    } finally {
        signal.removeEventListener('abort', stop);
    }
    return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function askPublicSource(
    url: string, request: { readonly json?: unknown; readonly accept: string }, limits: { readonly timeoutMs: number; readonly maxBytes: number },
): Promise<PublicSourceAnswer> {
    const signal = AbortSignal.timeout(limits.timeoutMs);
    try {
        const res = await safeFetch(url, {
            method: request.json === undefined ? 'GET' : 'POST',
            headers: { accept: request.accept, 'user-agent': AGENT, ...(request.json === undefined ? {} : { 'content-type': 'application/json' }) },
            ...(request.json === undefined ? {} : { body: JSON.stringify(request.json) }),
            signal,
        });
        const text = await cappedText(res, limits.maxBytes, signal);
        return text === null ? { ok: false, code: 'TOO_LARGE' } : { ok: true, status: res.status, text };
    } catch {
        return { ok: false, code: signal.aborted ? 'TIMEOUT' : 'UNREACHABLE' };
    }
}
