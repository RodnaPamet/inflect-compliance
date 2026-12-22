'use client';

/**
 * The closing entries of a month (Inflect Business P18): accruals, exchange
 * differences, the tax charge and the year-end transfer, each proposed with
 * its document and posted only when a second person approves it.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ERP_CLOSE_ADJUSTMENT_KINDS } from '@/lib/erp/close/codes';
import {
    CLOSE_ADJUSTMENT_VARIANT,
    closeCodeKey,
    closeVariant,
    hasDueReversals,
    isWorkingClose,
    type CloseAdjustmentRow,
    type CloseAdjustmentsWire,
    type CloseRights,
    type CloseRunWire,
} from '@/lib/erp/close/close-ui';
import { EntrySheet } from './EntrySheet';
import { ProposeEntryModal } from './ProposeEntryModal';

export function RunEntries({
    run,
    adjustments,
    rights,
    nameOf,
    onReversals,
    onStale,
    onDone,
}: {
    run: CloseRunWire;
    adjustments: CloseAdjustmentsWire;
    rights: CloseRights;
    nameOf: (id: string | null) => string;
    onReversals: () => void;
    onStale: () => void;
    onDone: (message: string) => void;
}) {
    const t = useTranslations('modules');
    const [proposing, setProposing] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const working = isWorkingClose(run.closeStatus);
    const opened = adjustments.adjustments.find((a) => a.id === openId) ?? null;
    const due = working && hasDueReversals(run);

    const columns = useMemo(
        () =>
            createColumns<CloseAdjustmentRow>([
                {
                    id: 'no',
                    header: t('erp.close.entries.colNo'),
                    accessorFn: (a) => a.adjustmentNo,
                    cell: ({ row }) => <span className="tabular-nums text-content-emphasis">{row.original.adjustmentNo}</span>,
                },
                {
                    id: 'kind',
                    header: t('erp.close.propose.kind'),
                    cell: ({ row }) => t(`erp.close.adjustmentKind.${closeCodeKey(ERP_CLOSE_ADJUSTMENT_KINDS, row.original.adjustmentKind)}`),
                },
                {
                    id: 'status',
                    header: t('erp.close.months.colState'),
                    accessorFn: (a) => a.adjustmentStatus,
                    cell: ({ row }) => (
                        <StatusBadge variant={closeVariant(CLOSE_ADJUSTMENT_VARIANT, row.original.adjustmentStatus)}>
                            {t(`erp.close.adjustmentStatus.${closeCodeKey(CLOSE_ADJUSTMENT_VARIANT, row.original.adjustmentStatus)}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'evidence',
                    header: t('erp.close.evidence'),
                    cell: ({ row }) => <span className="break-words text-content-muted">{row.original.evidenceReference}</span>,
                },
                {
                    id: 'proposedBy',
                    header: t('erp.close.entries.proposedBy'),
                    cell: ({ row }) => <span className="text-content-muted">{nameOf(row.original.proposedByUserId)}</span>,
                },
                {
                    id: 'proposed',
                    header: t('erp.close.entries.colProposed'),
                    accessorFn: (a) => a.createdAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
                },
            ]),
        [t, nameOf],
    );

    return (
        <div className="space-y-default" id="erp-close-entries">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <p className="min-w-0 flex-1 text-sm text-content-muted">{t('erp.close.entries.intro')}</p>
                {working && rights.prepare && (
                    <Button variant="primary" icon={<Plus />} onClick={() => setProposing(true)} id="erp-close-entry-new">
                        {t('erp.close.entries.newEntry')}
                    </Button>
                )}
            </div>
            {due && (
                <InlineNotice variant="warning" id="erp-close-reversals-due">
                    {t(rights.prepare ? 'erp.close.entries.reversalsDue' : 'erp.close.entries.reversalsDueReader')}
                </InlineNotice>
            )}
            {due && rights.prepare && (
                <Button variant="secondary" onClick={onReversals} id="erp-close-reversals">
                    {t('erp.close.run.step.reversals.confirm')}
                </Button>
            )}
            {adjustments.truncated && (
                <InlineNotice variant="warning" id="erp-close-entries-truncated">
                    {t('erp.close.truncated')}
                </InlineNotice>
            )}
            <DataTable<CloseAdjustmentRow>
                data={adjustments.adjustments}
                columns={columns}
                getRowId={(a) => a.id}
                selectionEnabled={false}
                onRowClick={(row) => setOpenId(row.original.id)}
                data-testid="erp-close-entries-table"
                resourceName={(plural) => t(plural ? 'erp.close.entries.resourcePlural' : 'erp.close.entries.resourceSingular')}
                emptyState={<EmptyState icon={BulletList} title={t('erp.close.entries.noEntries')} description={t('erp.close.entries.noEntriesDesc')} />}
            />
            {proposing && (
                <ProposeEntryModal
                    run={run}
                    onClose={() => setProposing(false)}
                    onStale={() => {
                        setProposing(false);
                        onStale();
                    }}
                    onDone={() => {
                        setProposing(false);
                        onDone(t('erp.close.propose.done'));
                    }}
                />
            )}
            {opened && <EntrySheet key={opened.id} run={run} entry={opened} rights={rights} working={working} nameOf={nameOf} onClose={() => setOpenId(null)} onStale={onStale} onDone={onDone} />}
        </div>
    );
}
