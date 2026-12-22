/**
 * The one way a PM import talks to a source (Islestone module A39c; Islestone's
 * `providers/import/provider-http.ts`, sub-phase 5.5b, same licensor; its owner
 * decisions 719 and 723).
 *
 * Every request goes through Platform's `safeFetch` (private, loopback and
 * metadata addresses refused, the DNS answer pinned, no redirect followed) after
 * an origin check against the hosts an import may reach:
 *
 *   - a Jira Cloud site, `https://<name>.atlassian.net` (`JIRA_SITE_PATTERN`):
 *     the only host a person names, and only in that shape;
 *   - `https://api.atlassian.com`, under `/ex/jira/<cloudId>/` only (a scoped
 *     API token is answered there);
 *   - Atlassian's media origin, `https://api.media.atlassian.com`, reached ONLY
 *     as the one redirect hop an attachment's content answers with
 *     (`downloadFromSource`); a JSON request never goes there.
 *
 * Nothing else is fetched: a link in a description is a link. A JSON answer is
 * read through a capped stream (16 MB a page) and parsed; an attachment is
 * streamed to a file, refused past the workspace's per-file limit.
 *
 * Failures are classified once. A 401, a 403 or Jira's `X-Seraph-LoginReason:
 * AUTHENTICATED_FAILED` is Platform's `IntegrationAuthError` (the import stops,
 * nothing is retried); a 429 is its `IntegrationRateLimitedError` with the
 * `Retry-After`; any other failing status is `ImportSourceHttpError`; a network
 * failure or a timeout is `ImportSourceUnreachableError`; a host outside the list,
 * or a redirect anywhere but the media hop, is `ImportEgressRefusedError`. Nothing
 * of a source's body or an address's path reaches an error message or a log line.
 *
 * `tests/guards/pm-import-egress.test.ts` holds this as the only import module
 * that fetches. Server-only.
 */
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

import { RedirectNotAllowedError, SsrfBlockedError, safeFetch } from '@/app-layer/automation/webhook-safety';
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { JIRA_SITE_PATTERN } from '@/lib/pm/import/jira-site';
import { readCappedBody } from '@/lib/pm/intake/public/capped-body';

export const ATLASSIAN_API_ORIGIN = 'https://api.atlassian.com';
/** Where an attachment's content redirects to (to be read again on Atlassian's own pages before an operator opens Jira). */
export const ATLASSIAN_MEDIA_ORIGIN = 'https://api.media.atlassian.com';

export const IMPORT_SOURCE_TIMEOUT_MS = 30_000;
/** A page of a source's answer, at most. */
export const IMPORT_JSON_MAX_BYTES = 16 * 1024 * 1024;

/** A host outside the list, or a redirect anywhere but the media hop. */
export class ImportEgressRefusedError extends Error {
    constructor(readonly code: 'HOST_NOT_ALLOWED' | 'REDIRECT_REFUSED') {
        super(code === 'HOST_NOT_ALLOWED' ? 'An import request was refused: the host is not one an import may reach.' : 'An import request was refused: the source redirected somewhere an import may not follow.');
        this.name = 'ImportEgressRefusedError';
    }
}

/** The source did not answer: a network failure or a timeout. */
export class ImportSourceUnreachableError extends Error {
    constructor() {
        super('The source did not answer.');
        this.name = 'ImportSourceUnreachableError';
    }
}

/** A status the import cannot use (a 404 on a project, a 5xx): the status only. */
export class ImportSourceHttpError extends Error {
    constructor(readonly status: number) {
        super(`The source answered HTTP ${status}.`);
        this.name = 'ImportSourceHttpError';
    }
}

/** An attachment larger than the bound it was read against. */
export class ImportDownloadTooLargeError extends Error {
    constructor() {
        super('The file is larger than the workspace allows.');
        this.name = 'ImportDownloadTooLargeError';
    }
}

export type ImportOriginKind = 'site' | 'gateway' | 'media';

/** Which of the import's origins `url` is on, or null (https, no credentials, no port, the exact shapes above). */
export function importOriginOf(url: string): ImportOriginKind | null {
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        return null;
    }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (JIRA_SITE_PATTERN.test(u.hostname) && u.origin === `https://${u.hostname}`) return 'site';
    if (u.origin === ATLASSIAN_API_ORIGIN && /^\/ex\/jira\/[0-9a-f-]{8,64}\//i.test(u.pathname)) return 'gateway';
    if (u.origin === ATLASSIAN_MEDIA_ORIGIN) return 'media';
    return null;
}

export interface ImportResponse {
    status: number;
    /** The parsed JSON body, or null for an empty or non-JSON one. */
    json: unknown;
}

async function send(url: string, init: RequestInit): Promise<Response> {
    try {
        return await safeFetch(url, { ...init, signal: AbortSignal.timeout(IMPORT_SOURCE_TIMEOUT_MS) });
    } catch (err) {
        if (err instanceof RedirectNotAllowedError) throw err;
        // A site's name that resolves to a private address is not a source.
        if (err instanceof SsrfBlockedError) throw new ImportEgressRefusedError('HOST_NOT_ALLOWED');
        throw new ImportSourceUnreachableError();
    }
}

/**
 * The classification every import request shares: a refused credential, a
 * throttle, a server error. Platform's errors name an address, so they are given
 * its origin only: never a path, which may carry an issue's key or a filter.
 */
function classify(url: string, res: Response): void {
    const { origin } = new URL(url);
    if (res.headers.get('x-seraph-loginreason')?.toUpperCase().includes('AUTHENTICATED_FAILED')) throw new IntegrationAuthError(res.status, origin);
    if (res.status === 401 || res.status === 403) throw new IntegrationAuthError(res.status, origin);
    if (res.status === 429) {
        const after = Number(res.headers.get('retry-after'));
        throw new IntegrationRateLimitedError(origin, Number.isFinite(after) && after > 0 ? after * 1_000 : null, res.status);
    }
    if (res.status >= 400) throw new ImportSourceHttpError(res.status);
}

/** A JSON request to a Jira site or Atlassian's gateway: the origin checked first, then `safeFetch`, the answer read capped. */
export async function importRequest(
    url: string,
    init: { method: 'GET' | 'POST'; headers?: Record<string, string>; body?: string },
): Promise<ImportResponse> {
    const kind = importOriginOf(url);
    if (kind === null || kind === 'media') throw new ImportEgressRefusedError('HOST_NOT_ALLOWED');
    let res: Response;
    try {
        res = await send(url, { method: init.method, headers: { Accept: 'application/json', ...init.headers }, body: init.body });
    } catch (err) {
        if (err instanceof RedirectNotAllowedError) throw new ImportEgressRefusedError('REDIRECT_REFUSED');
        throw err;
    }
    classify(url, res);
    const text = res.status === 204 ? '' : await readCappedBody(res, IMPORT_JSON_MAX_BYTES);
    let json: unknown = null;
    if (text) {
        try {
            json = JSON.parse(text) as unknown;
        } catch {
            json = null;
        }
    }
    return { status: res.status, json };
}

/** Stream a response's body to `target`, refused (and the file removed) past `maxBytes`. */
async function streamTo(res: Response, target: string, maxBytes: bigint): Promise<bigint> {
    const declared = res.headers.get('content-length');
    if (declared !== null && /^\d+$/.test(declared) && BigInt(declared) > maxBytes) throw new ImportDownloadTooLargeError();
    let total = BigInt(0);
    const { body } = res;
    const counted = async function* () {
        if (!body) return;
        const reader = body.getReader();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                total += BigInt(value.byteLength);
                if (total > maxBytes) throw new ImportDownloadTooLargeError();
                yield value;
            }
        } finally {
            // Nothing after the end; what is left when it stopped early.
            await reader.cancel().catch(() => undefined);
        }
    };
    try {
        // A write that fails (a full volume) rejects here, like a body that breaks off.
        await pipeline(counted, createWriteStream(target, { flags: 'wx', mode: 0o600 }));
    } catch (err) {
        await rm(target, { force: true });
        throw err;
    }
    return total;
}

/**
 * An attachment's bytes, written to `target`: the content URL on
 * the site or the gateway, then at most ONE redirect hop, followed only to
 * Atlassian's media origin and without the source's credential (the media
 * address carries its own token). Any other redirect is refused.
 */
export async function downloadFromSource(url: string, headers: Record<string, string>, target: string, maxBytes: bigint): Promise<bigint> {
    const kind = importOriginOf(url);
    if (kind === null || kind === 'media') throw new ImportEgressRefusedError('HOST_NOT_ALLOWED');
    let res: Response;
    try {
        res = await send(url, { method: 'GET', headers: { Accept: '*/*', ...headers } });
    } catch (err) {
        if (!(err instanceof RedirectNotAllowedError)) throw err;
        let next: string;
        try {
            next = new URL(err.location ?? '', url).toString();
        } catch {
            throw new ImportEgressRefusedError('REDIRECT_REFUSED');
        }
        if (importOriginOf(next) !== 'media') throw new ImportEgressRefusedError('REDIRECT_REFUSED');
        try {
            res = await send(next, { method: 'GET', headers: { Accept: '*/*' } });
        } catch (hop) {
            // A second redirect is never followed.
            if (hop instanceof RedirectNotAllowedError) throw new ImportEgressRefusedError('REDIRECT_REFUSED');
            throw hop;
        }
    }
    classify(url, res);
    if (res.status !== 200) throw new ImportSourceHttpError(res.status);
    return streamTo(res, target, maxBytes);
}
