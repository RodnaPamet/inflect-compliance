'use client';

/**
 * After a reversal, the records it kept because somebody changed them since
 * the import created them (Inflect Business P03.3c). Each opens on its own
 * page for a person to decide whether it stays; a record the caller cannot
 * see is counted and not named.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { DataTable, createColumns } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { useCrmHref, useCrmT } from '../../_shared/use-crm-ui';
import type { CrmImportKeptView } from '../import-ui';

interface KeptRow extends CrmImportKeptView {
    key: string;
}

export function ImportKeptPanel({ kept }: { kept: CrmImportKeptView[] }) {
    const t = useCrmT();
    const href = useCrmHref();
    const rows: KeptRow[] = useMemo(() => kept.map((k, i) => ({ ...k, key: k.record ? `${k.record.kind}:${k.record.id}` : `hidden:${i}` })), [kept]);
    const columns = useMemo(
        () =>
            createColumns<KeptRow>([
                {
                    id: 'record',
                    header: t('crm.imports.kept.colRecord'),
                    accessorFn: (r) => r.record?.name ?? '',
                    cell: ({ row }) => {
                        const record = row.original.record;
                        if (!record) return <span className="text-content-muted">{t('crm.imports.kept.hidden')}</span>;
                        const path = record.kind === 'ACCOUNT' ? `crm/accounts/${record.id}` : `crm/people/${record.id}`;
                        return (
                            <Link href={href(path)} className="font-medium text-content-default underline" id={`crm-import-kept-${record.id}`}>
                                {record.name}
                            </Link>
                        );
                    },
                },
                {
                    id: 'kind',
                    header: t('crm.imports.kept.colKind'),
                    accessorFn: (r) => r.effect,
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {row.original.effect === 'ACCOUNT_CREATED' ? t('crm.imports.kept.account') : t('crm.imports.kept.person')}
                        </span>
                    ),
                },
            ]),
        [t, href],
    );
    return (
        <div className="space-y-default">
            <p className="text-sm text-content-muted">{t('crm.imports.kept.intro')}</p>
            <DataTable<KeptRow>
                data={rows}
                columns={columns}
                getRowId={(r) => r.key}
                data-testid="crm-import-kept-table"
                resourceName={(plural) => (plural ? t('crm.imports.kept.resourcePlural') : t('crm.imports.kept.resourceSingular'))}
                emptyState={<EmptyState title={t('crm.imports.kept.emptyTitle')} description={t('crm.imports.kept.emptyDesc')} />}
            />
        </div>
    );
}
