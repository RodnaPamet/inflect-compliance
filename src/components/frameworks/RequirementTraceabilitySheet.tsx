'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { Sheet } from '@/components/ui/sheet';
import { SkeletonCard } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { DataTable, createColumns } from '@/components/ui/table';
import { textLinkVariants } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import type { MappingReportCut } from '@/lib/mapping-report-bounds';
import { MappingReportCuts } from './MappingReportCuts';

/**
 * A requirement's "Traceability" sheet, opened from the requirement's detail
 * pane on the framework page. It reads `?action=traceability` — the mapping
 * walk from this requirement into every OTHER framework — and lists where it
 * leads, how strongly, by which route, and the tenant's controls on each.
 *
 * Each row is the OTHER requirement, so its mapping is worded as what this one
 * does for it ("Fully covers it", "Partly covers it"). The words the other two
 * reports use ("Broader", "Narrower") describe the requirement a mapping
 * starts from, which here is the one in the title, not the one on the row.
 *
 * It says what it could not show: a cut finding list names its bound, and a
 * walk that stopped at its depth bound with a mapping one hop further
 * (`depthLimited`) says more may exist beyond it. An empty result reads as
 * nothing to trace, never as "fully mapped".
 */

type MappingStrength = 'EQUAL' | 'SUPERSET' | 'SUBSET' | 'INTERSECT' | 'RELATED';

interface CoveringControl {
    id: string;
    code: string | null;
    name: string;
    status: string;
}

export interface TraceFinding {
    frameworkKey: string;
    frameworkName: string;
    requirementCode: string;
    requirementTitle: string;
    strength: MappingStrength;
    confidence: string;
    isDirect: boolean;
    depth: number;
    controls: CoveringControl[];
}

export interface RequirementTracePayload {
    framework: { key: string; name: string };
    requirement: { code: string; title: string };
    findings: TraceFinding[];
    frameworks: { key: string; name: string; findings: number }[];
    maxDepth: number;
    depthLimited: boolean;
    truncated: boolean;
    truncatedBy?: MappingReportCut[];
}

export function RequirementTraceabilitySheet({
    tenantSlug,
    frameworkKey,
    requirementCode,
    onClose,
}: {
    tenantSlug: string;
    frameworkKey: string;
    /** The requirement to trace; null keeps the sheet closed and reads nothing. */
    requirementCode: string | null;
    onClose: () => void;
}) {
    const t = useTranslations('frameworks');
    const open = requirementCode !== null;
    const { data, error, isLoading, mutate } = useTenantSWR<RequirementTracePayload>(
        open
            ? `/frameworks/${encodeURIComponent(frameworkKey)}?action=traceability&requirement=${encodeURIComponent(requirementCode)}`
            : null,
        // Curated reference data that changes on a library import, and a walk
        // to read: returning to the tab is no reason to run it again.
        { revalidateOnFocus: false },
    );
    const title = open ? t('detail.trace.title', { code: requirementCode }) : '';

    return (
        <Sheet
            open={open}
            onOpenChange={(next) => {
                if (!next) onClose();
            }}
            title={title}
            description={t('detail.trace.description')}
            size="lg"
        >
            {open && (
                <>
                    <Sheet.Header title={title} description={t('detail.trace.description')} />
                    <Sheet.Body>
                        <div id="requirement-traceability-sheet" data-testid="requirement-traceability-sheet">
                            {error ? (
                                <ErrorState
                                    title={t('detail.mappingDepth.errorLoad')}
                                    onRetry={() => void mutate()}
                                    retryLabel={t('detail.mappingDepth.retry')}
                                />
                            ) : isLoading || !data ? (
                                <SkeletonCard lines={4} />
                            ) : (
                                <TraceBody tenantSlug={tenantSlug} report={data} />
                            )}
                        </div>
                    </Sheet.Body>
                    <Sheet.Actions>
                        <Sheet.Close asChild>
                            <Button variant="ghost">{t('detail.trace.close')}</Button>
                        </Sheet.Close>
                    </Sheet.Actions>
                </>
            )}
        </Sheet>
    );
}

export function TraceBody({ tenantSlug, report }: { tenantSlug: string; report: RequirementTracePayload }) {
    const t = useTranslations('frameworks');
    const tc = useContentText();

    const columns = useMemo(
        () =>
            createColumns<TraceFinding>([
                {
                    id: 'framework',
                    header: t('detail.trace.colFramework'),
                    accessorFn: (f) => f.frameworkName,
                    cell: ({ row }) => <span className="text-content-default">{tc(row.original.frameworkName)}</span>,
                },
                {
                    id: 'requirement',
                    header: t('detail.trace.colRequirement'),
                    accessorFn: (f) => f.requirementCode,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-baseline gap-compact">
                            <code className="font-mono text-xs text-content-subtle">{row.original.requirementCode}</code>
                            <span className="text-content-muted">{tc(row.original.requirementTitle)}</span>
                        </span>
                    ),
                },
                {
                    id: 'strength',
                    header: t('detail.trace.colStrength'),
                    accessorFn: (f) => f.strength,
                    cell: ({ row }) => (
                        <StatusBadge variant="neutral" size="sm" icon={null}>
                            {t(`detail.trace.strength.${row.original.strength}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'route',
                    header: t('detail.trace.colRoute'),
                    accessorFn: (f) => f.depth,
                    cell: ({ row }) =>
                        row.original.isDirect
                            ? t('detail.mappingDepth.direct')
                            : t('detail.mappingDepth.viaHops', { count: row.original.depth }),
                },
                {
                    id: 'controls',
                    header: t('detail.trace.colControls'),
                    accessorFn: (f) => f.controls.length,
                    cell: ({ row }) => <ControlLinks tenantSlug={tenantSlug} controls={row.original.controls} />,
                },
            ]),
        [t, tc, tenantSlug],
    );

    return (
        <div className="space-y-default">
            <MappingReportCuts
                depthLimited={report.depthLimited}
                maxDepth={report.maxDepth}
                truncatedBy={report.truncatedBy}
                idPrefix="requirement-traceability"
            />
            {report.findings.length === 0 ? (
                <InlineEmptyState title={t('detail.trace.emptyTitle')} description={t('detail.trace.emptyDescription')} />
            ) : (
                <>
                    <div className="flex flex-wrap items-center gap-compact text-xs" data-testid="requirement-traceability-frameworks">
                        <span className="text-content-subtle">{t('detail.trace.frameworksHeading')}</span>
                        {report.frameworks.map((f) => (
                            <StatusBadge key={f.key} variant="neutral" size="sm" icon={null}>
                                {t('detail.trace.frameworkCount', { name: tc(f.name), count: f.findings })}
                            </StatusBadge>
                        ))}
                    </div>
                    <DataTable
                        data={report.findings}
                        columns={columns}
                        getRowId={(f) => `${f.frameworkKey}:${f.requirementCode}`}
                        emptyState={t('detail.trace.emptyTitle')}
                        data-testid="requirement-traceability-table"
                    />
                </>
            )}
        </div>
    );
}

export function ControlLinks({ tenantSlug, controls }: { tenantSlug: string; controls: readonly CoveringControl[] }) {
    const t = useTranslations('frameworks');
    const tc = useContentText();
    if (controls.length === 0) {
        return <span className="text-content-subtle">{t('detail.mappingDepth.noControls')}</span>;
    }
    return (
        <ul className="flex flex-wrap gap-compact">
            {controls.map((control) => (
                <li key={control.id} className="min-w-0 max-w-full">
                    <Link
                        href={`/t/${tenantSlug}/controls/${control.id}`}
                        className={cn(textLinkVariants({ tone: 'link' }), 'inline break-words')}
                    >
                        {control.code ? `${control.code} · ${tc(control.name)}` : tc(control.name)}
                    </Link>
                </li>
            ))}
        </ul>
    );
}
