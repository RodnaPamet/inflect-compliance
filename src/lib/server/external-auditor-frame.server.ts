/**
 * The `(app)` frame refuses an External auditor (#6041).
 *
 * The owner decided on 2026-12-02 that the external-audit screens get a frame
 * of their own beside `(app)` (`src/app/t/[tenantSlug]/external-audit/`, Step
 * 14). So the product's frame — its sidebar, bell, assistant and every page
 * under it — is never an External auditor's, whatever the path, with one
 * exception: the MFA challenge and enrolment pages, which live under `(app)`
 * and which the edge sends a pending session to before anything else. Refusing
 * those would bounce the two redirects off each other for ever.
 *
 * The same holds for a Client (Infleqt Audit 2a, #6231), whose screens are
 * their own frame at `src/app/t/[tenantSlug]/client/`: `appFrameRefusalHome`
 * names the home each confined role is sent to.
 *
 * A project's guest (module map, 8.4f) opens the module's listed pages
 * (`projectGuestPageAccess`), which stand under `(app)` as everybody's do, and nothing
 * else of it. What is drawn round them is a frame of the guest's own (`GuestFrame`,
 * 8.4g), so the layout asks {@link isGuestViewer} before it draws the product's.
 *
 * A BACKSTOP. The edge refuses the role first, on every request, client
 * navigations included (a layout does not re-run on one); this catches a claim
 * the edge could not read (capped at sign-in) on a full page load.
 */
import type { Role } from '@prisma/client';
import { clientHome, externalAuditHome, extractTenantSlugFromPath, isMfaAllowedPath, PATHNAME_HEADER, projectGuestHome, PROJECT_GUEST_WITHOUT_MODULE } from '@/lib/auth/guard';
import { projectGuestPageAccess } from '@/lib/auth/project-guest';
import { resolveTenantContext } from '@/lib/tenant-context';

export interface AppFrameViewer {
    userId: string;
    tenantSlug: string;
    /** The session's membership claim (capped; may be absent). */
    memberships?: ReadonlyArray<{ slug: string; role: Role | string }> | null;
}

/** The role the viewer holds in `tenantSlug`: the claim's, else the database's. */
async function membershipRoleIn(viewer: AppFrameViewer): Promise<string | null> {
    const claimed = viewer.memberships?.find((m) => m.slug === viewer.tenantSlug);
    if (claimed) return claimed.role;
    try {
        const ctx = await resolveTenantContext({ tenantSlug: viewer.tenantSlug }, viewer.userId);
        return ctx.membership.role;
    } catch {
        // Not a member: the tenant layout above has already refused them.
        return null;
    }
}

/** Whether the viewer is a guest of a project here: their frame is `GuestFrame`, on every page they may open. */
export async function isGuestViewer(viewer: AppFrameViewer): Promise<boolean> {
    return (await membershipRoleIn(viewer)) === 'PROJECT_GUEST';
}

/** Is `pathname` one of THIS tenant's MFA pages? A missing path is not. */
export function isOwnMfaPage(pathname: string | null | undefined, tenantSlug: string): boolean {
    if (!pathname || !isMfaAllowedPath(pathname)) return false;
    return extractTenantSlugFromPath(pathname) === tenantSlug;
}

/** The home of each role the `(app)` frame is not for, a guest's listed pages aside. */
const CONFINED_ROLE_HOME: Readonly<Record<string, (tenantSlug: string) => string>> = {
    EXTERNAL_AUDITOR: externalAuditHome,
    CLIENT: clientHome,
    PROJECT_GUEST: projectGuestHome,
};

/**
 * Where the `(app)` frame must send this viewer, or `null` when it is theirs:
 * the confined role's own home, unless the page is one of this tenant's MFA
 * pages, or a guest's and one the module lists for guests.
 */
export async function appFrameRefusalHome(viewer: AppFrameViewer): Promise<string | null> {
    const role = await membershipRoleIn(viewer);
    const home = role ? CONFINED_ROLE_HOME[role] : undefined;
    if (!home) return null;
    // Dynamic: `next/headers` must not be a static import under src/lib, which
    // the worker can reach (`tests/guards/worker-safe-imports.test.ts`).
    const { headers } = await import('next/headers');
    const pathname = (await headers()).get(PATHNAME_HEADER);
    if (isOwnMfaPage(pathname, viewer.tenantSlug)) return null;
    if (role === 'PROJECT_GUEST' && projectGuestPageAccess(pathname) && extractTenantSlugFromPath(pathname!) === viewer.tenantSlug) return null;
    return home(viewer.tenantSlug);
}

/**
 * Where a page of the module goes that the workspace does not show: `home` for
 * everybody, but for a guest, whom every other page of the workspace sends back
 * here (`PROJECT_GUEST_WITHOUT_MODULE`).
 */
export async function refusedPageHome(viewer: AppFrameViewer, home: string): Promise<string> {
    return (await membershipRoleIn(viewer)) === 'PROJECT_GUEST' ? PROJECT_GUEST_WITHOUT_MODULE : home;
}

/** True when the `(app)` frame must send this viewer to the external-audit home. */
export async function appFrameRefusesViewer(viewer: AppFrameViewer): Promise<boolean> {
    if ((await membershipRoleIn(viewer)) !== 'EXTERNAL_AUDITOR') return false;
    const { headers } = await import('next/headers');
    const pathname = (await headers()).get(PATHNAME_HEADER);
    return !isOwnMfaPage(pathname, viewer.tenantSlug);
}
