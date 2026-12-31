import { notFound } from 'next/navigation';

import { getTranslations } from 'next-intl/server';

import { getOrgCtx } from '@/app-layer/context';
import { listOrganizationModuleSeats } from '@/app-layer/usecases/module-seats';
import { readModulePlansForOrganization } from '@/app-layer/usecases/module-subscriptions';
import { getOrgModuleSettings } from '@/app-layer/usecases/org-module-grants';
import { Heading } from '@/components/ui/typography';
import { OrgForbiddenPage } from '../_components/OrgForbiddenPage';
import { ModulePlansSection } from './ModulePlansSection';
import { ModuleSeatsSection } from './ModuleSeatsSection';
import { WorkspaceModuleSwitches } from './WorkspaceModuleSwitches';

/**
 * The organization's modules and plans (Inflect Business P12.3a): one page
 * for what the organization holds, in the Manage group of the console.
 *
 *   Plans       each offer (CRM, ERP, Business), the organization's
 *               subscription to it and, for an owner, the sandbox trial
 *               (`POST /api/org/:slug/module-plans/trials`). Paid checkout
 *               stays off (U07): the page says plans are bought through the
 *               provider. With it on, an owner buys seats on Stripe's page and
 *               changes them there (`…/checkout`, `…/portal`).
 *   Now         each granted module's commercial term: full use, read only or
 *               closed, and why (the term is eligibility only; a workspace's
 *               switch still decides).
 *   Seats       each seat-sold module's named seats (P12.3a2): who holds one,
 *               which invitation holds one, and giving or releasing one
 *               (`/api/org/:slug/module-seats`, the seats' one writer).
 *   Workspaces  each live workspace's module switches
 *               (`PUT /api/org/:slug/modules`, the one writer of an opt-out).
 *
 * Gated on `canManageModules` (an organization owner or admin), as every
 * read and write it uses is; anybody else is told who manages it. An
 * audit-edition organization never reaches it: the org edition rule is an
 * allowlist that does not name it. Non-members collapse to `notFound()`
 * through `getOrgCtx`, as the rest of the org tree does.
 */
export const dynamic = 'force-dynamic';

interface PageProps {
    params: Promise<{ orgSlug: string }>;
    searchParams?: Promise<{ payment?: string | string[] }>;
}

export default async function OrgModulesPage({ params, searchParams }: PageProps) {
    const { orgSlug } = await params;

    let ctx;
    try {
        ctx = await getOrgCtx({ orgSlug });
    } catch {
        notFound();
    }

    const t = await getTranslations('org.modules');
    if (!ctx.permissions.canManageModules) {
        return <OrgForbiddenPage orgSlug={orgSlug} message={t('forbiddenMessage')} />;
    }

    const [settings, plans, seats] = await Promise.all([
        getOrgModuleSettings(ctx),
        readModulePlansForOrganization(ctx),
        listOrganizationModuleSeats(ctx),
    ]);

    return (
        <div className="space-y-section" data-testid="org-modules-page">
            <div>
                <Heading level={1}>{t('heading')}</Heading>
                <p className="mt-1 text-sm text-content-muted">{t('intro')}</p>
            </div>
            <ModulePlansSection
                plans={JSON.parse(JSON.stringify(plans))}
                seats={seats.modules.map(({ module, claimed, reserved }) => ({ module, claimed, reserved }))}
                paymentDone={(await searchParams)?.payment === 'done'}
            />
            <ModuleSeatsSection seats={JSON.parse(JSON.stringify(seats))} />
            <WorkspaceModuleSwitches initial={JSON.parse(JSON.stringify(settings))} />
        </div>
    );
}
