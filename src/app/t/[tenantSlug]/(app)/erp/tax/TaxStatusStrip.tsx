'use client';

/**
 * Where the month stands (Inflect Business P17): the day its return is due
 * and why that day, the rules it is worked out by and whether an accountant
 * approved them, and how many documents still hold the return up. Under it,
 * the switch between the page's four views.
 */
import { useTranslations } from 'next-intl';
import { KPIStat } from '@/components/ui/metric';
import { StatusBadge } from '@/components/ui/status-badge';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ERP_TAX_VIEWS, taxViewOf, type ErpTaxView, type TaxRulesWire, type TaxSourcesWire } from '@/lib/erp/tax-ui';

export function TaxStatusStrip({
    rules,
    counts,
    view,
    onView,
}: {
    rules: TaxRulesWire | null;
    counts: TaxSourcesWire['counts'] | null;
    view: ErpTaxView;
    onView: (view: ErpTaxView) => void;
}) {
    const t = useTranslations('modules');
    const none = <span className="text-content-muted">—</span>;
    return (
        <div className="space-y-default">
            <div className="grid grid-cols-2 gap-default md:grid-cols-4" id="erp-tax-status">
                <KPIStat
                    size="sm"
                    label={t('erp.tax.kpi.due')}
                    value={rules ? formatDate(rules.deadline.dueDay) : none}
                    description={rules?.deadline.moved ? t('erp.tax.kpi.dueMoved', { day: formatDate(rules.deadline.nominalDay) }) : undefined}
                    data-testid="erp-tax-kpi-due"
                />
                <KPIStat
                    size="sm"
                    label={t('erp.tax.kpi.rules')}
                    value={
                        rules ? (
                            <StatusBadge variant={rules.approved ? 'success' : 'warning'}>
                                {rules.approved ? t('erp.tax.kpi.rulesApproved') : t('erp.tax.kpi.rulesNotApproved')}
                            </StatusBadge>
                        ) : (
                            none
                        )
                    }
                    description={rules?.version}
                    data-testid="erp-tax-kpi-rules"
                />
                <KPIStat
                    size="sm"
                    label={t('erp.tax.kpi.undecided')}
                    value={counts ? counts.unresolved : none}
                    description={counts ? t('erp.tax.kpi.ofDocuments', { count: counts.total }) : undefined}
                    tone={counts && counts.unresolved > 0 ? 'attention' : 'default'}
                    data-testid="erp-tax-kpi-undecided"
                />
                <KPIStat
                    size="sm"
                    label={t('erp.tax.kpi.stopped')}
                    value={counts ? counts.held + counts.blocked : none}
                    description={counts ? t('erp.tax.kpi.stoppedDetail', { held: counts.held, blocked: counts.blocked }) : undefined}
                    tone={counts && counts.held + counts.blocked > 0 ? 'attention' : 'default'}
                    data-testid="erp-tax-kpi-stopped"
                />
            </div>
            <ToggleGroup
                size="sm"
                ariaLabel={t('erp.tax.view.label')}
                selected={view}
                selectAction={(value) => onView(taxViewOf(value))}
                options={ERP_TAX_VIEWS.map((value) => ({ value, id: `erp-tax-view-${value}`, label: t(`erp.tax.view.${value}`) }))}
            />
        </div>
    );
}
