'use client';

/** The year in four figures, and the switch between the page's views (Inflect Business P19). */
import { useTranslations } from 'next-intl';
import { KPIStat } from '@/components/ui/metric';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { CIT_VIEWS, citComputed, citViewOf, type CitView } from '@/lib/erp/cit/cit-ui';
import type { CitPageProps } from './CorporateTaxClient';

export function CitStrip({ data, money, view, go }: CitPageProps & { view: CitView }) {
    const t = useTranslations('modules.erp.corporateTax');
    const figures = citComputed(data)?.computation ?? null;
    const none = <span className="text-content-muted">—</span>;
    const overpaid = figures !== null && figures.balanceMinor.startsWith('-');
    const settled = figures?.balanceMinor === '0';
    const advances = figures && figures.advancesMinor !== '0' ? t('kpi.afterAdvances', { amount: money(figures.advancesMinor) }) : t('kpi.withoutAdvances');
    const paidNote = settled ? t('kpi.settled') : advances;
    return (
        <div className="space-y-default">
            <div className="grid grid-cols-2 gap-default md:grid-cols-4" id="erp-cit-figures">
                <KPIStat size="sm" label={t('kpi.accounting')} value={figures ? money(figures.accountingResultMinor) : none} data-testid="erp-cit-kpi-accounting" />
                <KPIStat size="sm" label={t('kpi.taxResult')} value={figures ? money(figures.taxResultMinor) : none} data-testid="erp-cit-kpi-result" />
                <KPIStat size="sm" label={t('kpi.taxDue')} value={figures ? money(figures.taxDueMinor) : none} data-testid="erp-cit-kpi-due" />
                <KPIStat
                    size="sm"
                    label={overpaid ? t('kpi.overpaid') : t('kpi.toPay')}
                    value={figures ? money(overpaid ? figures.balanceMinor.slice(1) : figures.balanceMinor) : none}
                    description={figures ? paidNote : undefined}
                    data-testid="erp-cit-kpi-balance"
                />
            </div>
            <ToggleGroup
                size="sm"
                ariaLabel={t('view.label')}
                selected={view}
                selectAction={(value) => go(citViewOf(value))}
                options={CIT_VIEWS.map((value) => ({ value, id: `erp-cit-view-${value}`, label: t(`view.${value}`) }))}
            />
        </div>
    );
}
