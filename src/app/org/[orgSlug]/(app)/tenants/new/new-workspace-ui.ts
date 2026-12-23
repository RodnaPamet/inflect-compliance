/**
 * The new-workspace form's review (Inflect Business P12.3b): the badge each
 * module access reads as, and where "Open workspace" goes.
 *
 * The badge map is keyed by the server's own union, so an access the server
 * gains fails `tsc` here until it is given a badge.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { explicitPolicyHome } from '@/lib/modules/policy';
import type { NewWorkspaceAccessReview, NewWorkspaceModuleAccess } from '@/app-layer/usecases/org-tenants';

export const NEW_WORKSPACE_ACCESS_BADGE: Readonly<Record<NewWorkspaceModuleAccess, StatusBadgeVariant>> = {
    FULL: 'success',
    READ_ONLY: 'warning',
    NEEDS_SEAT: 'warning',
    NOT_HELD: 'neutral',
    SWITCHED_OFF: 'neutral',
};

/**
 * Each module's home in a workspace. Written as literal paths, so the link
 * check (`tests/guards/tenant-page-links-resolve.test.ts`) judges each one
 * against a page; keyed by the module union, so a new module fails `tsc` here.
 */
const MODULE_HOME: Readonly<Record<GrantedModuleId, (slug: string) => string>> = {
    CRM: (slug) => `/t/${slug}/crm`,
    ERP: (slug) => `/t/${slug}/erp`,
    PM: (slug) => `/t/${slug}/pm`,
};

/**
 * Where the new workspace opens. A workspace that reaches the compliance
 * product opens on the chosen framework's install page, or its dashboard, as
 * before. One that does not (an organization in explicit module mode) opens on
 * the first module the creator holds in full, else on its tasks: never the
 * dashboard, which belongs to the compliance product and would be refused.
 */
export function newWorkspaceLanding(input: {
    slug: string;
    access: NewWorkspaceAccessReview | null;
    framework: string;
    audit: boolean;
}): string {
    const { slug, access, framework, audit } = input;
    if (access?.mode === 'EXPLICIT') {
        const first = access.modules.find((m) => m.access === 'FULL');
        return first ? MODULE_HOME[first.module](slug) : explicitPolicyHome(slug);
    }
    if (audit || framework === 'later') return `/t/${slug}/dashboard`;
    return `/t/${slug}/frameworks/${framework}/install`;
}
