import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { PageHeader } from '@/components/layout/PageHeader';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import { RequestFormPage } from '../_components/RequestFormPage';

export const dynamic = 'force-dynamic';

/**
 * A NEW EVIDENCE REQUEST, ON ITS OWN PAGE (Infleqt Audit 4Uc, #6446; owner
 * decision 109). `?audit=` fixes the audit when the person started from one;
 * `?back=` is where the page returns, held to this workspace by the form.
 * Creating takes audit fieldwork, as the create route does.
 */
export default async function NewEvidenceRequestPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<{ audit?: string | string[]; back?: string | string[] }>;
}) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    const ctx = await getTenantCtx({ tenantSlug });
    if (!ctx.appPermissions.audits.view || !mayDoAuditFieldwork(ctx)) {
        const t = await getTranslations('audits');
        return <ForbiddenPage title={t('evidenceRequests.accessTitle')} message={t('evidenceRequests.accessMessage')} />;
    }
    const one = (v: string | string[] | undefined) => (typeof v === 'string' && v ? v : undefined);
    const t = await getTranslations('audits');
    const title = t('evidenceRequests.form.newTitle');
    return (
        <div className="mx-auto w-full max-w-3xl space-y-section">
            <PageHeader
                back={{ smart: true }}
                breadcrumbs={[
                    { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                    { label: t('evidenceRequests.crumb'), href: `/t/${tenantSlug}/audits/requests` },
                    { label: title },
                ]}
                title={title}
                description={t('evidenceRequests.form.description')}
            />
            <RequestFormPage tenantSlug={tenantSlug} initialAuditId={one(sp.audit)} back={one(sp.back)} />
        </div>
    );
}
