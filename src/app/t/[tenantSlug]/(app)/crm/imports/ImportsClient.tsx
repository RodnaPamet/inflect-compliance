'use client';

/**
 * The CRM's imports (Inflect Business P03.3c): every file brought in, newest
 * first, with where each stands. Opening one goes to its page, where the
 * columns are chosen, the rows checked and decided, and the import committed
 * or reversed. "Import" opens the upload.
 */
import { useCallback, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { createColumns } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { OfficeBuilding } from '@inflect/ui/components/ui/icons/glyphs/office-building';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmHref, useCrmT, useMemberName } from '../_shared/use-crm-ui';
import { useCrmList } from '../_shared/use-crm-list';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { IMPORT_STATUS_VARIANT, importListPath, type CrmImportListRow } from './import-ui';
import { NewImportModal } from './NewImportModal';

interface Props {
    initial: CrmPage<CrmImportListRow>;
    /** The API path the server read `initial` with. */
    initialPath: string;
}

export function ImportsClient({ initial, initialPath }: Props) {
    const t = useCrmT();
    const href = useCrmHref();
    const push = useGuardedPush();
    const memberName = useMemberName(t('crm.common.unknownMember'));
    const [uploading, setUploading] = useState(false);
    /** A new upload window per opening, so each one has its own import key. */
    const [uploadWindow, setUploadWindow] = useState(0);

    const path = importListPath();
    const pageAfter = useCallback((cursor: string) => importListPath(cursor), []);
    const list = useCrmList<CrmImportListRow>(path, pageAfter, { path: initialPath, page: initial });

    const columns = useMemo(
        () =>
            createColumns<CrmImportListRow>([
                {
                    id: 'source',
                    header: t('crm.imports.colSource'),
                    accessorFn: (r) => r.sourceCode,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.sourceCode}</span>,
                },
                {
                    id: 'kind',
                    header: t('crm.imports.colKind'),
                    accessorFn: (r) => r.kind,
                    cell: ({ row }) => <span className="text-content-muted">{t(`crm.imports.kind.${row.original.kind}`)}</span>,
                },
                {
                    id: 'status',
                    header: t('crm.imports.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={IMPORT_STATUS_VARIANT[row.original.status]}>
                            {t(`crm.imports.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'rows',
                    header: t('crm.imports.colRows'),
                    accessorFn: (r) => r.rowCount,
                    cell: ({ row }) => <span className="tabular-nums text-content-muted">{row.original.rowCount}</span>,
                },
                {
                    id: 'started',
                    header: t('crm.imports.colStarted'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
                },
                {
                    id: 'by',
                    header: t('crm.imports.colBy'),
                    accessorFn: (r) => r.createdByUserId ?? '',
                    cell: ({ row }) => (
                        <span className="text-content-muted">{memberName(row.original.createdByUserId) ?? t('crm.common.unknownMember')}</span>
                    ),
                },
            ]),
        [t, memberName],
    );

    return (
        <EntityListPage<CrmImportListRow>
            header={{
                back: { smart: true },
                title: t('crm.imports.title'),
                description: t('crm.imports.description'),
                actions: (
                    <Button variant="secondary" icon={<Plus />} onClick={() => {
                            setUploadWindow((n) => n + 1);
                            setUploading(true);
                        }}
                        id="crm-import-new"
                    >
                        {t('crm.imports.newImport')}
                    </Button>
                ),
            }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="crm-imports-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => push(href(`crm/imports/${row.original.id}`)),
                selectionEnabled: false,
                'data-testid': 'crm-imports-table',
                resourceName: (plural) => (plural ? t('crm.imports.resourcePlural') : t('crm.imports.resourceSingular')),
                emptyState: <EmptyState icon={OfficeBuilding} title={t('crm.imports.emptyTitle')} description={t('crm.imports.emptyDesc')} />,
            }}
            tableFooter={<LoadMoreFooter list={list} id="crm-imports-more" />}
        >
            <NewImportModal
                key={uploadWindow}
                open={uploading}
                onClose={() => setUploading(false)}
                onStaged={(result) => {
                    setUploading(false);
                    push(href(`crm/imports/${result.id}${result.encodingCertain ? '' : '?guessed=1'}`));
                }}
            />
        </EntityListPage>
    );
}
