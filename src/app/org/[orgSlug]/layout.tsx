import { notFound, redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { PATHNAME_HEADER } from '@/lib/auth/guard';
import { AUDIT_BRAND_INITIALS } from '@/lib/edition/brand';
import { editionAdmitsOrgPath, orgEditionHome } from '@/lib/edition/edition';
import { frameHelpHref } from '@/lib/edition/help-links';
import { unstable_noStore as noStore } from 'next/cache';
import { getLocale, getTranslations } from 'next-intl/server';
import { auth } from '@/auth';
import { challengeSlugOf, isWorkspaceMfaRefusal } from '@/lib/auth/workspace-mfa';
import { mfaChallengeSlug } from '@/lib/auth/session-mfa';
import { organizationOpensAt } from '@/lib/server/audit-host.server';
import { getOrgServerContext } from '@/lib/server/org-context.server';
import { moduleFlagsAdmittedByEdition, orgModuleFlags } from '@/lib/server/org-modules.server';
import { OrgProvider } from '@/lib/org-context-provider';
import { AppShell } from '@/components/layout/AppShell';
import { CommandPaletteTopBarButton } from '@/components/command-palette';
import { ClientProviders } from '@/components/layout/ClientProviders';
import { installableMetadata } from '@/lib/app-manifest';

/**
 * Epic O-4 — organization-scoped layout.
 *
 * Two-stage resolution (mirrors the tenant layout pair at
 * `src/app/t/[tenantSlug]/layout.tsx` + `…/(app)/layout.tsx`,
 * collapsed into one because the org tree doesn't need a separate
 * (app) route group yet):
 *
 *   1. `auth()` — resolve the NextAuth session. Middleware should
 *      have caught unauthenticated requests already, but redirect to
 *      `/login` here too as a defence-in-depth gate (the tenant layout
 *      pattern does the same).
 *
 *   2. `getOrgServerContext({ orgSlug, userId, ssoTenantId, mfa })` — verifies the user
 *      has an `OrgMembership` for this org. Throws `NotFoundError`
 *      (org slug doesn't exist) or `ForbiddenError` (user isn't a
 *      member, or it still owes an MFA code, which goes to the
 *      challenge). The first two collapse to `notFound()` here so non-members get
 *      the standard 404 surface — same anti-enumeration posture as
 *      the API-layer `getOrgCtx`.
 *
 * `noStore()` + `dynamic = 'force-dynamic'` guarantee per-request
 * freshness so an admin's permission state never leaks to a reader
 * via a stale cache (same rationale as the tenant layout).
 */
export const dynamic = 'force-dynamic';

export const generateMetadata = installableMetadata;

export default async function OrgLayout({
    children,
    params,
}: {
    children: React.ReactNode;
    params: Promise<{ orgSlug: string }>;
}) {
    noStore();

    const { orgSlug } = await params;

    const session = await auth();
    if (!session?.user?.id) {
        redirect('/login');
    }

    let orgCtx;
    try {
        orgCtx = await getOrgServerContext({
            orgSlug,
            userId: session.user.id,
            ssoTenantId: session.user.ssoTenantId,
            mfa: session.user,
        });
    } catch (err) {
        // A code still owed: the challenge, not a 404. The refusal is asked
        // before the slug is looked up, so it says nothing about the org.
        const challenge = isWorkspaceMfaRefusal(err)
            ? (mfaChallengeSlug(session.user) ?? challengeSlugOf(err))
            : null;
        if (challenge) redirect(`/t/${challenge}/auth/mfa`);
        // NotFoundError | ForbiddenError both → standard 404 surface.
        // Anti-enumeration: a non-member sees the same 404 as a
        // missing slug.
        notFound();
    }

    // On an Infleqt Audit address, an organization that is not an audit firm
    // opens in the main product.
    const requestHeaders = await headers();
    const pathname = requestHeaders.get(PATHNAME_HEADER);
    const elsewhere = organizationOpensAt(requestHeaders, orgCtx.organization.slug, orgCtx.edition, pathname);
    if (elsewhere) redirect(elsewhere);

    // An audit firm's console keeps its clients, people, settings and audit
    // log (Infleqt Audit 1a). With no path to judge, an audit firm's page is
    // refused, as the workspace layout refuses one.
    if (orgCtx.edition === 'AUDIT') {
        if (!pathname || !editionAdmitsOrgPath(orgCtx.edition, pathname)) {
            redirect(orgEditionHome(orgCtx.organization.slug));
        }
    }

    const tc = await getTranslations('common');
    const tNav = await getTranslations('nav');
    // The modules the organization holds (P01.4), as far as its edition
    // admits their pages: the sidebar's module switcher lists them. No module
    // named anywhere reads nothing.
    const modules = moduleFlagsAdmittedByEdition(await orgModuleFlags(orgCtx.organization.id), orgCtx.edition, orgCtx.organization.slug);

    return (
        <OrgProvider
            value={{
                organizationId: orgCtx.organization.id,
                orgSlug: orgCtx.organization.slug,
                orgName: orgCtx.organization.name,
                role: orgCtx.role,
                permissions: orgCtx.permissions,
                edition: orgCtx.edition,
                modules,
            }}
        >
            <AppShell
                variant="org"
                user={{
                    name: session.user.name,
                    email: session.user.email,
                    image: session.user.image,
                    memberships: session.user.memberships,
                    // The switcher's organizations section, here as in a workspace.
                    orgMemberships: session.user.orgMemberships,
                }}
                appName={tc('appName')}
                // Infleqt Audit's wordmark, as in the firm's workspaces (0d).
                brand={
                    orgCtx.edition === 'AUDIT'
                        ? { initials: AUDIT_BRAND_INITIALS, ariaLabel: tNav('brandHomeAuditNamed', { initials: AUDIT_BRAND_INITIALS }) }
                        : undefined
                }
                // The palette's touch trigger (#5821), phone-only. No assistant
                // here: it is mounted by the tenant layout alone.
                topBarActions={<CommandPaletteTopBarButton />}
                // The account menu's Help row: the audit firm's guides (5b),
                // in the language the page is rendered in.
                helpHref={frameHelpHref(orgCtx.edition, await getLocale())}
            >
                <ClientProviders>{children}</ClientProviders>
            </AppShell>
        </OrgProvider>
    );
}
