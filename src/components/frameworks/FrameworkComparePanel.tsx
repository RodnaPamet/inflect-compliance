'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { ErrorState } from '@/components/ui/error-state';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { KPIStat } from '@/components/ui/metric';
import { SkeletonCard } from '@/components/ui/skeleton';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { DataTable, createColumns } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import { ApiClientError } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { CACHE_KEYS } from '@/lib/swr-keys';
import type { MappingReportCut } from '@/lib/mapping-report-bounds';
import { MappingReportCuts } from './MappingReportCuts';
import { ControlLinks } from './RequirementTraceabilitySheet';

/**
 * "Compare with another framework" on a framework's Coverage tab. The reader
 * chooses another framework; the panel reads `?action=gap-analysis` and shows
 * which of that framework's requirements this one's curated mappings reach,
 * and so what it ADDS — the requirements no mapping reaches — with the
 * tenant's own controls on each.
 *
 * No percentage is shown: a comparison over no requirements reads as nothing
 * to compare, never as 100%. A cut read names its bound, and a walk the depth
 * bound stopped (`depthLimited`) says a requirement read as not reached may
 * still be reachable further on.
 */

type GapStatus = 'COVERED' | 'PARTIALLY_COVERED' | 'REVIEW_NEEDED' | 'NOT_COVERED';
type MappingStrength = 'EQUAL' | 'SUPERSET' | 'SUBSET' | 'INTERSECT' | 'RELATED';

export interface ComparisonEntry {
    code: string;
    title: string;
    status: GapStatus;
    bestSource: { code: string; strength: MappingStrength; isDirect: boolean; depth: number } | null;
    controls: { id: string; code: string | null; name: string; status: string }[];
}

export interface FrameworkComparisonPayload {
    framework: { key: string; name: string };
    against: { key: string; name: string };
    total: number;
    summary: { covered: number; partiallyCovered: number; reviewNeeded: number; notCovered: number };
    entries: ComparisonEntry[];
    maxDepth: number;
    depthLimited: boolean;
    truncated: boolean;
    truncatedBy?: MappingReportCut[];
}

const STATUS_VARIANT: Record<GapStatus, StatusBadgeVariant> = {
    NOT_COVERED: 'warning',
    REVIEW_NEEDED: 'info',
    PARTIALLY_COVERED: 'neutral',
    COVERED: 'success',
};

export function FrameworkComparePanel({
    tenantSlug,
    frameworkKey,
}: {
    tenantSlug: string;
    frameworkKey: string;
}) {
    const t = useTranslations('frameworks');
    const tc = useContentText();
    const [against, setAgainst] = useState<ComboboxOption | null>(null);

    const {
        data: frameworks,
        error: listError,
        mutate: reloadList,
    } = useTenantSWR<{ key: string; name: string }[]>(CACHE_KEYS.frameworks.list());
    const options = useMemo<ComboboxOption[] | undefined>(
        () =>
            frameworks
                ?.filter((f) => f.key !== frameworkKey)
                .map((f) => ({ value: f.key, label: tc(f.name) ?? f.key, keywords: [f.key, f.name] })),
        [frameworks, frameworkKey, tc],
    );

    return (
        <Card density="compact" id="framework-compare-panel" data-testid="framework-compare-panel">
            <div className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3}>{t('detail.compare.heading')}</Heading>
                    <p className="text-sm text-content-muted">{t('detail.compare.description')}</p>
                </div>
                {listError && !frameworks ? (
                    // Undefined options read as "still loading" to the picker,
                    // so a failed list would leave it spinning for good.
                    <ErrorState
                        title={t('detail.compare.errorList')}
                        onRetry={() => void reloadList()}
                        retryLabel={t('detail.mappingDepth.retry')}
                    />
                ) : (
                    <>
                        <Combobox
                            id="framework-compare-select"
                            selected={against}
                            setSelected={(option) => setAgainst(option)}
                            options={options}
                            placeholder={t('detail.compare.choose')}
                            searchPlaceholder={t('detail.compare.search')}
                            matchTriggerWidth
                        />
                        {against ? (
                            <Comparison tenantSlug={tenantSlug} frameworkKey={frameworkKey} againstKey={against.value} />
                        ) : (
                            <p className="text-sm text-content-subtle">{t('detail.compare.chooseHint')}</p>
                        )}
                    </>
                )}
            </div>
        </Card>
    );
}

function Comparison({
    tenantSlug,
    frameworkKey,
    againstKey,
}: {
    tenantSlug: string;
    frameworkKey: string;
    againstKey: string;
}) {
    const t = useTranslations('frameworks');
    const { data, error, isLoading, mutate } = useTenantSWR<FrameworkComparisonPayload>(
        `/frameworks/${encodeURIComponent(frameworkKey)}?action=gap-analysis&against=${encodeURIComponent(againstKey)}`,
        // Curated reference data that changes on a library import, and a walk
        // to read: returning to the tab is no reason to run it again.
        { revalidateOnFocus: false },
    );
    if (error) {
        const sameFramework =
            error instanceof ApiClientError &&
            (error.details as { reason?: string } | undefined)?.reason === 'SAME_FRAMEWORK';
        return (
            <ErrorState
                title={sameFramework ? t('detail.compare.sameFramework') : t('detail.mappingDepth.errorLoad')}
                onRetry={sameFramework ? undefined : () => void mutate()}
                retryLabel={t('detail.mappingDepth.retry')}
            />
        );
    }
    if (isLoading || !data) return <SkeletonCard lines={4} />;
    return <ComparisonBody tenantSlug={tenantSlug} report={data} />;
}

export function ComparisonBody({ tenantSlug, report }: { tenantSlug: string; report: FrameworkComparisonPayload }) {
    const t = useTranslations('frameworks');
    const tc = useContentText();

    const columns = useMemo(
        () =>
            createColumns<ComparisonEntry>([
                {
                    id: 'requirement',
                    header: t('detail.compare.colRequirement'),
                    accessorFn: (e) => e.code,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-baseline gap-compact">
                            <code className="font-mono text-xs text-content-subtle">{row.original.code}</code>
                            <span className="text-content-muted">{tc(row.original.title)}</span>
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('detail.compare.colStatus'),
                    accessorFn: (e) => e.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={STATUS_VARIANT[row.original.status] ?? 'neutral'} size="sm" icon={null}>
                            {t(`detail.compare.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'from',
                    header: t('detail.compare.colFrom'),
                    accessorFn: (e) => e.bestSource?.code ?? '',
                    cell: ({ row }) => {
                        const source = row.original.bestSource;
                        if (!source) return <span className="text-content-subtle">—</span>;
                        return (
                            <span className="flex flex-wrap items-baseline gap-compact">
                                <code className="font-mono text-xs text-content-subtle">{source.code}</code>
                                <span className="text-xs text-content-muted">
                                    {t(`detail.mappingDepth.strength.${source.strength}`)}
                                    {' · '}
                                    {source.isDirect
                                        ? t('detail.mappingDepth.direct')
                                        : t('detail.mappingDepth.viaHops', { count: source.depth })}
                                </span>
                            </span>
                        );
                    },
                },
                {
                    id: 'controls',
                    header: t('detail.compare.colControls'),
                    accessorFn: (e) => e.controls.length,
                    cell: ({ row }) => <ControlLinks tenantSlug={tenantSlug} controls={row.original.controls} />,
                },
            ]),
        [t, tc, tenantSlug],
    );

    return (
        <div className="space-y-default" data-testid="framework-compare-result">
            <MappingReportCuts
                depthLimited={report.depthLimited}
                maxDepth={report.maxDepth}
                truncatedBy={report.truncatedBy}
                idPrefix="framework-compare"
            />
            {report.total === 0 || report.entries.length === 0 ? (
                <InlineEmptyState title={t('detail.compare.emptyTitle')} description={t('detail.compare.emptyDescription')} />
            ) : (
                <>
                    <div className="grid grid-cols-2 gap-compact sm:grid-cols-4">
                        <KPIStat
                            value={report.summary.notCovered}
                            label={t('detail.compare.countAdds')}
                            tone={report.summary.notCovered > 0 ? 'attention' : 'default'}
                        />
                        <KPIStat value={report.summary.reviewNeeded} label={t('detail.compare.countReview')} />
                        <KPIStat value={report.summary.partiallyCovered} label={t('detail.compare.countPartial')} />
                        <KPIStat value={report.summary.covered} label={t('detail.compare.countCovered')} />
                    </div>
                    <DataTable
                        data={report.entries}
                        columns={columns}
                        getRowId={(e) => e.code}
                        emptyState={t('detail.compare.emptyTitle')}
                        data-testid="framework-compare-table"
                    />
                </>
            )}
        </div>
    );
}
