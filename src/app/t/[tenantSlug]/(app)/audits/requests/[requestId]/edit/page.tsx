import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { PageHeader } from '@/components/layout/PageHeader';
import { RequestFormPage } from '../../_components/RequestFormPage';

export const dynamic = 'force-dynamic';

/**
 * EDITING AN EVIDENCE REQUEST, ON THE SAME PAGE AS CREATING ONE (Infleqt
 * Audit 4Uc, #6446; owner decision 111). Whether this person may edit it is
 * the request's own `actions.edit`, which the form reads; the PATCH route
 * holds the same rule.
 */
export default async function EditEvidenceRequestPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; requestId: string }>;
    searchParams: Promise<{ back?: string | string[] }>;
}) {
    const [{ tenantSlug, requestId }, sp] = await Promise.all([params, searchParams]);
    const ctx = await getTenantCtx({ tenantSlug });
    if (!ctx.appPermissions.audits.view) {
        const t = await getTranslations('audits');
        return <ForbiddenPage title={t('evidenceRequests.accessTitle')} message={t('evidenceRequests.accessMessage')} />;
    }
    const back = typeof sp.back === 'string' && sp.back ? sp.back : `/t/${tenantSlug}/audits/requests/${encodeURIComponent(requestId)}`;
    const t = await getTranslations('audits');
    const title = t('evidenceRequests.form.editTitle');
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
            <RequestFormPage tenantSlug={tenantSlug} requestId={requestId} back={back} />
        </div>
    );
}
