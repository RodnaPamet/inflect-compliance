/**
 * The origin a sign-in flow runs on: the host the person used, when that host
 * is one this deployment is configured to be served on, and its own configured
 * origin otherwise (owner decision 2026-12-22, Infleqt Audit 5a: every sign-in
 * method works on both domains). `APP_HOSTS` joined the list with the move of
 * the main product to `app.infleqt.io` (docs/runbooks/app-domain-move.md).
 *
 * WHY. A sign-in keeps its state in cookies, and a cookie belongs to the host
 * that set it. Google, Microsoft and a workspace's own SSO send the browser
 * back to a callback address; when that address was always the configured
 * `app.inflect.bg`, a sign-in started on `audit.infleqt.io` came back to a host
 * holding none of its cookies, and every check that binds the round trip to the
 * browser (state, PKCE, the SSO flow seal) refused it.
 *
 * WHY THE LIST, AND NOTHING ELSE. A request's `Host` and `X-Forwarded-Host` are
 * caller-chosen on any request that reaches the app directly, and the origin
 * chosen here becomes a redirect address and an identity provider's callback.
 * So a host is used only when it is EXACTLY one of `AUDIT_EDITION_HOSTS` or
 * `APP_HOSTS` (no wildcard, no suffix); anything else gets the
 * configured origin, as before this module existed. A host never decides what
 * a signed-in person may reach: the organization's edition does.
 */
import type { NextRequest } from 'next/server';

import { env } from '@/env';
import { auditEditionHosts, requestHost } from '@/lib/edition/request-brand';
import { parseAppHosts } from '@/lib/http/own-hosts';
import { publicBaseUrl } from '@/lib/http/public-base-url';

interface HeaderReader {
    get(name: string): string | null;
}

/**
 * `https://<host>` for a request on a configured host; `configured`
 * (unchanged) for every other request.
 */
export function signInOrigin<T extends string | undefined>(
    headers: HeaderReader,
    configured: T,
): string | T {
    const host = requestHost(headers);
    if (host !== null && [...auditEditionHosts(), ...parseAppHosts(env.APP_HOSTS)].includes(host)) {
        return `https://${host}`;
    }
    return configured;
}

/**
 * The base URL a workspace SSO round trip runs on: the configured host
 * the request came in on, else `publicBaseUrl` (the deployment's `APP_URL`).
 * The start route seals the flow into a cookie on the browser's host, so the
 * identity provider's callback has to come back to that same host.
 */
export function signInBaseUrl(req: Pick<NextRequest, 'headers' | 'nextUrl'>): string {
    return signInOrigin(req.headers, undefined) ?? publicBaseUrl(req);
}
