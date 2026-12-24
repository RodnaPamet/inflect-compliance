/**
 * WEB BOT AUTH — read somebody ELSE's key directory (Phase 3 of
 * docs/ai-architecture/web-bot-auth.md). Node runtime.
 *
 * The URL was chosen by whoever sent a request to a public page, so this is
 * outbound traffic an anonymous caller steers. Three things bound it:
 *
 *   where   `directoryUrlFrom` admits an https origin on a DNS name and nothing
 *           else, and always reads the ONE well-known path there, so a caller
 *           cannot aim a request at a path of a stranger's site. `safeFetch`
 *           with `publicOnly` then resolves the name, refuses every private
 *           address (whatever a self-hosted deployment allowlists for its own
 *           integrations), pins the connection, and follows no redirect.
 *   what    a byte cap that aborts the transfer, a key cap, and one deadline
 *           over DNS, headers and body together.
 *   how     `createKeyDirectories`: one fetch at a time, a short queue, a
 *   often   per-minute budget for the whole process, concurrent reads of one
 *           directory coalesced, and two capped caches. Past any bound the
 *           answer is "not available", which a caller reads as `unverified`.
 *
 * ── A failed fetch never evicts (D-L1-14) ──
 *
 * A directory read once keeps answering, marked `stale`, while a refresh
 * fails: somebody else's outage is not a revocation. A directory that answers
 * WITHOUT a key is: a revoked key leaves the cache with the next successful
 * read, at most `DIRECTORY_TTL_MS` later.
 *
 * ── What it does not check ──
 *
 * The directory response's own signature (`DIRECTORY_SIGNATURE_TAG`). It proves
 * that the holder of each key agreed to be listed THERE, which stops a site
 * from claiming a stranger's key. `verify.ts` closes the same door from the
 * other side: a request signature counts only when it covers the
 * `signature-agent` that named this directory, so a key's holder has signed the
 * directory's name in every request that is labelled. The draft makes the
 * response signature a SHOULD, and several live operators do not send one.
 *
 * No timer outlives a fetch, and none is set at module scope (CLAUDE.md, #4613):
 * the caches are bounded by count and swept when they are written.
 */
import { checkWebhookUrl, safeFetch, SsrfBlockedError } from '@/app-layer/automation/webhook-safety';

import { DIRECTORY_MEDIA_TYPE, DIRECTORY_PATH } from './directory';
import { ed25519JwkThumbprint, type Ed25519PublicJwk } from './key';

/** DNS, headers and body together. */
export const DIRECTORY_FETCH_TIMEOUT_MS = 5_000;
/** The byte and key caps of the published validator (`http-signature-directory` 0.9.0). */
export const DIRECTORY_MAX_BYTES = 64_000;
export const DIRECTORY_MAX_KEYS = 100;

/** How long a directory answers without being read again: the bound on a revoked key's life here. */
export const DIRECTORY_TTL_MS = 60 * 60_000;
/** A key the cached copy lacks may be a rotation: read again, but not more often than this. */
export const DIRECTORY_MISS_REFETCH_MS = 5 * 60_000;
/** How long a failure is remembered, so a dead host costs one fetch and not one per request. */
export const DIRECTORY_NEGATIVE_TTL_MS = 5 * 60_000;

export const MAX_CACHED_DIRECTORIES = 200;
export const MAX_CACHED_FAILURES = 500;
/** Directories waiting for the one fetch slot. */
export const MAX_WAITING_FETCHES = 4;
/** For the whole process, whoever asks and however many hosts they name. */
export const MAX_FETCHES_PER_MINUTE = 30;

const USER_AGENT = 'InflectCompliance-SignatureVerifier/1.0';

/** A DNS name with at least two labels, the last starting with a letter: no address literal, no single label. */
const DNS_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const X_CHARS = /^[A-Za-z0-9_-]{43}$/;

export interface DirectoryUrl {
    /** The well-known directory URL on that origin: what is fetched, and the cache key. */
    readonly url: string;
    /** `https://<host>`, how an operator is named. */
    readonly origin: string;
}

/**
 * The directory a `Signature-Agent` value names, or `null` for anything but an
 * https origin on a public-looking DNS name at the default port. A path is
 * accepted only when it already is the well-known one.
 */
export function directoryUrlFrom(value: string): DirectoryUrl | null {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== '/' && url.pathname !== DIRECTORY_PATH) return null;
    if (url.hostname.length > 253 || !DNS_NAME.test(url.hostname)) return null;
    const origin = `https://${url.hostname}`;
    return checkWebhookUrl(origin, { publicOnly: true }).ok ? { url: `${origin}${DIRECTORY_PATH}`, origin } : null;
}

export type DirectoryFetchFailure =
    /** The egress guard refused it: a private address, a redirect, a name with no address. */
    | 'refused'
    | 'unreachable'
    | 'timeout'
    | 'http_error'
    | 'wrong_media_type'
    | 'too_large'
    | 'malformed';

/** Keys by RFC 7638 thumbprint, which is the only `keyid` a request may use. */
export type DirectoryKeySet = ReadonlyMap<string, Ed25519PublicJwk>;

export type DirectoryFetchResult =
    | { readonly ok: true; readonly keys: DirectoryKeySet }
    | {
          readonly ok: false;
          readonly reason: DirectoryFetchFailure;
          /** What the directory answered with, for `http_error` only: a 404 and a 503 mean different things. */
          readonly status?: number;
      };

export interface DirectoryFetchOptions {
    readonly timeoutMs?: number;
    /** Test seam. The ONLY path that reaches the network unprotected. */
    readonly fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}

class CapExceeded extends Error {}

/**
 * The Ed25519 keys of a JWKS body, or `null` when it is not one. The index is
 * the thumbprint WE compute: a `kid` is the operator's own label, and an entry
 * of another type, or one that carries a private half, is skipped.
 */
export function parseKeyDirectory(body: string): DirectoryKeySet | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return null;
    }
    const listed = typeof parsed === 'object' && parsed !== null && 'keys' in parsed ? parsed.keys : null;
    if (!Array.isArray(listed) || listed.length > DIRECTORY_MAX_KEYS) return null;
    const keys = new Map<string, Ed25519PublicJwk>();
    for (const entry of listed as unknown[]) {
        if (typeof entry !== 'object' || entry === null) return null;
        const { kty, crv, x, d } = entry as Record<string, unknown>;
        if (kty !== 'OKP' || crv !== 'Ed25519' || d !== undefined || typeof x !== 'string' || !X_CHARS.test(x)) continue;
        if (Buffer.from(x, 'base64url').toString('base64url') !== x) continue;
        const jwk: Ed25519PublicJwk = { kty, crv, x };
        keys.set(ed25519JwkThumbprint(jwk), jwk);
    }
    return keys;
}

async function readCapped(res: Response): Promise<string> {
    const declared = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > DIRECTORY_MAX_BYTES) throw new CapExceeded();
    if (!res.body) return '';
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let out = '';
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return out + decoder.decode();
        total += value.byteLength;
        if (total > DIRECTORY_MAX_BYTES) throw new CapExceeded();
        out += decoder.decode(value, { stream: true });
    }
}

async function transfer(url: string, controller: AbortController, opts: DirectoryFetchOptions): Promise<DirectoryFetchResult> {
    const fail = (reason: DirectoryFetchFailure): DirectoryFetchResult => ({ ok: false, reason });
    const init: RequestInit = {
        method: 'GET',
        headers: { accept: DIRECTORY_MEDIA_TYPE, 'accept-encoding': 'identity', 'user-agent': USER_AGENT },
        signal: controller.signal,
    };
    try {
        const res = opts.fetchImpl ? await opts.fetchImpl(url, init) : await safeFetch(url, init, { publicOnly: true });
        if (res.status !== 200) return { ok: false, reason: 'http_error', status: res.status };
        const mediaType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
        if (mediaType !== DIRECTORY_MEDIA_TYPE) return fail('wrong_media_type');
        const keys = parseKeyDirectory(await readCapped(res));
        return keys ? { ok: true, keys } : fail('malformed');
    } catch (err) {
        if (controller.signal.aborted) return fail('timeout');
        if (err instanceof CapExceeded) return fail('too_large');
        const refused = (err instanceof SsrfBlockedError && err.kind === 'REFUSED') || (err as Error)?.name === 'RedirectNotAllowedError';
        return fail(refused ? 'refused' : 'unreachable');
    } finally {
        // Whatever was not read is not wanted: this closes the connection.
        controller.abort();
    }
}

interface StartedFetch {
    /** Settles by the deadline, whatever the transfer does. Never rejects. */
    readonly result: Promise<DirectoryFetchResult>;
    /**
     * Settles when the transfer itself has let go. A DNS lookup ignores the
     * abort signal and holds one of the process's few resolver threads, so the
     * fetch slot is freed on THIS, not on the deadline.
     */
    readonly released: Promise<unknown>;
}

function startFetch(url: string, opts: DirectoryFetchOptions): StartedFetch {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<DirectoryFetchResult>((resolve) => {
        timer = setTimeout(() => {
            controller.abort();
            resolve({ ok: false, reason: 'timeout' });
        }, opts.timeoutMs ?? DIRECTORY_FETCH_TIMEOUT_MS);
    });
    const work = transfer(url, controller, opts);
    return { result: Promise.race([work, deadline]).finally(() => clearTimeout(timer)), released: work };
}

/**
 * One uncached read of the directory at `url` (a `directoryUrlFrom` result).
 * For an act a person started, such as registering an agent's key directory;
 * anything an anonymous caller can trigger goes through `createKeyDirectories`.
 */
export function fetchKeyDirectory(url: string, opts: DirectoryFetchOptions = {}): Promise<DirectoryFetchResult> {
    return startFetch(url, opts).result;
}

export type DirectoryRead =
    | {
          readonly ok: true;
          readonly keys: DirectoryKeySet;
          /** The last refresh failed and this is the copy read before it. */
          readonly stale: boolean;
      }
    | {
          readonly ok: false;
          /** `busy` and `budget` are OUR bounds, not a fact about the directory. */
          readonly reason: DirectoryFetchFailure | 'busy' | 'budget';
      };

export interface KeyDirectories {
    /** The directory at `url`, looking for `keyid`. Never rejects. */
    read(url: string, want: { readonly keyid: string }): Promise<DirectoryRead>;
}

export interface KeyDirectoriesOptions extends DirectoryFetchOptions {
    /** Milliseconds since the epoch. */
    readonly now?: () => number;
}

function putBounded<V>(map: Map<string, V>, key: string, value: V, max: number): void {
    map.delete(key);
    map.set(key, value);
    for (const oldest of map.keys()) {
        if (map.size <= max) break;
        map.delete(oldest);
    }
}

/** A cached, bounded reader. One per process (`keyDirectories`); a test makes its own. */
export function createKeyDirectories(opts: KeyDirectoriesOptions = {}): KeyDirectories {
    const clock = opts.now ?? Date.now;
    // Insertion order is recency: a hit re-inserts, so the first key is the least recently used.
    const cached = new Map<string, { keys: DirectoryKeySet; readAt: number }>();
    const failed = new Map<string, { reason: DirectoryFetchFailure; until: number }>();
    const inFlight = new Map<string, Promise<DirectoryRead>>();
    let slot: Promise<unknown> = Promise.resolve();
    let starts: number[] = [];

    const fallback = (url: string, reason: Extract<DirectoryRead, { ok: false }>['reason']): DirectoryRead => {
        const copy = cached.get(url);
        return copy ? { ok: true, keys: copy.keys, stale: true } : { ok: false, reason };
    };

    async function refresh(url: string): Promise<DirectoryRead> {
        const previous = slot;
        let release: () => void = () => undefined;
        slot = new Promise<void>((resolve) => {
            release = resolve;
        });
        await previous;
        const started = startFetch(url, opts);
        void started.released.finally(release);
        const result = await started.result;
        if (!result.ok) {
            putBounded(failed, url, { reason: result.reason, until: clock() + DIRECTORY_NEGATIVE_TTL_MS }, MAX_CACHED_FAILURES);
            return fallback(url, result.reason);
        }
        failed.delete(url);
        putBounded(cached, url, { keys: result.keys, readAt: clock() }, MAX_CACHED_DIRECTORIES);
        return { ok: true, keys: result.keys, stale: false };
    }

    return {
        async read(url, { keyid }) {
            const now = clock();
            const copy = cached.get(url);
            if (copy) {
                putBounded(cached, url, copy, MAX_CACHED_DIRECTORIES);
                const good = copy.keys.has(keyid) ? DIRECTORY_TTL_MS : DIRECTORY_MISS_REFETCH_MS;
                if (now - copy.readAt < good) return { ok: true, keys: copy.keys, stale: false };
            }
            const failure = failed.get(url);
            if (failure && now < failure.until) return fallback(url, failure.reason);
            if (failure) failed.delete(url);

            const running = inFlight.get(url);
            if (running) return running;
            // One running, and a few waiting: past that nothing is queued for anybody.
            if (inFlight.size > MAX_WAITING_FETCHES) return fallback(url, 'busy');
            starts = starts.filter((at) => now - at < 60_000);
            if (starts.length >= MAX_FETCHES_PER_MINUTE) return fallback(url, 'budget');
            starts.push(now);

            const reading = refresh(url).finally(() => inFlight.delete(url));
            inFlight.set(url, reading);
            return reading;
        },
    };
}

/** The process's one reader. Its caches are per container, as every rate limit here is. */
export const keyDirectories: KeyDirectories = createKeyDirectories();
