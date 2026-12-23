'use client';

/**
 * What people changed about the value of the stock (Inflect Business P26):
 * stated costs, late costs, write-downs and goods that will never be billed,
 * each prepared by one person and approved by another.
 */
import { useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList, Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    ALL_ADJUSTMENT_CAUSES,
    COST_DECISION_STATUSES,
    costAdjustmentsPath,
    costDecisionVariant,
    ERP_ADJUSTMENT_KINDS,
    knownCode,
    valueMoney,
    type CostAdjustmentRow,
    type CostAdjustmentsWire,
    type NewChangeKind,
} from '@/lib/erp/costing/value-ui';
import { useErpT } from '../_shared/use-erp-ui';
import { ChangeSheet } from './ChangeSheet';
import { LateCostModal } from './LateCostModal';
import { NewChangeModal } from './NewChangeModal';
import { SettlementModal } from './SettlementModal';
import type { StockValueViewProps } from './StockValueClient';
import { useValuePeople } from './use-value-lists';
import { useValuePages, type PageShape } from './use-value-pages';
import { WriteChangeModal } from './WriteChangeModal';

const PAGES: PageShape<CostAdjustmentsWire, CostAdjustmentRow> = { param: 'beforeNo', rows: (p) => p.items, next: (p) => p.nextBefore };

export function ChangesView({ bookId, today, status, filterDefs, strip, notice, viewer, seeds, refresh }: StockValueViewProps) {
    const t = useErpT();
    const locale = useLocale();
    const toast = useToast();
    const { state } = useFilters();
    const nameOf = useValuePeople(viewer.userId);
    const [step, setStep] = useState<'choose' | NewChangeKind | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);
    const decision = state.decision?.[0];
    const list = useValuePages(bookId ? costAdjustmentsPath(bookId, decision) : null, PAGES, seeds.adjustments);
    const { reread } = list;
    const currency = list.first?.currency ?? 'EUR';

    const columns = useMemo(
        () =>
            createColumns<CostAdjustmentRow>([
                { id: 'number', header: t('erp.stockValue.col.number'), accessorFn: (r) => r.adjustmentNo, cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-emphasis">{row.original.adjustmentNo}</span> },
                {
                    id: 'kind',
                    header: t('erp.stockValue.col.kind'),
                    accessorFn: (r) => r.adjustmentKind,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-emphasis">{t(`erp.stockValue.kind.${knownCode(ERP_ADJUSTMENT_KINDS, row.original.adjustmentKind)}`)}</span>
                            <span className="text-xs text-content-muted">{t(`erp.stockValue.cause.${knownCode(ALL_ADJUSTMENT_CAUSES, row.original.causeCode)}`)}</span>
                        </span>
                    ),
                },
                { id: 'day', header: t('erp.stockValue.col.day'), accessorFn: (r) => r.adjustmentDay, cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.adjustmentDay)}</span> },
                { id: 'total', header: t('erp.stockValue.col.total'), cell: ({ row }) => <span className="whitespace-nowrap tabular-nums text-content-emphasis">{valueMoney(row.original.amountMinor, currency, locale)}</span> },
                {
                    id: 'status',
                    header: t('erp.stockValue.col.status'),
                    accessorFn: (r) => r.adjustmentStatus,
                    cell: ({ row }) => <StatusBadge variant={costDecisionVariant(row.original.adjustmentStatus)}>{t(`erp.stockValue.decision.${knownCode(COST_DECISION_STATUSES, row.original.adjustmentStatus)}`)}</StatusBadge>,
                },
                { id: 'who', header: t('erp.stockValue.changes.preparedBy'), cell: ({ row }) => <span className="text-content-muted">{nameOf(row.original.preparedByUserId)}</span> },
            ]),
        [t, locale, currency, nameOf],
    );

    const again = () => {
        reread();
        refresh();
    };
    const form = bookId && {
        bookId,
        today,
        onClose: () => setStep(null),
        onDone: (number: number) => {
            setStep(null);
            toast.success(t('erp.stockValue.prepared', { number }));
            again();
        },
    };
    const empty = !bookId
        ? { title: t('erp.stockValue.emptyBooks'), description: t('erp.stockValue.emptyBooksDesc') }
        : decision
          ? { title: t('erp.stockValue.changes.emptyMatching'), description: t('erp.stockValue.emptyMatchingDesc') }
          : { title: t('erp.stockValue.changes.empty'), description: t('erp.stockValue.changes.emptyDesc') };
    return (
        <EntityListPage<CostAdjustmentRow>
            header={{
                title: t('erp.stockValue.title'),
                description: t('erp.stockValue.changes.description'),
                actions: bookId && status?.can.manage && status.ready ? <Button variant="primary" icon={<Plus />} onClick={() => setStep('choose')} id="erp-stock-change-new">{t('erp.stockValue.changes.one')}</Button> : undefined,
            }}
            kpis={strip}
            banner={notice || list.failed ? <>{notice}{list.failed && <InlineNotice variant="error" id="erp-stock-changes-failed">{t('erp.stockValue.loadFailed')}</InlineNotice>}</> : undefined}
            filters={{ defs: filterDefs }}
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => setOpenId(row.original.id),
                'data-testid': 'erp-stock-changes-table',
                resourceName: (plural) => t(plural ? 'erp.stockValue.changes.resourcePlural' : 'erp.stockValue.changes.resource'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-stock-changes-more">{t('erp.stockValue.showMore')}</Button>
                    </div>
                ) : undefined
            }
        >
            {openId && <ChangeSheet id={openId} viewer={viewer} onClose={() => setOpenId(null)} onChanged={again} />}
            {step === 'choose' && <NewChangeModal onClose={() => setStep(null)} onChoose={setStep} />}
            {form && step === 'LANDED_COST' && <LateCostModal {...form} />}
            {form && (step === 'WRITE_DOWN' || step === 'WRITE_UP') && <WriteChangeModal kind={step} {...form} />}
            {form && step === 'SETTLEMENT' && <SettlementModal {...form} />}
        </EntityListPage>
    );
}
