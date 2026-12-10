/**
 * Which product a request's HOST belongs to (server only).
 *
 * Read for signed-out surfaces: the sign-in page's name, whether it offers
 * sign-up, and the name and link origin of an account email. The host comes
 * from `X-Forwarded-Host` (the reverse proxy's) and then `Host`, the order
 * `resolvePublicOrigin` reads them in.
 *
 * The audit origin is returned ONLY for a host on the configured list. A
 * request's host is caller-chosen, so it is never put in an email link
 * unless the deployment itself names it.
 */
import { env } from '@/env';
import {
    AUDIT_BRAND_NAME,
    COMPLIANCE_BRAND_NAME,
    hostIsAuditEdition,
    normaliseHost,
    parseAuditEditionHosts,
} from './brand';
import type { ProductEdition } from './edition';

interface HeaderReader {
    get(name: string): string | null;
}

export interface RequestBrand {
    edition: ProductEdition;
    name: string;
    /**
     * Whether a person may create a workspace from this host's sign-in page.
     * Infleqt Audit is invitation-only: a firm is set up by the operator and
     * a client is invited by the firm (owner decisions 2026-12-10).
     */
    selfSignUpOffered: boolean;
    /** `https://<host>` for an audit host; absent for every other host. */
    origin?: string;
}

export function auditEditionHosts(): readonly string[] {
    return parseAuditEditionHosts(env.AUDIT_EDITION_HOSTS);
}

export function requestHost(headers: HeaderReader): string | null {
    return normaliseHost(headers.get('x-forwarded-host')) ?? normaliseHost(headers.get('host'));
}

export function brandForRequest(headers: HeaderReader): RequestBrand {
    const host = requestHost(headers);
    if (host !== null && hostIsAuditEdition(host, auditEditionHosts())) {
        return {
            edition: 'AUDIT',
            name: AUDIT_BRAND_NAME,
            selfSignUpOffered: false,
            origin: `https://${host}`,
        };
    }
    return { edition: 'COMPLIANCE', name: COMPLIANCE_BRAND_NAME, selfSignUpOffered: true };
}
