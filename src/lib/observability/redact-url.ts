/**
 * What a URL may say once it leaves the request: shared by the Sentry scrubber
 * and the span processor, and free of both SDKs so either can import it.
 */
import { maskCapabilitySegments } from './vital-route';

// ── Sensitive URL query params to redact ──

const SENSITIVE_PARAMS = new Set([
    'code', 'state', 'token', 'access_token', 'refresh_token',
    'id_token', 'client_secret', 'secret', 'SAMLResponse', 'RelayState',
    // The vendor-assessment page's link parameter.
    't',
]);

const IS_URL = /^(?:\/|https?:\/\/)/i;

/**
 * Redact sensitive query parameters and path segments from a URL string. A
 * parameter that names another page (`?next=/invite/…`) is redacted the same way.
 */
export function redactUrl(url: string): string {
    try {
        const parsed = new URL(url, 'http://placeholder');
        let redacted = false;
        for (const [name, value] of [...parsed.searchParams]) {
            const safe = SENSITIVE_PARAMS.has(name) ? '[Redacted]' : IS_URL.test(value) ? redactUrl(value) : value;
            if (safe === value) continue;
            parsed.searchParams.set(name, safe);
            redacted = true;
        }
        const maskedPath = maskCapabilitySegments(parsed.pathname);
        if (maskedPath !== parsed.pathname) {
            parsed.pathname = maskedPath;
            redacted = true;
        }
        // A URL with nothing to hide stays byte-identical.
        if (!redacted) return url;
        // Return without the placeholder origin if original was relative
        return url.startsWith('http') ? parsed.toString() : `${parsed.pathname}${parsed.search}`;
    } catch {
        return url;
    }
}

/** A span or transaction name (`GET /path`, `fetch GET https://…`) with each URL in it redacted. */
export function redactUrlsInText(text: string): string {
    if (!text.includes('/')) return text;
    return text
        .split(' ')
        .map((part) => (IS_URL.test(part) ? redactUrl(part) : part))
        .join(' ');
}

/** Span attributes that hold nothing but a query string or a fragment. */
const QUERY_ATTRIBUTES = ['url.query', 'url.fragment', 'http.query', 'http.fragment'] as const;

/**
 * Redact every URL among a span's attributes, in place. Asked of each string
 * rather than of a list of names, because an SDK chooses the names and changes
 * them.
 */
export function redactSpanData(attributes: Record<string, unknown>): void {
    for (const key of QUERY_ATTRIBUTES) delete attributes[key];
    for (const [key, value] of Object.entries(attributes)) {
        if (typeof value === 'string') attributes[key] = redactUrlsInText(value);
    }
}
