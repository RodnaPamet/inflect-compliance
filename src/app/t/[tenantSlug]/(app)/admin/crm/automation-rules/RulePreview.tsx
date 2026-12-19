'use client';

/**
 * What a rule would do now, as the server planned it (Inflect Business
 * P11.3a2): how many idle deals it would follow up, how many it would leave
 * (already followed up for this idle period, cooling down, over the daily
 * limit), and the deals themselves, oldest idle first. Nothing here was
 * written. A read that stopped at its cap says so; the next sweep continues.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { PREVIEW_DECISION_VARIANT, PREVIEW_DECISIONS, type RulePreviewWire } from './automation-rule-ui';

/** The most deals the preview lists; the counts cover every one read. */
export const PREVIEW_LISTED_MAX = 25;

export function RulePreview({ preview }: { preview: RulePreviewWire }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const listed = preview.candidates.slice(0, PREVIEW_LISTED_MAX);
    const more = preview.candidates.length - listed.length;

    return (
        <div className="space-y-default" id="crm-automation-preview">
            <p className="text-sm text-content-default" id="crm-automation-preview-summary">
                {t('crm.settings.automation.previewSummary', {
                    count: preview.counts.FIRE,
                    left: preview.firingsLeftToday,
                })}
            </p>
            <div className="flex flex-wrap items-center gap-tight" id="crm-automation-preview-counts">
                {PREVIEW_DECISIONS.map((decision) => (
                    <StatusBadge key={decision} variant={PREVIEW_DECISION_VARIANT[decision]} size="sm">
                        {t(`crm.settings.automation.decisionCount.${decision}` as Parameters<typeof t>[0], { count: preview.counts[decision] })}
                    </StatusBadge>
                ))}
            </div>
            {preview.truncated && (
                <InlineNotice variant="info" id="crm-automation-preview-truncated">
                    {t('crm.settings.automation.previewTruncated')}
                </InlineNotice>
            )}
            {listed.length === 0 ? (
                <p className="text-sm text-content-muted" id="crm-automation-preview-none">
                    {t('crm.settings.automation.previewNone')}
                </p>
            ) : (
                <ul className="space-y-compact" id="crm-automation-preview-list">
                    {listed.map((candidate) => (
                        <ShadedRow as="li" key={candidate.dealId} padding="none">
                            <div className="flex flex-wrap items-center gap-default p-3 text-sm">
                                <span className="min-w-0 flex-1 space-y-tight">
                                    <Link
                                        href={`/t/${tenantSlug}/crm/deals?deal=${encodeURIComponent(candidate.dealId)}`}
                                        className="block font-medium text-content-info hover:underline"
                                    >
                                        {candidate.title}
                                    </Link>
                                    <span className="block text-content-muted">
                                        {t('crm.settings.automation.idleSince', { when: formatDateTime(candidate.idleSince) })}
                                    </span>
                                </span>
                                <StatusBadge variant={PREVIEW_DECISION_VARIANT[candidate.decision]} size="sm">
                                    {t(`crm.settings.automation.decision.${candidate.decision}` as Parameters<typeof t>[0])}
                                </StatusBadge>
                            </div>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {more > 0 && (
                <p className="text-sm text-content-muted" id="crm-automation-preview-more">
                    {t('crm.settings.automation.previewMore', { count: more })}
                </p>
            )}
        </div>
    );
}
