import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { DatasetsClient } from './DatasetsClient';
import { loadDatasetAccess } from './load';

export const dynamic = 'force-dynamic';

/** THE CLIENT DATA OF AN AUDIT (Infleqt Audit 6b): what was imported of the client's files, and every attempt. */
export default async function ClientDataPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    const access = await loadDatasetAccess(tenantSlug);
    if (!access) {
        const t = await getTranslations('auditDatasets');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    return <DatasetsClient tenantSlug={tenantSlug} mayImport={access.mayImport} initialAuditId={typeof sp.audit === 'string' ? sp.audit : undefined} />;
}
