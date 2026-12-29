/**
 * The address a passkey is made on and used at (server only).
 *
 * A browser ties a passkey to a host name (its RP ID). This deployment answers
 * on more than one host, so the RP ID of a new passkey is the host of the
 * request, and a request's host is caller-chosen: it counts only when the
 * deployment itself names it, as its own URL, on `APP_HOSTS`, or as an Infleqt
 * Audit host. Any other host gets no passkeys, and the authenticator app still
 * works there.
 *
 * A passkey made on one of these hosts may answer on the others: the browser
 * allows it once `/.well-known/webauthn` on the passkey's own host lists the
 * page's origin (`passkeyOrigins`). Not every browser and password manager
 * does, so the page can still point to where the passkey was made.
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
    /** The deployment's other hosts, whose passkeys may be asked for here. */
    related: string[];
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

/** Every origin of this deployment a passkey may be made and used on. */
export function passkeyOrigins(): string[] {
    return [...new Set(configuredOrigins().filter(browserAllows).map((url) => url.origin))];
}

export function passkeyHostOf(headers: HeaderReader): PasskeyHost | null {
    const host = requestHost(headers);
    if (host === null) return null;
    const all = passkeyOrigins();
    const hostOf = (origin: string) => normaliseHost(new URL(origin).hostname);
    const origins = all.filter((origin) => hostOf(origin) === host);
    if (origins.length === 0) return null;
    const related = [...new Set(all.map(hostOf))].filter((other): other is string => other !== null && other !== host);
    return { rpId: host, origins, related };
}
