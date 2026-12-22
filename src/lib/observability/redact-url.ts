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

/**
 * Redact sensitive query parameters and path segments from a URL string.
 */
export function redactUrl(url: string): string {
    try {
        const parsed = new URL(url, 'http://placeholder');
        for (const param of SENSITIVE_PARAMS) {
            if (parsed.searchParams.has(param)) {
                parsed.searchParams.set(param, '[Redacted]');
            }
        }
        const maskedPath = maskCapabilitySegments(parsed.pathname);
        // Assigned only when it changed: a URL with nothing to hide stays
        // byte-identical.
        if (maskedPath !== parsed.pathname) parsed.pathname = maskedPath;
        // Return without the placeholder origin if original was relative
        return url.startsWith('http') ? parsed.toString() : `${parsed.pathname}${parsed.search}`;
    } catch {
        return url;
    }
}
