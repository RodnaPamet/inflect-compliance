/**
 * The name a product edition goes by, and the hosts Infleqt Audit is served on.
 *
 * Pure: no server import, so a client component can hold it. The server reads
 * the configured hosts in `request-brand.ts`.
 *
 * Two different questions are answered here and they must not be merged:
 *
 *   - a WORKSPACE's brand follows its organization's edition (the sidebar,
 *     the workspace's own email);
 *   - a signed-out PAGE's brand follows the host it was asked on (the sign-in
 *     page, an account email), because nobody is signed in to have an edition.
 *
 * A host chooses a name, whether sign-up is offered, and on which address an
 * ordinary workspace opens (`audit-address.ts`). It never decides what a
 * signed-in person may reach: that is the edition gate's.
 */
import type { ProductEdition } from './edition';

export const COMPLIANCE_BRAND_NAME = 'Inflect Compliance';
export const AUDIT_BRAND_NAME = 'Infleqt Audit';
/** The phone top bar's two-letter wordmark for Infleqt Audit. */
export const AUDIT_BRAND_INITIALS = 'IA';

/** Owner decision 2026-12-10: Infleqt Audit is served on its own domain. */
export const DEFAULT_AUDIT_EDITION_HOSTS: readonly string[] = ['audit.infleqt.io'];

export function brandNameFor(edition: ProductEdition): string {
    return edition === 'AUDIT' ? AUDIT_BRAND_NAME : COMPLIANCE_BRAND_NAME;
}

/**
 * A `Host` / `X-Forwarded-Host` value reduced to a bare lowercase host name:
 * the first entry of a proxy chain, without port or trailing dot. Anything
 * that is not a plain DNS name is `null`, never a guess.
 */
export function normaliseHost(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const first = raw.split(',')[0]!.trim().toLowerCase();
    const bare = first.replace(/:\d+$/, '').replace(/\.$/, '');
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(bare)) return null;
    return bare;
}

/**
 * The configured host list. Unset or blank is the default; an entry that is
 * not a plain host name is dropped. Exact names only: no wildcard, no suffix
 * match, so `evil-audit.infleqt.io.example.com` is never an audit host.
 */
export function parseAuditEditionHosts(raw: string | null | undefined): readonly string[] {
    if (!raw || !raw.trim()) return DEFAULT_AUDIT_EDITION_HOSTS;
    const hosts = raw
        .split(',')
        .map((entry) => normaliseHost(entry))
        .filter((entry): entry is string => entry !== null);
    return hosts.length > 0 ? hosts : DEFAULT_AUDIT_EDITION_HOSTS;
}

export function hostIsAuditEdition(
    host: string | null | undefined,
    auditHosts: readonly string[],
): boolean {
    const bare = normaliseHost(host);
    return bare !== null && auditHosts.includes(bare);
}

/**
 * What an account email (verification, password reset) needs of a request's
 * brand. Only a server reader of a CONFIGURED host fills `origin`.
 */
export interface AccountEmailBrand {
    name: string;
    origin?: string;
}

export function accountEmailProductName(brand: AccountEmailBrand | undefined): string {
    return brand?.name ?? COMPLIANCE_BRAND_NAME;
}

/**
 * The origin an account email's link points at: the audit host's when the
 * request came in on one, else the deployment's `APP_URL` (empty when unset,
 * which leaves a relative link, as before).
 */
export function accountEmailOrigin(brand: AccountEmailBrand | undefined, appUrl: string | undefined): string {
    return brand?.origin ?? appUrl ?? '';
}
