import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getCrmImport, listCrmImportRows } from '@/app-layer/usecases/crm/imports';
import { listCrmImportKeptRecords } from '@/app-layer/usecases/crm/import-commit';
import { holdsCrmKey } from '@/app-layer/usecases/crm/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { IMPORT_ROWS_PAGE_SIZE, importDetailOf, importRowsPath, type CrmImportKeptView } from '../import-ui';
import { ImportDetailClient } from './ImportDetailClient';

export const dynamic = 'force-dynamic';

/**
 * One CRM import (Inflect Business P03.3c). Every read goes through the
 * usecase the import API uses, under `crm.import`; a row's match and
 * suggestions name only records the caller may see. The rows' first page
 * is read here for all statuses; the browser reads the API for the rest.
 * Records a reversal kept are read once the import has been reversed.
 */
export default async function CrmImportPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; importId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug, importId } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsCrmKey(ctx, 'import')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('crm.imports.forbidden')} />;
    }
    let batch;
    try {
        batch = await getCrmImport(ctx, importId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const [rows, kept] = await Promise.all([
        listCrmImportRows(ctx, importId, { limit: IMPORT_ROWS_PAGE_SIZE }),
        batch.status === 'REVERSED' || batch.reversing
            ? listCrmImportKeptRecords(ctx, importId)
            : Promise.resolve([] as CrmImportKeptView[]),
    ]);
    return (
        <ImportDetailClient
            batch={importDetailOf(batch)}
            initialRows={{ items: rows.items, nextCursor: rows.nextCursor === null ? null : String(rows.nextCursor) }}
            initialRowsPath={importRowsPath(importId, null)}
            kept={kept}
            encodingGuessed={sp.guessed === '1'}
        />
    );
}
