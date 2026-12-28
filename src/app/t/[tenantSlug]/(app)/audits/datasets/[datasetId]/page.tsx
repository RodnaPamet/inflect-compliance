import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { loadDatasetAccess } from '../load';
import { DatasetDetailClient } from './DatasetDetailClient';

export const dynamic = 'force-dynamic';

/** ONE IMPORT OF A CLIENT'S FILE (Infleqt Audit 6b): how it goes, why it was refused, or what is in it. */
export default async function ClientDatasetPage({ params }: { params: Promise<{ tenantSlug: string; datasetId: string }> }) {
    const { tenantSlug, datasetId } = await params;
    const access = await loadDatasetAccess(tenantSlug);
    if (!access) {
        const t = await getTranslations('auditDatasets');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    return <DatasetDetailClient tenantSlug={tenantSlug} datasetId={datasetId} />;
}
