import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getOrgCtx } from '@/app-layer/context';
import { getCrmRuleTemplate, listCrmRuleTemplates, type CrmRuleTemplateDetail } from '@/app-layer/usecases/crm/rule-templates';
import { toWire } from '@/lib/crm/accounting/screens';
import { NotFoundError } from '@/lib/errors/types';
import { OrgForbiddenPage } from '../../_components/OrgForbiddenPage';
import { OrgRuleTemplatesClient } from './OrgRuleTemplatesClient';

export const dynamic = 'force-dynamic';

interface PageProps {
    params: Promise<{ orgSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * The organization's CRM rule templates (Inflect Business P11.3b2): the
 * shared sales-rule configuration its workspaces apply and roll back in their
 * own admin section. A portfolio viewer reads every template and where each
 * workspace stands with it; an organization administrator writes templates
 * and their versions, and retires or restores one.
 *
 * Everything is read here, on the server: the list, and the template named in
 * `?template=`, which opens beside it. A write refreshes the page.
 */
export default async function OrgCrmRuleTemplatesPage({ params, searchParams }: PageProps) {
    const { orgSlug } = await params;
    const sp = await searchParams;
    let ctx;
    try {
        ctx = await getOrgCtx({ orgSlug });
    } catch {
        notFound();
    }
    if (!ctx.permissions.canViewPortfolio) {
        const t = await getTranslations('modules');
        return <OrgForbiddenPage orgSlug={orgSlug} message={t('crm.settings.templates.org.forbidden')} />;
    }
    const { templates, canManage } = await listCrmRuleTemplates(ctx, { includeRetired: true });
    const openId = typeof sp.template === 'string' ? sp.template : null;
    let open: CrmRuleTemplateDetail | null = null;
    if (openId) {
        try {
            open = await getCrmRuleTemplate(ctx, openId);
        } catch (err) {
            // A template of another organization, or none, opens nothing.
            if (!(err instanceof NotFoundError)) throw err;
        }
    }
    return (
        <OrgRuleTemplatesClient
            orgSlug={orgSlug}
            canManage={canManage}
            templates={toWire(templates)}
            open={open ? toWire(open) : null}
            openMissing={openId !== null && open === null}
        />
    );
}
