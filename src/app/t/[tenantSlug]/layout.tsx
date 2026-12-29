import { notFound, redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { unstable_noStore as noStore } from 'next/cache';
import { auth } from '@/auth';
import { PATHNAME_HEADER, PROJECT_GUEST_WITHOUT_MODULE } from '@/lib/auth/guard';
import { workspacesEndedAsGuest } from '@/lib/auth/ended-guest';
import { mfaChallengeSlug } from '@/lib/auth/session-mfa';
import { isWorkspaceMfaRefusal } from '@/lib/auth/workspace-mfa';
import { workspaceOpensAt } from '@/lib/server/audit-host.server';
import { getTenantServerContext } from '@/lib/server/tenant-context.server';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { OfferedPagesProvider } from '@/lib/modules/use-offered-pages';
import { PaletteScopeBridge } from '@/components/command-palette/PaletteScopeBridge';
import { getTenantPlan } from '@/lib/entitlements-server';
import { installableMetadata } from '@/lib/app-manifest';

/**
 * This layout depends on auth cookies and database queries — it can never be statically generated.
 * Without this, Next.js attempts static path generation and crashes during compilation.
 */
export const dynamic = 'force-dynamic';

export const generateMetadata = installableMetadata;

/**
 * Tenant-scoped layout.
 * Resolves tenant context from URL slug and wraps children with TenantProvider.
 * If user has no membership → 404. If the session still owes an MFA code → the challenge.
 *
 * ARCHITECTURAL NOTE: This layout is the security boundary for tenant permission isolation.
 * It uses noStore() + force-dynamic to guarantee per-request freshness — permissions are
 * NEVER served from a stale cache. The client-side SidebarNav filter is a defense-in-depth
 * layer, not the primary gate.
 */
export default async function TenantLayout({
    children,
    params,
}: {
    children: React.ReactNode;
    params: Promise<{ tenantSlug: string }>;
}) {
    // Prevent Next.js from caching this layout's output between different user sessions.
    // Without this, an admin's server-rendered layout can be stale-served to a reader user.
    noStore();

    const { tenantSlug } = await params;

    // Get current user session
    const session = await auth();
    if (!session?.user?.id) {
        // Middleware should have caught this, but guard here too
        notFound();
    }

    // On an Infleqt Audit address, a member's ordinary workspace opens in the
    // main product. Before the MFA challenge below, which would otherwise ask
    // for a code only to send them on.
    const requestHeaders = await headers();
    const pathname = requestHeaders.get(PATHNAME_HEADER);
    const elsewhere = await workspaceOpensAt(requestHeaders, { ...session.user, id: session.user.id }, tenantSlug, pathname);
    if (elsewhere) redirect(elsewhere);

    // Resolve tenant context server-side (throws notFound/forbidden if invalid)
    let serverCtx;
    try {
        serverCtx = await getTenantServerContext({
            tenantSlug,
            userId: session.user.id,
            ssoTenantId: session.user.ssoTenantId,
            signInMethod: session.user.signInMethod,
            entraGateDeniedTenantIds: session.user.entraGateDeniedTenantIds,
            mfa: session.user,
            pathname,
        });
    } catch (err) {
        // The edge sends a pending session to its challenge first; this is the
        // same answer for a request it did not hold. A pending primary holds
        // the whole session, so its challenge comes before this workspace's.
        if (isWorkspaceMfaRefusal(err)) {
            const owed = session.user.mfaPending === true ? mfaChallengeSlug(session.user) : null;
            redirect(`/t/${owed ?? tenantSlug}/auth/mfa`);
        }
        // A guest whose access to their last project ended is told so, not that a page is
        // missing (module map, 8.4g).
        if ((await workspacesEndedAsGuest(session.user.id, session.user.email)).has(tenantSlug)) redirect(PROJECT_GUEST_WITHOUT_MODULE);
        notFound();
    }

    const plan = await getTenantPlan(serverCtx.tenant.id) ?? undefined;

    return (
        <TenantProvider value={{
            userId: session.user.id,
            tenantId: serverCtx.tenant.id,
            tenantSlug: serverCtx.tenant.slug,
            tenantName: serverCtx.tenant.name,
            currencySymbol: serverCtx.tenant.currencySymbol,
            role: serverCtx.role,
            membershipRole: serverCtx.membershipRole,
            plan,
            permissions: serverCtx.permissions,
            appPermissions: serverCtx.appPermissions,
            modules: serverCtx.modules,
            readOnlyModules: serverCtx.readOnlyModules,
            edition: serverCtx.edition,
            assistant: serverCtx.assistant,
        }}>
            <OfferedPagesProvider pages={serverCtx.offeredPages}>
                <PaletteScopeBridge />
                {children}
            </OfferedPagesProvider>
        </TenantProvider>
    );
}

