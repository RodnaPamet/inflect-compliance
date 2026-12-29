/**
 * The address a passkey is made on and used at (server only).
 *
 * A browser ties a passkey to a host name (its RP ID) and offers it there and
 * nowhere else. This deployment answers on more than one host, so the RP ID is
 * the host of the request, and a request's host is caller-chosen: it counts
 * only when the deployment itself names it: as its own URL, on `APP_HOSTS`, or
 * as an Infleqt Audit host. Any other host gets no passkeys, and the authenticator app still
 * works there.
 */
import { env } from '@/env';
import { normaliseHost } from '@/lib/edition/brand';
import { auditEditionHosts, requestHost } from '@/lib/edition/request-brand';
import { parseAppHosts } from '@/lib/http/own-hosts';

export interface PasskeyHost {
    /** The WebAuthn RP ID: a bare host name. */
    rpId: string;
    /** The page origins an answer may come from. */
    origins: string[];
}

interface HeaderReader {
    get(name: string): string | null;
}

/** The origins this deployment is served from, by its own configuration. */
function configuredOrigins(): URL[] {
    const own = [env.NEXTAUTH_URL, env.AUTH_URL, env.APP_URL].filter((url): url is string => !!url);
    const listed = [...parseAppHosts(env.APP_HOSTS), ...auditEditionHosts()].map((host) => `https://${host}`);
    return [...own, ...listed].flatMap((url) => {
        try {
            return [new URL(url)];
        } catch {
            return [];
        }
    });
}

/** Browsers run WebAuthn on https and on localhost, and never on an IP address. */
function browserAllows(url: URL): boolean {
    if (/^[\d.]+$/.test(url.hostname)) return false;
    return url.protocol === 'https:' || url.hostname === 'localhost';
}

export function passkeyHostOf(headers: HeaderReader): PasskeyHost | null {
    const host = requestHost(headers);
    if (host === null) return null;
    const origins = configuredOrigins()
        .filter((url) => normaliseHost(url.hostname) === host && browserAllows(url))
        .map((url) => url.origin);
    return origins.length > 0 ? { rpId: host, origins: [...new Set(origins)] } : null;
}
