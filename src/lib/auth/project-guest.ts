/**
 * What the server admits a guest of a project to (module map, 8.4f): the second
 * gate, behind the edge's. Both read the one list of the Islestone module's routes
 * and pages (`src/lib/modules/pm/contract/guest-routes.ts`).
 *
 * A guest's membership holds no key. A listed request is given the keys its entry
 * names, for that request and no longer, and says what level it asks of a project
 * (`RequestContext.projectGuest`), which the module's visibility reads
 * (`policies/pm/project-visibility.ts`). Whatever builds a context some other way, a
 * job, an agent's run, an API key, has neither, and so finds nothing.
 */
import type { NextRequest } from 'next/server';

import { PATHNAME_HEADER, checkProjectGuestAccess, projectGuestAccess } from '@/lib/auth/guard';
import { pmGuestPermissions, type PmGuestAccess } from '@/lib/modules/pm/contract/guest-routes';
import { withHeldModules, type PermissionSet } from '@/lib/permissions';

/**
 * What the request the server is answering asks and holds, or null: not listed.
 * With no `request`, a page is being rendered, and its own path is the one the edge
 * stamped, over whatever the browser sent. An API route that does not hand its
 * request over cannot say its method, so it is on no list.
 */
export async function projectGuestAccessOf(request: Pick<NextRequest, 'url' | 'method' | 'headers'> | undefined): Promise<PmGuestAccess | null> {
    if (request) {
        const { pathname } = new URL(request.url);
        if (checkProjectGuestAccess(pathname, request.method, request.headers.get('sec-fetch-site')) === 'deny') return null;
        return projectGuestAccess(pathname, request.method);
    }
    // Dynamic: `next/headers` must not be a static import under src/lib, which
    // the worker can reach (`tests/guards/worker-safe-imports.test.ts`).
    const { headers } = await import('next/headers');
    return projectGuestPageAccess((await headers()).get(PATHNAME_HEADER));
}

/** The same for a page, by the path the edge stamped; an API path is no page. */
export function projectGuestPageAccess(pathname: string | null | undefined): PmGuestAccess | null {
    if (!pathname || pathname.startsWith('/api/')) return null;
    return projectGuestAccess(pathname, 'GET');
}

/** The keys a listed request holds: its entry's, where the workspace holds the module, and only the reading ones where it holds it read-only. */
export function permissionsOfProjectGuest(
    ctx: { appPermissions: PermissionSet; heldModules?: readonly string[] | null; readOnlyModules?: readonly string[] | null },
    access: PmGuestAccess,
): PermissionSet {
    return withHeldModules({ ...ctx.appPermissions, ...pmGuestPermissions(access) }, ctx.heldModules, ctx.readOnlyModules);
}
