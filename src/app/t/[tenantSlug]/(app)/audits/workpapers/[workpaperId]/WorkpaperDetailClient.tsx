'use client';

/**
 * ONE OF THE AUDITOR AGENT'S WORKPAPERS (#6034).
 *
 * The record as the agent wrote it — population, sample, each unit's outcome,
 * the exceptions and the conclusion — with the agent's narrative and the
 * findings linked to it. The same view internal audit re-performs from
 * (`WorkpaperRecord`, shared), without the review. Read-only.
 */
import { useTranslations } from 'next-intl';

import { WorkpaperRecord, type WorkpaperNarrative, type WorkpaperRecordData } from '@/components/audits/WorkpaperRecord';
import { useWorkpaperLabels } from '@/components/audits/workpaper-labels';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { MetaStrip } from '@/components/ui/meta-strip';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';

import { WORKPAPERS_ENDPOINT, conclusionVariant } from '../WorkpapersClient';

/** `GET /api/t/:slug/audits/workpapers/:workpaperId`. */
export interface WorkpaperDetailPayload {
    workpaper: WorkpaperRecordData;
    narrative: WorkpaperNarrative | null;
    auditorAgent: { id: string; name: string } | null;
}

export function WorkpaperDetailClient({ tenantSlug, workpaperId }: { tenantSlug: string; workpaperId: string }) {
    const t = useTranslations('audits');
    const labels = useWorkpaperLabels();
    const { data, error, isLoading, mutate } = useTenantSWR<WorkpaperDetailPayload>(
        `${WORKPAPERS_ENDPOINT}/${encodeURIComponent(workpaperId)}`,
    );
    const wp = data?.workpaper;
    const title = wp
        ? t('workpaperReviews.procedureValue', { procedure: labels.procedure(wp.procedureId), version: wp.catalogueVersion })
        : t('workpapers.detailTitle');

    return (
        <EntityDetailLayout
            back={{ smart: true }}
            breadcrumbs={[
                { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                { label: t('workpapers.crumb'), href: `/t/${tenantSlug}/audits/workpapers` },
                { label: wp ? wp.periodLabel : t('workpapers.detailTitle') },
            ]}
            title={title}
            meta={
                wp ? (
                    <MetaStrip
                        items={[
                            {
                                kind: 'status',
                                label: t('workpaperReviews.fieldConclusion'),
                                value: labels.conclusion(wp.conclusion, wp.conclusionBasis),
                                variant: conclusionVariant(wp.conclusion),
                            },
                            { label: t('workpaperReviews.fieldPeriod'), value: wp.periodLabel },
                            { kind: 'metric', label: t('workpapers.colExceptions'), value: wp.exceptionsJson.length },
                        ]}
                    />
                ) : undefined
            }
            loading={isLoading || (!data && !error)}
            error={
                error
                    ? { message: extractMutationError(error, t('workpapers.loadFailed')), onRetry: () => void mutate() }
                    : null
            }
            id="workpaper-detail"
        >
            {wp ? (
                <div className="space-y-section" data-testid="workpaper-detail">
                    <WorkpaperRecord workpaper={wp} narrative={data?.narrative ?? null} auditorAgent={data?.auditorAgent} />
                </div>
            ) : null}
        </EntityDetailLayout>
    );
}
