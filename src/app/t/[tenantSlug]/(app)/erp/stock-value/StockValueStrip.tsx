'use client';

/**
 * Where the value of the stock stands (Inflect Business P26): three amounts,
 * then what waits for somebody. Under it, the switch between the page's views
 * and "Value stock". A figure not read yet is a dash, never a zero.
 */
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { KPIStat } from '@/components/ui/metric';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { STOCK_VALUE_VIEWS, stockValueViewOf, valueMoney, type CostingStatusWire, type StockValueView } from '@/lib/erp/costing/value-ui';
import { useErpT } from '../_shared/use-erp-ui';
import type { CostingRunControl } from './use-costing-run';

export function StockValueStrip({ status, run, view, onView }: {
    status: CostingStatusWire | null;
    run: CostingRunControl;
    view: StockValueView;
    onView: (view: StockValueView) => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const none = <span className="text-content-muted">—</span>;
    const w = status?.waiting;
    const amounts = { stock: status?.stockMinor, onTheWay: status?.onTheWayMinor, notBilled: status?.notBilledMinor } as const;
    const counts = {
        movements: w?.movements, holds: w?.holds.reduce((sum, h) => sum + h.count, 0), undecided: w?.undecided, bills: w?.billsDue, drafts: w?.draftJournals.count,
    } as const;
    return (
        <div className="space-y-default">
            <div className="grid grid-cols-2 gap-default md:grid-cols-4" id="erp-stock-value-status">
                {(['stock', 'onTheWay', 'notBilled'] as const).map((k) => (
                    <KPIStat
                        key={k}
                        size="sm"
                        label={t(`erp.stockValue.kpi.${k}`)}
                        value={amounts[k] === undefined || !status ? none : valueMoney(amounts[k], status.currency, locale)}
                        description={t(`erp.stockValue.kpi.${k}Desc`)}
                        data-testid={`erp-stock-value-kpi-${k}`}
                    />
                ))}
                {(['movements', 'holds', 'undecided', 'bills', 'drafts'] as const).map((k) => (
                    <KPIStat
                        key={k}
                        size="sm"
                        label={t(`erp.stockValue.kpi.${k}`)}
                        value={counts[k] ?? none}
                        description={t(`erp.stockValue.kpi.${k}Desc`)}
                        tone={(counts[k] ?? 0) > 0 ? 'attention' : 'default'}
                        data-testid={`erp-stock-value-kpi-${k}`}
                    />
                ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-default">
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('erp.stockValue.view.label')}
                    selected={view}
                    selectAction={(value) => onView(stockValueViewOf(value))}
                    options={STOCK_VALUE_VIEWS.map((value) => ({ value, id: `erp-stock-value-view-${value}`, label: t(`erp.stockValue.view.${value}`) }))}
                />
                {status?.can.run && (
                    <Button variant="secondary" onClick={() => void run.start()} loading={run.running} disabled={run.running} id="erp-stock-value-run">
                        {t('erp.stockValue.run.action')}
                    </Button>
                )}
            </div>
        </div>
    );
}
