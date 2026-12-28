import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { loadDatasetAccess } from '../load';
import { ChooseFileClient } from './ChooseFileClient';
import { ImportDataClient } from './ImportDataClient';

export const dynamic = 'force-dynamic';

/**
 * IMPORT A CLIENT'S FILE (Infleqt Audit 6b). `?item=` is the file, on an
 * accepted request; `?from=` an earlier try whose choices to start from. With no
 * file yet, `?audit=` lists the ones there are.
 */
export default async function ImportClientDataPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    const access = await loadDatasetAccess(tenantSlug);
    if (!access?.mayImport) {
        const t = await getTranslations('auditDatasets');
        return access ? (
            <ForbiddenPage title={t('importAccessTitle')} message={t('importAccessMessage')} />
        ) : (
            <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />
        );
    }
    const text = (key: string) => (typeof sp[key] === 'string' ? sp[key] : undefined);
    const itemId = text('item');
    if (!itemId) return <ChooseFileClient tenantSlug={tenantSlug} initialAuditId={text('audit')} />;
    // Another file or another try is another form.
    return <ImportDataClient key={`${itemId}:${text('from') ?? ''}`} tenantSlug={tenantSlug} itemId={itemId} fromDatasetId={text('from')} />;
}
