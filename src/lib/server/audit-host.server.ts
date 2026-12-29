/**
 * The page gates of an Infleqt Audit address: where a workspace's or an
 * organization's page opens instead of here (`src/lib/edition/audit-address.ts`
 * has the rule and the reason). The workspace layout and the organization
 * layout ask them, once per request.
 */
import { extractTenantSlugFromPath, isMfaAllowedPath } from '@/lib/auth/guard';
import { readSignInDestinations, workspaceHome } from '@/lib/auth/sign-in-destinations';
import { auditDestinations, mainProductOrigin, type HeaderReader } from '@/lib/edition/audit-address';

/**
 * Where a workspace's page opens instead, or `null` to show it here.
 *
 * Only for a member: anybody else gets the answer they always got, so the
 * address says nothing about a workspace that is not theirs.
 *
 * The second-factor pages stay for somebody who also has an audit firm or a
 * client. The code is owed to their FIRST workspace, which can be an ordinary
 * one, so sending them away from it would keep them out of the firm for good.
 * Somebody with ordinary workspaces only is sent on before the code is asked:
 * nothing waits for them here.
 */
export async function workspaceOpensAt(
    headers: HeaderReader,
    viewer: { id: string; ssoTenantId?: string | null; entraGateDeniedTenantIds?: readonly string[] | null },
    tenantSlug: string,
    pathname: string | null,
): Promise<string | null> {
    const origin = mainProductOrigin(headers);
    if (origin === null) return null;
    const all = await readSignInDestinations(viewer.id, viewer.ssoTenantId, viewer.entraGateDeniedTenantIds);
    const here = all.workspaces.find((w) => w.slug === tenantSlug);
    if (!here || here.edition === 'AUDIT') return null;
    if (pathname && isMfaAllowedPath(pathname) && extractTenantSlugFromPath(pathname) === tenantSlug) {
        const audit = auditDestinations(all);
        return audit.workspaces.length + audit.organizations.length > 0 ? null : `${origin}/`;
    }
    return `${origin}${pathname ?? workspaceHome(here)}`;
}

/** Where an organization's page opens instead, or `null` to show it here. */
export function organizationOpensAt(headers: HeaderReader, orgSlug: string, edition: string, pathname: string | null): string | null {
    if (edition === 'AUDIT') return null;
    const origin = mainProductOrigin(headers);
    return origin === null ? null : `${origin}${pathname ?? `/org/${orgSlug}`}`;
}
