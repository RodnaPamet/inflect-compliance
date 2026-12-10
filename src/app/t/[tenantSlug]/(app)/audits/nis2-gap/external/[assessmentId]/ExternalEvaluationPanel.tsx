'use client';

/**
 * THE EVALUATION OF AN EXTERNAL NIS2 ASSESSMENT (#6288, epic #6286).
 *
 * "Evaluate evidence" asks Claude, domain by domain, for a verdict on each of
 * the gap questions from the assessment's passages. The run is a background
 * job; this panel follows it and then lists every question's drafted verdict.
 * Each verdict is an AI draft until an assessor confirms it (owner decision
 * 3; the review is step 3), and the panel says so on every row.
 *
 * A row opens a sheet with the rationale, the gap, the remediation steps and
 * the citations: the file, page and passage each quote was found in.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { DataTable, createColumns } from '@/components/ui/table';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip } from '@/components/ui/meta-strip';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useToast } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { apiErrorMessage } from '@/lib/api-error';
import { CACHE_KEYS } from '@/lib/swr-keys';

/** How often the panel re-reads while a run is queued or running. */
const RUNNING_POLL_MS = 5000;

export type EvaluationVerdict = 'MET' | 'PARTIAL' | 'NOT_MET' | 'NO_EVIDENCE' | 'NOT_ASSESSED';
export type EvaluationRunStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';

export interface EvaluationCitation {
    fileId: string;
    fileName: string;
    page: number | null;
    sectionPath: string | null;
    quote: string;
}

export interface EvaluationItem {
    questionId: string;
    domainId: number;
    domainCode: string;
    domainName: Record<string, string>;
    question: Record<string, string>;
    legalBasis: string;
    verdict: EvaluationVerdict;
    verdictReason: string | null;
    modelVerdict: string | null;
    rationale: string | null;
    gap: string | null;
    remediation: string[];
    citations: EvaluationCitation[];
    citationsDropped: number;
}

export interface EvaluationRun {
    id: string;
    status: EvaluationRunStatus;
    statusReason: string | null;
    provider: string | null;
    model: string | null;
    domainsTotal: number;
    domainsDone: number;
    filesRead: number;
    passagesSent: number;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
}

export interface EvaluationView {
    run: EvaluationRun | null;
    items: EvaluationItem[];
}

export const VERDICT_VARIANT: Record<EvaluationVerdict, StatusBadgeVariant> = {
    MET: 'success',
    PARTIAL: 'warning',
    NOT_MET: 'error',
    NO_EVIDENCE: 'neutral',
    NOT_ASSESSED: 'neutral',
};

const VERDICT_ORDER: readonly EvaluationVerdict[] = ['MET', 'PARTIAL', 'NOT_MET', 'NO_EVIDENCE', 'NOT_ASSESSED'];

export function isRunLive(run: EvaluationRun | null | undefined): boolean {
    return run?.status === 'QUEUED' || run?.status === 'RUNNING';
}

function localized(value: Record<string, string>, locale: string): string {
    return value[locale] || value.en || Object.values(value)[0] || '';
}

export function ExternalEvaluationPanel({
    assessmentId,
    canRun,
    readyCount,
}: {
    assessmentId: string;
    canRun: boolean;
    readyCount: number;
}) {
    const t = useTranslations('audits');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [starting, setStarting] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);

    const path = CACHE_KEYS.audits.nis2ExternalEvaluation(assessmentId);
    const { data, mutate } = useTenantSWR<EvaluationView>(path, {
        refreshInterval: (latest?: EvaluationView) => (isRunLive(latest?.run) ? RUNNING_POLL_MS : 0),
    });
    const run = data?.run ?? null;
    const items = useMemo(() => data?.items ?? [], [data]);
    const live = isRunLive(run);
    const open = items.find((i) => i.questionId === openId) ?? null;

    const tally = useMemo(() => {
        const counts = new Map<EvaluationVerdict, number>();
        for (const item of items) counts.set(item.verdict, (counts.get(item.verdict) ?? 0) + 1);
        return counts;
    }, [items]);

    const reasonText = useCallback(
        (code: string) =>
            typeof t.has === 'function' && t.has(`nis2Evaluation.reason.${code}`)
                ? t(`nis2Evaluation.reason.${code}`)
                : t('nis2Evaluation.reason.unknown', { code }),
        [t],
    );

    const start = useCallback(async () => {
        setStarting(true);
        try {
            const res = await fetch(apiUrl(path), { method: 'POST' });
            if (!res.ok) {
                const body = await res.json().catch(() => null);
                const reason = (body as { error?: { details?: { reason?: string } } } | null)?.error?.details?.reason;
                toast.error(reason ? reasonText(reason) : apiErrorMessage(body, t('nis2Evaluation.startFailed')));
            }
            await mutate();
        } finally {
            setStarting(false);
        }
    }, [apiUrl, path, mutate, toast, t, reasonText]);

    const columns = createColumns<EvaluationItem>([
        {
            id: 'question',
            header: t('nis2Evaluation.colQuestion'),
            cell: ({ row }) => (
                <div className="space-y-tight" data-testid={`nis2-evaluation-item-${row.original.questionId}`}>
                    <p className="text-xs text-content-muted">
                        {row.original.domainCode} · {row.original.questionId}
                    </p>
                    <p className="text-content-default">{localized(row.original.question, locale)}</p>
                </div>
            ),
        },
        {
            id: 'verdict',
            header: t('nis2Evaluation.colVerdict'),
            cell: ({ row }) => (
                <div className="space-y-tight">
                    <StatusBadge variant={VERDICT_VARIANT[row.original.verdict]}>
                        {t(`nis2Evaluation.verdict.${row.original.verdict}`)}
                    </StatusBadge>
                    <p className="text-xs text-content-muted">{t('nis2Evaluation.aiDraft')}</p>
                </div>
            ),
        },
        {
            id: 'citations',
            header: t('nis2Evaluation.colCitations'),
            cell: ({ row }) => <span className="text-content-muted">{row.original.citations.length}</span>,
        },
        {
            id: 'gap',
            header: t('nis2Evaluation.colGap'),
            cell: ({ row }) => (
                <span className="line-clamp-2 text-content-muted">
                    {row.original.verdictReason && row.original.verdict === 'NOT_ASSESSED'
                        ? reasonText(row.original.verdictReason)
                        : row.original.gap || '—'}
                </span>
            ),
        },
    ]);

    const startLabel = run ? t('nis2Evaluation.evaluateAgain') : t('nis2Evaluation.evaluate');

    return (
        <div className="space-y-section" data-testid="nis2-evaluation-panel">
            <div className="flex flex-wrap items-center justify-between gap-default">
                <p className="max-w-prose text-sm text-content-muted">{t('nis2Evaluation.about')}</p>
                {canRun ? (
                    <Button
                        variant="secondary"
                        onClick={() => void start()}
                        disabled={starting || live || readyCount === 0}
                        data-testid="nis2-evaluation-start"
                    >
                        {startLabel}
                    </Button>
                ) : null}
            </div>

            {canRun && readyCount === 0 ? (
                <InlineNotice variant="info">{t('nis2Evaluation.needsReadFile')}</InlineNotice>
            ) : null}

            {run && live ? (
                <InlineNotice variant="info" data-testid="nis2-evaluation-progress">
                    {run.status === 'QUEUED'
                        ? t('nis2Evaluation.queued')
                        : t('nis2Evaluation.progress', { done: run.domainsDone, total: run.domainsTotal })}
                </InlineNotice>
            ) : null}
            {run?.status === 'FAILED' ? (
                <InlineNotice variant="error" data-testid="nis2-evaluation-failed">
                    {t('nis2Evaluation.failed', { reason: reasonText(run.statusReason ?? 'UNEXPECTED') })}
                </InlineNotice>
            ) : null}
            {run?.status === 'PARTIAL' ? (
                <InlineNotice variant="warning" data-testid="nis2-evaluation-partial">
                    {t('nis2Evaluation.partial', {
                        count: tally.get('NOT_ASSESSED') ?? 0,
                        reason: reasonText(run.statusReason ?? 'UNEXPECTED'),
                    })}
                </InlineNotice>
            ) : null}
            {run?.provider === 'stub' && !live ? (
                <InlineNotice variant="warning">{t('nis2Evaluation.stub')}</InlineNotice>
            ) : null}

            {items.length > 0 ? (
                <>
                    <MetaStrip
                        items={[
                            ...VERDICT_ORDER.filter((v) => (tally.get(v) ?? 0) > 0).map((v) => ({
                                kind: 'metric' as const,
                                label: t(`nis2Evaluation.verdict.${v}`),
                                value: tally.get(v) ?? 0,
                            })),
                            { kind: 'metric' as const, label: t('nis2Evaluation.filesRead'), value: run?.filesRead ?? 0 },
                        ]}
                    />
                    <InlineNotice variant="info">{t('nis2Evaluation.draftNotice')}</InlineNotice>
                    <DataTable
                        data-testid="nis2-evaluation-table"
                        data={items}
                        columns={columns}
                        getRowId={(i) => i.questionId}
                        selectionEnabled={false}
                        onRowClick={(row) => setOpenId(row.original.questionId)}
                        resourceName={(plural) =>
                            plural ? t('nis2Evaluation.resourcePlural') : t('nis2Evaluation.resourceSingular')
                        }
                    />
                </>
            ) : !run ? (
                <InlineEmptyState
                    title={t('nis2Evaluation.emptyTitle')}
                    description={canRun ? t('nis2Evaluation.emptyDesc') : t('nis2Evaluation.emptyDescReader')}
                />
            ) : null}

            <Sheet open={open !== null} onOpenChange={(v) => !v && setOpenId(null)}>
                {open ? (
                    <>
                        <Sheet.Header>
                            <Sheet.Title>
                                {open.domainCode} · {open.questionId}
                            </Sheet.Title>
                            <Sheet.Description>{localized(open.question, locale)}</Sheet.Description>
                        </Sheet.Header>
                        <Sheet.Body>
                            <div className="space-y-default" data-testid="nis2-evaluation-sheet">
                                <div className="flex flex-wrap items-center gap-tight">
                                    <StatusBadge variant={VERDICT_VARIANT[open.verdict]}>
                                        {t(`nis2Evaluation.verdict.${open.verdict}`)}
                                    </StatusBadge>
                                    <span className="text-xs text-content-muted">{t('nis2Evaluation.aiDraft')}</span>
                                </div>
                                {open.legalBasis ? (
                                    <p className="text-xs text-content-muted">
                                        {t('nis2Evaluation.legalBasis')}: {open.legalBasis}
                                    </p>
                                ) : null}
                                {open.verdictReason ? (
                                    <InlineNotice variant="warning">
                                        {open.verdictReason === 'NO_VERIFIED_CITATION' && open.modelVerdict
                                            ? t('nis2Evaluation.lowered', {
                                                  verdict: t(`nis2Evaluation.verdict.${open.modelVerdict}`),
                                              })
                                            : reasonText(open.verdictReason)}
                                    </InlineNotice>
                                ) : null}
                                {open.rationale ? (
                                    <section className="space-y-tight">
                                        <Heading level={3}>{t('nis2Evaluation.rationale')}</Heading>
                                        <p className="text-sm text-content-default">{open.rationale}</p>
                                    </section>
                                ) : null}
                                {open.gap ? (
                                    <section className="space-y-tight">
                                        <Heading level={3}>{t('nis2Evaluation.gap')}</Heading>
                                        <p className="text-sm text-content-default">{open.gap}</p>
                                    </section>
                                ) : null}
                                {open.remediation.length > 0 ? (
                                    <section className="space-y-tight">
                                        <Heading level={3}>{t('nis2Evaluation.remediation')}</Heading>
                                        <ol className="list-decimal space-y-tight pl-5 text-sm text-content-default">
                                            {open.remediation.map((step, i) => (
                                                <li key={i}>{step}</li>
                                            ))}
                                        </ol>
                                    </section>
                                ) : null}
                                <section className="space-y-tight">
                                    <Heading level={3}>{t('nis2Evaluation.citations')}</Heading>
                                    {open.citations.length === 0 ? (
                                        <p className="text-sm text-content-muted">{t('nis2Evaluation.citationsNone')}</p>
                                    ) : (
                                        <ul className="space-y-default">
                                            {open.citations.map((c, i) => (
                                                <li key={i} className="space-y-tight" data-testid="nis2-evaluation-citation">
                                                    <p className="break-all text-xs text-content-muted">
                                                        {c.fileName}
                                                        {c.page !== null ? ` · ${t('nis2Evaluation.page', { page: c.page })}` : ''}
                                                        {c.sectionPath ? ` · ${c.sectionPath}` : ''}
                                                    </p>
                                                    <blockquote className="border-l-2 border-border-subtle pl-3 text-sm text-content-default">
                                                        {c.quote}
                                                    </blockquote>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                    {open.citationsDropped > 0 ? (
                                        <p className="text-xs text-content-muted">
                                            {t('nis2Evaluation.citationsDropped', { count: open.citationsDropped })}
                                        </p>
                                    ) : null}
                                </section>
                            </div>
                        </Sheet.Body>
                    </>
                ) : null}
            </Sheet>
        </div>
    );
}
