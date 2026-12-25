'use client';

/**
 * Whose turn it is (Inflect Business P18): the next month to close, the last
 * one closed and the requests waiting for a decision. Under it, who approves
 * in this book and the switch between the page's two views.
 */
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { KPIStat } from '@/components/ui/metric';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { closeViewOf, ERP_CLOSE_VIEWS, type CloseMonth, type CloseReopeningRow, type ErpCloseView } from '@/lib/erp/close/close-ui';

export function CloseStatusStrip({
    months,
    reopenings,
    approver,
    view,
    onView,
}: {
    months: readonly CloseMonth[];
    reopenings: readonly CloseReopeningRow[] | null;
    /** The card that says who approves in this book. */
    approver: ReactNode;
    view: ErpCloseView;
    onView: (view: ErpCloseView) => void;
}) {
    const t = useTranslations('modules');
    const none = <span className="text-content-muted">—</span>;
    const next = months.find((m) => m.next);
    const last = months.find((m) => m.reopenable);
    const waiting = reopenings ? reopenings.filter((r) => r.reopeningStatus === 'REQUESTED').length : null;
    return (
        <div className="space-y-default">
            <div className="grid grid-cols-2 gap-default md:grid-cols-3" id="erp-close-status">
                <KPIStat
                    size="sm"
                    label={t('erp.close.kpi.next')}
                    value={next ? next.period.periodCode : none}
                    description={next ? t(`erp.close.monthState.${next.state}`) : undefined}
                    data-testid="erp-close-kpi-next"
                />
                <KPIStat
                    size="sm"
                    label={t('erp.close.kpi.last')}
                    value={last ? last.period.periodCode : none}
                    data-testid="erp-close-kpi-last"
                />
                <KPIStat
                    size="sm"
                    label={t('erp.close.kpi.waiting')}
                    value={waiting ?? none}
                    description={waiting ? t('erp.close.kpi.waitingDesc') : undefined}
                    tone={waiting ? 'attention' : 'default'}
                    data-testid="erp-close-kpi-waiting"
                />
            </div>
            {approver}
            <ToggleGroup
                size="sm"
                ariaLabel={t('erp.close.view.label')}
                selected={view}
                selectAction={(value) => onView(closeViewOf(value))}
                options={ERP_CLOSE_VIEWS.map((value) => ({ value, id: `erp-close-view-${value}`, label: t(`erp.close.view.${value}`) }))}
            />
        </div>
    );
}
