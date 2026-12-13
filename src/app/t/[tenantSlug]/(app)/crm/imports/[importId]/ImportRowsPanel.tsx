'use client';

/**
 * An import's rows (Inflect Business P03.3c), in file order, optionally of
 * one status: what each row names, its status, and what happens to it. A
 * rejected row says why. A row flagged for review waits on a person's
 * identity decision, which is made here and recorded with their name; a
 * decision may be changed until the row is committed.
 *
 * A match or a suggestion names only a record the caller may see: a row that
 * matches somebody's private record never names it.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DataTable, createColumns } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import type { CrmList } from '../../_shared/use-crm-list';
import { useCrmT } from '../../_shared/use-crm-ui';
import { LoadMoreFooter } from '../../_shared/LoadMoreFooter';
import {
    CRM_IMPORT_ROW_STATUSES,
    IMPORT_ROW_STATUS_VARIANT,
    mayDecideRow,
    rowDetailOf,
    rowNameOf,
    rowOutcomeOf,
    type CrmImportDetail,
    type CrmImportRowItem,
    type CrmImportRowStatusValue,
} from '../import-ui';
import { ImportDecisionModal } from './ImportDecisionModal';

const ALL = '';

export function ImportRowsPanel({
    batch,
    list,
    status,
    onStatusChange,
    onDecided,
}: {
    batch: CrmImportDetail;
    list: CrmList<CrmImportRowItem>;
    status: CrmImportRowStatusValue | null;
    onStatusChange: (status: CrmImportRowStatusValue | null) => void;
    onDecided: () => void;
}) {
    const t = useCrmT();
    const [deciding, setDeciding] = useState<CrmImportRowItem | null>(null);

    const statusOptions: ComboboxOption[] = useMemo(
        () => [
            { value: ALL, label: `${t('crm.imports.rows.all')} (${batch.rowCount})` },
            ...CRM_IMPORT_ROW_STATUSES.filter((s) => batch.counts.byStatus[s] > 0).map((s) => ({
                value: s,
                label: `${t(`crm.imports.rowStatus.${s}`)} (${batch.counts.byStatus[s]})`,
            })),
        ],
        [t, batch.rowCount, batch.counts.byStatus],
    );

    const columns = useMemo(
        () =>
            createColumns<CrmImportRowItem>([
                {
                    id: 'line',
                    header: t('crm.imports.rows.colLine'),
                    accessorFn: (r) => r.lineNumber,
                    cell: ({ row }) => <span className="tabular-nums text-content-muted">{row.original.lineNumber}</span>,
                },
                {
                    id: 'row',
                    header: t('crm.imports.rows.colRow'),
                    accessorFn: (r) => rowNameOf(batch.kind, r.cells, batch.mapping) ?? '',
                    cell: ({ row }) => {
                        const r = row.original;
                        const name = rowNameOf(batch.kind, r.cells, batch.mapping);
                        const detail = rowDetailOf(batch.kind, r.cells, batch.mapping);
                        return (
                            <div className="min-w-0">
                                <p className="break-words font-medium text-content-default">
                                    {name ?? <span className="text-content-muted">{t('crm.imports.rows.untitled')}</span>}
                                </p>
                                {(detail || r.linkAccount) && (
                                    <p className="break-words text-xs text-content-muted">
                                        {[detail, r.linkAccount ? t('crm.imports.rows.outcome.atAccount', { name: r.linkAccount.name }) : null]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </p>
                                )}
                            </div>
                        );
                    },
                },
                {
                    id: 'status',
                    header: t('crm.imports.rows.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={IMPORT_ROW_STATUS_VARIANT[row.original.status]}>
                            {t(`crm.imports.rowStatus.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'outcome',
                    header: t('crm.imports.rows.colOutcome'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => {
                        const outcome = rowOutcomeOf(row.original);
                        return <span className="break-words text-content-muted">{t(`crm.imports.rows.${outcome.key}`, outcome.values)}</span>;
                    },
                },
                {
                    id: 'decide',
                    header: '',
                    enableSorting: false,
                    cell: ({ row }) =>
                        mayDecideRow(batch, row.original) ? (
                            <Button
                                variant="secondary"
                                size="sm"
                                id={`crm-import-decide-${row.original.lineNumber}`}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setDeciding(row.original);
                                }}
                            >
                                {row.original.status === 'NEEDS_REVIEW' ? t('crm.imports.rows.decide') : t('crm.imports.rows.change')}
                            </Button>
                        ) : null,
                },
            ]),
        [t, batch],
    );

    return (
        <div className="space-y-default">
            <div className="max-w-xs">
                <FormField label={t('crm.imports.rows.filterLabel')}>
                    <Combobox
                        hideSearch
                        id="crm-import-rows-status"
                        options={statusOptions}
                        selected={statusOptions.find((o) => o.value === (status ?? ALL)) ?? statusOptions[0]}
                        setSelected={(o) => onStatusChange(o?.value ? (o.value as CrmImportRowStatusValue) : null)}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
            </div>
            {list.failed && (
                <InlineNotice variant="error" id="crm-import-rows-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            )}
            <DataTable<CrmImportRowItem>
                data={list.rows}
                columns={columns}
                getRowId={(r) => r.id}
                data-testid="crm-import-rows-table"
                resourceName={(plural) => (plural ? t('crm.imports.rows.resourcePlural') : t('crm.imports.rows.resourceSingular'))}
                emptyState={<EmptyState title={t('crm.imports.rows.emptyTitle')} description={t('crm.imports.rows.emptyDesc')} />}
            />
            <LoadMoreFooter list={list} id="crm-import-rows-more" />
            {deciding && (
                <ImportDecisionModal
                    batch={batch}
                    row={deciding}
                    onClose={() => setDeciding(null)}
                    onDone={() => {
                        setDeciding(null);
                        onDecided();
                    }}
                />
            )}
        </div>
    );
}
