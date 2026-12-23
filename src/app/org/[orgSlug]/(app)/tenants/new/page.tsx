import { notFound } from 'next/navigation';

import { getTranslations } from 'next-intl/server';

import { getOrgCtx } from '@/app-layer/context';
import { getOrgModuleSettings } from '@/app-layer/usecases/org-module-grants';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { OrgForbiddenPage } from '../../_components/OrgForbiddenPage';
import { NewTenantForm } from './NewTenantForm';

/**
 * Epic O-4 — Create a new workspace under the org.
 *
 * Server component: resolves the OrgContext, gates on
 * `canManageTenants` (organization owners, #4576), and renders the client
 * form. The form POSTs to `/api/org/{slug}/tenants` (Epic O-2), which makes
 * the creator the workspace's OWNER and provisions every other owner and
 * admin of the organization as ADMIN in it.
 *
 * The organization's granted modules are offered as a choice, every one
 * chosen by default, and an organization in explicit module mode is offered
 * no framework (Inflect Business P12.3b; `getOrgModuleSettings`).
 *
 * A non-member collapses to the standard 404 surface through `getOrgCtx`,
 * as the rest of the org tree does. A MEMBER who may not create workspaces
 * is told so, with `OrgForbiddenPage` (#4844): throwing `forbidden(...)`
 * here reached the root error boundary, which showed "an unexpected error
 * has occurred" and reported the refusal as a crash.
 */
export const dynamic = 'force-dynamic';

interface PageProps {
    params: Promise<{ orgSlug: string }>;
}

export default async function NewTenantPage({ params }: PageProps) {
    const { orgSlug } = await params;

    let ctx;
    try {
        ctx = await getOrgCtx({ orgSlug });
    } catch {
        notFound();
    }

    if (!ctx.permissions.canCreateTenants) {
        const t = await getTranslations('org');
        return <OrgForbiddenPage orgSlug={orgSlug} message={t('forbidden.newWorkspace')} />;
    }

    // The organization's modules, offered as a choice (Inflect Business
    // P12.3b), and whether it uses them on their own. A failed read offers
    // no choice: the workspace then keeps every granted module, as before.
    let modules: GrantedModuleId[] = [];
    let modulesOnly = false;
    if (ctx.edition !== 'AUDIT') {
        try {
            const settings = await getOrgModuleSettings(ctx);
            modules = settings.granted;
            modulesOnly = settings.mode === 'EXPLICIT';
        } catch {
            modules = [];
        }
    }

    return (
        <NewTenantForm
            orgSlug={orgSlug}
            audit={ctx.edition === 'AUDIT'}
            modules={modules}
            modulesOnly={modulesOnly}
        />
    );
}
