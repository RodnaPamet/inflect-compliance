'use client';

/**
 * What the year's statements rest on (Inflect Business P18.3): the reporting
 * profile, the figures of the year before, the accounts without a line and
 * the newest statements; and the switch between the page's four views.
 */
import { useTranslations } from 'next-intl';
import { KPIStat } from '@/components/ui/metric';
import { StatusBadge } from '@/components/ui/status-badge';
import { ToggleGroup } from '@/components/ui/toggle-group';
import {
    ERP_STATEMENT_VIEWS,
    STATEMENT_PROPOSAL_VARIANT,
    STATEMENT_SET_VARIANT,
    statementViewOf,
    type ErpStatementView,
    statementStatusVariant,
    statementStatusKey,
} from '@/lib/erp/statements/statements-ui';
import type { StatementReads } from './StatementsClient';

/** The record in force, else the one waiting for a decision. */
function standing<T extends string>(statuses: readonly T[]): T | null {
    return statuses.find((s) => s === 'APPROVED') ?? statuses.find((s) => s === 'PROPOSED') ?? null;
}

export function ReadinessStrip({
    sets,
    profiles,
    comparatives,
    mappings,
    year,
    view,
    onView,
}: StatementReads & { year: string | null; view: ErpStatementView; onView: (view: ErpStatementView) => void }) {
    const t = useTranslations('modules.erp.financialStatements');
    const none = <span className="text-content-muted">—</span>;
    const profile = profiles ? standing(profiles.items.map((p) => p.profileStatus)) : null;
    const prior = comparatives ? standing(comparatives.items.map((c) => c.comparativeStatus)) : null;
    const newest = sets?.items[0] ?? null;
    return (
        <div className="space-y-default">
            <div className="grid grid-cols-2 gap-default md:grid-cols-4" id="erp-statements-status">
                <KPIStat
                    size="sm"
                    label={t('kpi.profile')}
                    value={profile ? <StatusBadge variant={statementStatusVariant(STATEMENT_PROPOSAL_VARIANT, profile)}>{t(`proposalStatus.${statementStatusKey(STATEMENT_PROPOSAL_VARIANT, profile)}`)}</StatusBadge> : profiles ? t('kpi.missing') : none}
                    description={profiles && profile !== 'APPROVED' ? t('kpi.profileNeeded') : undefined}
                    tone={profiles && profile !== 'APPROVED' ? 'attention' : 'default'}
                    data-testid="erp-statements-kpi-profile"
                />
                <KPIStat
                    size="sm"
                    label={year ? t('kpi.prior', { year: String(Number(year) - 1) }) : t('kpi.priorNoYear')}
                    value={prior ? <StatusBadge variant={statementStatusVariant(STATEMENT_PROPOSAL_VARIANT, prior)}>{t(`proposalStatus.${statementStatusKey(STATEMENT_PROPOSAL_VARIANT, prior)}`)}</StatusBadge> : comparatives ? t('kpi.notEntered') : none}
                    description={comparatives && !prior ? t('kpi.priorWhen') : undefined}
                    data-testid="erp-statements-kpi-prior"
                />
                <KPIStat
                    size="sm"
                    label={t('kpi.unmapped')}
                    value={mappings ? mappings.unmappedCount : none}
                    description={mappings && mappings.unmappedCount > 0 ? t('kpi.unmappedDesc') : undefined}
                    tone={mappings && mappings.unmappedCount > 0 ? 'attention' : 'default'}
                    data-testid="erp-statements-kpi-unmapped"
                />
                <KPIStat
                    size="sm"
                    label={t('kpi.newest')}
                    value={newest ? <StatusBadge variant={statementStatusVariant(STATEMENT_SET_VARIANT, newest.setStatus)}>{t(`setStatus.${statementStatusKey(STATEMENT_SET_VARIANT, newest.setStatus)}`)}</StatusBadge> : sets ? t('kpi.notPrepared') : none}
                    description={newest ? t('kpi.newestOf', { basis: t(`basis.${newest.statementBasis}`), revision: newest.revision }) : undefined}
                    data-testid="erp-statements-kpi-newest"
                />
            </div>
            <ToggleGroup
                size="sm"
                ariaLabel={t('view.label')}
                selected={view}
                selectAction={(value) => onView(statementViewOf(value))}
                options={ERP_STATEMENT_VIEWS.map((value) => ({ value, id: `erp-statements-view-${value}`, label: t(`view.${value}`) }))}
            />
        </div>
    );
}
