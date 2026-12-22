'use client';

/**
 * Where the register stands (Inflect Business P18): what waits for a second
 * person, the last month whose depreciation is in the ledger, and whether an
 * accountant has reviewed the tax rates. Under it, the switch between the
 * page's four views. A figure not read yet is a dash, never a zero.
 */
import { useTranslations } from 'next-intl';
import { KPIStat } from '@/components/ui/metric';
import { StatusBadge } from '@/components/ui/status-badge';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { ASSET_VIEWS, assetViewOf, type AssetsWire, type AssetView, type DepreciationRunsWire } from '@/lib/erp/assets/register-ui';
import { ASSET_TAX_RULESET } from '@/lib/erp/assets/tax-ruleset';

export function AssetsStrip({
    waiting,
    runs,
    view,
    onView,
}: {
    /** The assets submitted for approval. */
    waiting: AssetsWire | null;
    /** The newest batches of the book. */
    runs: DepreciationRunsWire | null;
    view: AssetView;
    onView: (view: AssetView) => void;
}) {
    const t = useTranslations('modules');
    const none = <span className="text-content-muted">—</span>;
    const toApprove = waiting?.assets.length ?? 0;
    const prepared = runs?.runs.filter((r) => r.runStatus === 'PREPARED') ?? [];
    const posted = runs?.runs.find((r) => r.runStatus === 'POSTED') ?? null;
    const reviewed = ASSET_TAX_RULESET.status === 'REVIEWED';
    return (
        <div className="space-y-default">
            <div className="grid grid-cols-2 gap-default md:grid-cols-4" id="erp-assets-status">
                <KPIStat
                    size="sm"
                    label={t('erp.assetRegister.kpi.waiting')}
                    value={waiting ? `${toApprove}${waiting.nextCursor ? '+' : ''}` : none}
                    description={waiting ? t('erp.assetRegister.kpi.waitingDesc') : undefined}
                    tone={toApprove > 0 ? 'attention' : 'default'}
                    data-testid="erp-assets-kpi-waiting"
                />
                <KPIStat
                    size="sm"
                    label={t('erp.assetRegister.kpi.batches')}
                    value={runs ? prepared.length : none}
                    description={prepared[0] ? t('erp.assetRegister.kpi.batchesDesc', { period: prepared[0].periodCode }) : undefined}
                    tone={prepared.length > 0 ? 'attention' : 'default'}
                    data-testid="erp-assets-kpi-batches"
                />
                <KPIStat
                    size="sm"
                    label={t('erp.assetRegister.kpi.through')}
                    value={posted ? posted.periodCode : none}
                    description={runs && !posted && !runs.nextCursor ? t('erp.assetRegister.kpi.throughNone') : undefined}
                    data-testid="erp-assets-kpi-through"
                />
                <KPIStat
                    size="sm"
                    label={t('erp.assetRegister.kpi.taxRates')}
                    value={
                        // In Bulgarian the words are wider than half a phone, so the badge may wrap.
                        <StatusBadge variant={reviewed ? 'success' : 'warning'} className="whitespace-normal">
                            {reviewed ? t('erp.assetRegister.kpi.taxReviewed') : t('erp.assetRegister.kpi.taxNotReviewed')}
                        </StatusBadge>
                    }
                    description={ASSET_TAX_RULESET.basis}
                    data-testid="erp-assets-kpi-tax"
                />
            </div>
            <ToggleGroup
                size="sm"
                ariaLabel={t('erp.assetRegister.view.label')}
                selected={view}
                selectAction={(value) => onView(assetViewOf(value))}
                options={ASSET_VIEWS.map((value) => ({ value, id: `erp-assets-view-${value}`, label: t(`erp.assetRegister.view.${value}`) }))}
            />
        </div>
    );
}
