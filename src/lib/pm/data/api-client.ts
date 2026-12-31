/**
 * The PM module's write helper (Islestone module A3; Islestone's
 * `src/lib/data/api-client.ts` `apiSend`, itself edited from this
 * repository's `src/lib/api-client.ts`): one call for POST, PUT, PATCH and
 * DELETE that can carry `If-Match` (a work item's versioned write names the
 * version the person saw), answering every non-2xx with this repository's
 * `ApiClientError` read from the API envelope `{ error: { code, message,
 * requestId, details } }`. Reads go through `useTenantSWR`; the one here asks
 * for a status alone.
 */
import { ApiClientError } from '@/lib/api-client';
import { noteUnauthorized } from '@/lib/auth/session-expiry';

export { ApiClientError };

/** The refusal's machine reason (`details.reason`), when the server named one. */
export function refusalReasonOf(err: unknown): string | undefined {
    if (!(err instanceof ApiClientError)) return undefined;
    const d = err.details;
    if (d && typeof d === 'object' && 'reason' in d && typeof (d as { reason: unknown }).reason === 'string') return (d as { reason: string }).reason;
    return undefined;
}

async function refuse(res: Response): Promise<never> {
    let code = 'UNKNOWN';
    let message = `Request failed with status ${res.status}`;
    let details: unknown;
    let requestId: string | undefined;
    let reason: string | undefined;
    try {
        const body: unknown = await res.json();
        const envelope = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
        if (typeof envelope === 'object' && envelope !== null) {
            const fields = envelope as Record<string, unknown>;
            // A blank string is absent, not a message (#3984).
            const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value : undefined);
            code = text(fields.code) ?? code;
            reason = text(fields.message);
            message = reason ?? message;
            requestId = text(fields.requestId);
            details = fields.details;
        }
    } catch {
        // A body that is not JSON keeps the status-only message.
    }
    noteUnauthorized(res.status, res.url);
    throw new ApiClientError(message, code, res.status, details, requestId, reason);
}

export interface PmSendOptions {
    /** The version the write was based on, sent as `If-Match: "<n>"`. */
    ifMatch?: number;
    signal?: AbortSignal;
}

/** POST, PUT, PATCH or DELETE with an optional JSON body; the parsed body, or `undefined` for an empty answer. */
export async function pmSend<T = unknown>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, options: PmSendOptions = {}): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.ifMatch !== undefined) headers['If-Match'] = `"${options.ifMatch}"`;
    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: options.signal });
    if (!res.ok) await refuse(res);
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
}

/** POST a file as the request's body, which the server reads as it arrives; the parsed answer. */
export async function pmSendFile<T>(url: string, file: File, contentType: string): Promise<T> {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': contentType }, body: file });
    if (!res.ok) await refuse(res);
    return (await res.json()) as T;
}

/**
 * The status a stream's address answers with, or `null` when nothing answers: what an `EventSource` does not say of a
 * refusal (#6909). The body is not read, so the caller aborts `signal` once it has the answer.
 */
export async function pmStatusOf(url: string, signal: AbortSignal): Promise<number | null> {
    try {
        const { status } = await fetch(url, { headers: { Accept: 'text/event-stream' }, cache: 'no-store', signal });
        noteUnauthorized(status, url);
        return status;
    } catch {
        return null;
    }
}
