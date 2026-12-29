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
 *
 * Step 3 (#6289): an administrator ACCEPTS a draft or OVERRIDES it with
 * another verdict and a note, from the sheet. The table shows each
 * question's final verdict and whether it is an AI draft or confirmed, and
 * the strip above it the score over the final verdicts, provisional until
 * every scored question is confirmed. Filters: domain, verdict, review.
 *
 * Step 4 (#6290): "Download spreadsheet" is the deliverable to the client
 * (summary, verdicts, ranked gaps with remediation steps, evidence index;
 * sources named, never quoted). From the sheet an administrator may also make
 * a task in this workspace for a confirmed gap: opt-in, one per gap.
 */
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';

import { Button, buttonVariants } from '@/components/ui/button';
import { DataTable, createColumns } from '@/components/ui/table';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip } from '@/components/ui/meta-strip';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { FormField } from '@/components/ui/form-field';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { CircleDot, Layers, UserCheck } from 'lucide-react';
import { useToast } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { apiErrorMessage } from '@/lib/api-error';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { formatDate } from '@inflect/ui/lib/format-date';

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
    /** The assessor's review (#6289); null while the verdict is an AI draft. */
    review: EvaluationReview | null;
    /** The opt-in remediation task made for this gap (#6290), if any. */
    gapTask?: { id: string; key: string | null } | null;
}

export type ReviewableVerdict = 'MET' | 'PARTIAL' | 'NOT_MET' | 'NO_EVIDENCE';

export interface EvaluationReview {
    decision: 'ACCEPTED' | 'OVERRIDDEN';
    finalVerdict: ReviewableVerdict;
    note: string | null;
    reviewedAt: string;
    reviewerName: string | null;
}

export interface EvaluationReadiness {
    overall: number;
    gapCount: number;
    fineExposureGaps: number;
    answered: number;
    total: number;
    confirmed: number;
    provisional: boolean;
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
    /** The run the verdicts are from: the latest finished one (#6289). */
    reviewedRunId?: string | null;
    items: EvaluationItem[];
    readiness?: EvaluationReadiness | null;
}

const REVIEWABLE: readonly ReviewableVerdict[] = ['MET', 'PARTIAL', 'NOT_MET', 'NO_EVIDENCE'];
/** The final verdicts that make a question a gap. */
const GAP_VERDICTS: ReadonlySet<EvaluationVerdict> = new Set(['PARTIAL', 'NOT_MET', 'NO_EVIDENCE']);

/** The verdict that counts: the assessor's where there is one, else the draft. */
export function finalVerdictOf(item: EvaluationItem): EvaluationVerdict {
    return item.review?.finalVerdict ?? item.verdict;
}

type ReviewState = 'DRAFT' | 'ACCEPTED' | 'OVERRIDDEN';
function reviewStateOf(item: EvaluationItem): ReviewState {
    return item.review?.decision ?? 'DRAFT';
}

const FILTER_KEYS = ['domain', 'verdict', 'review'] as const;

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

type Translate = ReturnType<typeof useTranslations>;

function buildFilterDefs(t: Translate, items: readonly EvaluationItem[], locale: string) {
    const domains: Record<string, string> = {};
    for (const item of items) {
        if (!(item.domainCode in domains)) {
            domains[item.domainCode] = `${item.domainCode} · ${localized(item.domainName, locale)}`;
        }
    }
    return createTypedFilterDefs()({
        domain: {
            label: t('nis2Evaluation.filterDomain'),
            icon: Layers,
            options: optionsFromEnum(domains),
            multiple: true,
            resetBehavior: 'clearable',
        },
        verdict: {
            label: t('nis2Evaluation.filterVerdict'),
            icon: CircleDot,
            options: optionsFromEnum(
                Object.fromEntries(VERDICT_ORDER.map((v) => [v, t(`nis2Evaluation.verdict.${v}`)])),
            ),
            multiple: true,
            resetBehavior: 'clearable',
        },
        review: {
            label: t('nis2Evaluation.filterReview'),
            icon: UserCheck,
            options: optionsFromEnum({
                DRAFT: t('nis2Evaluation.aiDraft'),
                ACCEPTED: t('nis2Evaluation.reviewState.ACCEPTED'),
                OVERRIDDEN: t('nis2Evaluation.reviewState.OVERRIDDEN'),
            }),
            multiple: true,
            resetBehavior: 'clearable',
        },
    } as const).filters;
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
    const path = CACHE_KEYS.audits.nis2ExternalEvaluation(assessmentId);
    const { data, mutate } = useTenantSWR<EvaluationView>(path, {
        // The default would swallow every other ask.
        dedupingInterval: RUNNING_POLL_MS - 1000,
        refreshInterval: (latest?: EvaluationView) => (isRunLive(latest?.run) ? RUNNING_POLL_MS : 0),
    });
    const items = useMemo(() => data?.items ?? [], [data]);
    const filters = useMemo(() => buildFilterDefs(t, items, locale), [t, items, locale]);
    // The panel is a tab of a detail page: its filters live in the panel, not the URL.
    const filterCtx = useFilterContext(filters, [...FILTER_KEYS], { syncUrl: false });
    return (
        <FilterProvider value={filterCtx}>
            <EvaluationBody
                assessmentId={assessmentId}
                path={path}
                canRun={canRun}
                readyCount={readyCount}
                data={data}
                items={items}
                filters={filters}
                refresh={async () => {
                    await mutate();
                }}
            />
        </FilterProvider>
    );
}

function EvaluationBody({
    assessmentId,
    path,
    canRun,
    readyCount,
    data,
    items,
    filters,
    refresh,
}: {
    assessmentId: string;
    path: string;
    canRun: boolean;
    readyCount: number;
    data: EvaluationView | undefined;
    items: EvaluationItem[];
    filters: ReturnType<typeof buildFilterDefs>;
    refresh: () => Promise<void>;
}) {
    const t = useTranslations('audits');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const { state, search } = useFilters();
    const [starting, setStarting] = useState(false);
    const [confirmAgain, setConfirmAgain] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);

    const run = data?.run ?? null;
    const readiness = data?.readiness ?? null;
    const live = isRunLive(run);
    const open = items.find((i) => i.questionId === openId) ?? null;
    const reviewedCount = items.filter((i) => i.review !== null).length;

    const tally = useMemo(() => {
        const counts = new Map<EvaluationVerdict, number>();
        for (const item of items) {
            const v = finalVerdictOf(item);
            counts.set(v, (counts.get(v) ?? 0) + 1);
        }
        return counts;
    }, [items]);

    const visible = useMemo(() => {
        const domains = (state.domain ?? []) as string[];
        const verdicts = (state.verdict ?? []) as string[];
        const reviews = (state.review ?? []) as string[];
        const q = search.trim().toLowerCase();
        return items.filter(
            (i) =>
                (domains.length === 0 || domains.includes(i.domainCode)) &&
                (verdicts.length === 0 || verdicts.includes(finalVerdictOf(i))) &&
                (reviews.length === 0 || reviews.includes(reviewStateOf(i))) &&
                (q === '' ||
                    i.questionId.toLowerCase().includes(q) ||
                    localized(i.question, locale).toLowerCase().includes(q)),
        );
    }, [items, state.domain, state.verdict, state.review, search, locale]);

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
            await refresh();
        } finally {
            setStarting(false);
        }
    }, [apiUrl, path, refresh, toast, t, reasonText]);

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
            cell: ({ row }) => {
                const final = finalVerdictOf(row.original);
                const state = reviewStateOf(row.original);
                return (
                    <div className="space-y-tight">
                        <StatusBadge variant={VERDICT_VARIANT[final]}>{t(`nis2Evaluation.verdict.${final}`)}</StatusBadge>
                        <p className="text-xs text-content-muted" data-testid={`nis2-evaluation-review-${row.original.questionId}`}>
                            {state === 'DRAFT' ? t('nis2Evaluation.aiDraft') : t(`nis2Evaluation.reviewState.${state}`)}
                        </p>
                    </div>
                );
            },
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
    const onStart = () => {
        // Evaluating again drafts new verdicts: the reviewed ones stay with the
        // earlier run, out of view. Say so before it happens.
        if (reviewedCount > 0) setConfirmAgain(true);
        else void start();
    };

    return (
        <div className="space-y-section" data-testid="nis2-evaluation-panel">
            <div className="flex flex-wrap items-center justify-between gap-default">
                <p className="max-w-prose text-sm text-content-muted">{t('nis2Evaluation.about')}</p>
                {canRun ? (
                    <Button
                        variant="secondary"
                        onClick={onStart}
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
                        count: items.filter((i) => i.verdict === 'NOT_ASSESSED').length,
                        reason: reasonText(run.statusReason ?? 'UNEXPECTED'),
                    })}
                </InlineNotice>
            ) : null}
            {run?.provider === 'stub' && !live ? (
                <InlineNotice variant="warning">{t('nis2Evaluation.stub')}</InlineNotice>
            ) : null}
            {items.length > 0 && data?.reviewedRunId && run && data.reviewedRunId !== run.id ? (
                <InlineNotice variant="info" data-testid="nis2-evaluation-earlier-run">
                    {t('nis2Evaluation.earlierRun')}
                </InlineNotice>
            ) : null}

            {items.length > 0 ? (
                <>
                    <MetaStrip
                        items={[
                            ...(readiness
                                ? [
                                      {
                                          kind: 'metric' as const,
                                          label: readiness.provisional
                                              ? t('nis2Evaluation.scoreProvisional')
                                              : t('nis2Evaluation.score'),
                                          value: readiness.overall,
                                      },
                                      { kind: 'metric' as const, label: t('nis2Evaluation.gaps'), value: readiness.gapCount },
                                      {
                                          kind: 'metric' as const,
                                          label: t('nis2Evaluation.confirmed'),
                                          value: `${readiness.confirmed}/${readiness.answered}`,
                                      },
                                  ]
                                : []),
                            ...VERDICT_ORDER.filter((v) => (tally.get(v) ?? 0) > 0).map((v) => ({
                                kind: 'metric' as const,
                                label: t(`nis2Evaluation.verdict.${v}`),
                                value: tally.get(v) ?? 0,
                            })),
                            { kind: 'metric' as const, label: t('nis2Evaluation.filesRead'), value: run?.filesRead ?? 0 },
                        ]}
                    />
                    {readiness?.provisional ? (
                        <InlineNotice variant="info">{t('nis2Evaluation.draftNotice')}</InlineNotice>
                    ) : null}
                    {data?.reviewedRunId ? (
                        <div className="flex flex-wrap items-center gap-default">
                            <a
                                href={apiUrl(`/audits/nis2-gap/external/${encodeURIComponent(assessmentId)}/export`)}
                                className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                                id="nis2-evaluation-download"
                                download
                            >
                                {t('nis2Evaluation.download')}
                            </a>
                            <p className="max-w-prose text-xs text-content-muted">{t('nis2Evaluation.downloadHint')}</p>
                        </div>
                    ) : null}
                    <FilterToolbar
                        filters={filters}
                        searchId="nis2-evaluation-search"
                        searchPlaceholder={t('nis2Evaluation.searchPlaceholder')}
                    />
                    <DataTable
                        data-testid="nis2-evaluation-table"
                        data={visible}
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
                                {open.review ? <ReviewSummary review={open.review} /> : null}
                                {canRun && !live && data?.reviewedRunId ? (
                                    <ReviewForm
                                        key={`${open.questionId}:${open.review?.reviewedAt ?? 'draft'}`}
                                        assessmentId={assessmentId}
                                        item={open}
                                        reasonText={reasonText}
                                        onSaved={refresh}
                                    />
                                ) : null}
                                {canRun && !live && data?.reviewedRunId && GAP_VERDICTS.has(finalVerdictOf(open)) ? (
                                    <GapTaskSection
                                        assessmentId={assessmentId}
                                        item={open}
                                        reasonText={reasonText}
                                        onSaved={refresh}
                                    />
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

            <ConfirmDialog
                showModal={confirmAgain}
                setShowModal={(v) => {
                    if (typeof v === 'function') {
                        if (!v(confirmAgain)) setConfirmAgain(false);
                    } else setConfirmAgain(v);
                }}
                title={t('nis2Evaluation.againTitle')}
                description={t('nis2Evaluation.againDesc', { count: reviewedCount })}
                confirmLabel={t('nis2Evaluation.evaluateAgain')}
                onConfirm={async () => {
                    setConfirmAgain(false);
                    await start();
                }}
            />
        </div>
    );
}

function ReviewSummary({ review }: { review: EvaluationReview }) {
    const t = useTranslations('audits');
    return (
        <section className="space-y-tight" data-testid="nis2-evaluation-review-summary">
            <Heading level={3}>{t('nis2Evaluation.reviewTitle')}</Heading>
            <div className="flex flex-wrap items-center gap-tight">
                <StatusBadge variant={VERDICT_VARIANT[review.finalVerdict]}>
                    {t(`nis2Evaluation.verdict.${review.finalVerdict}`)}
                </StatusBadge>
                <span className="text-xs text-content-muted">
                    {t(`nis2Evaluation.reviewState.${review.decision}`)}
                    {review.reviewerName ? ` · ${review.reviewerName}` : ''}
                    {` · ${formatDate(new Date(review.reviewedAt))}`}
                </span>
            </div>
            {review.note ? <p className="text-sm text-content-default">{review.note}</p> : null}
        </section>
    );
}

/** Accept the draft, or override it with another verdict and a note. */
function ReviewForm({
    assessmentId,
    item,
    reasonText,
    onSaved,
}: {
    assessmentId: string;
    item: EvaluationItem;
    reasonText: (code: string) => string;
    onSaved: () => Promise<void>;
}) {
    const t = useTranslations('audits');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const options = REVIEWABLE.filter((v) => v !== item.verdict);
    const [chosen, setVerdict] = useState<ReviewableVerdict>(
        item.review?.decision === 'OVERRIDDEN' ? item.review.finalVerdict : options[0],
    );
    // A choice equal to a newer run's draft is not an override; fall back to the first option.
    const verdict = options.includes(chosen) ? chosen : options[0];
    const [note, setNote] = useState(item.review?.note ?? '');
    const [saving, setSaving] = useState<'ACCEPT' | 'OVERRIDE' | null>(null);

    const send = async (decision: 'ACCEPT' | 'OVERRIDE') => {
        setSaving(decision);
        try {
            const body =
                decision === 'ACCEPT'
                    ? { decision, note: note.trim() || null }
                    : { decision, verdict, note: note.trim() };
            const res = await fetch(
                apiUrl(
                    `/audits/nis2-gap/external/${encodeURIComponent(assessmentId)}/evaluation/items/${encodeURIComponent(item.questionId)}/review`,
                ),
                { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
            );
            if (!res.ok) {
                const payload = await res.json().catch(() => null);
                const reason = (payload as { error?: { details?: { reason?: string } } } | null)?.error?.details?.reason;
                toast.error(reason ? reasonText(reason) : apiErrorMessage(payload, t('nis2Evaluation.reviewFailed')));
                return;
            }
            await onSaved();
        } finally {
            setSaving(null);
        }
    };

    const canAccept = item.verdict !== 'NOT_ASSESSED';
    return (
        <section className="space-y-default rounded-lg border border-border-subtle p-3" data-testid="nis2-evaluation-review-form">
            <Heading level={3}>{t('nis2Evaluation.reviewAction')}</Heading>
            <FormField label={t('nis2Evaluation.overrideVerdict')}>
                <RadioGroup
                    value={verdict}
                    onValueChange={(v) => setVerdict(v as ReviewableVerdict)}
                    aria-label={t('nis2Evaluation.overrideVerdict')}
                    className="space-y-1.5"
                >
                    {options.map((v) => (
                        <label key={v} className="flex items-center gap-compact text-sm">
                            <RadioGroupItem id={`nis2-review-verdict-${v}`} value={v} size="sm" />
                            {t(`nis2Evaluation.verdict.${v}`)}
                        </label>
                    ))}
                </RadioGroup>
            </FormField>
            <FormField label={t('nis2Evaluation.note')} hint={t('nis2Evaluation.noteHint')}>
                <Textarea
                    id="nis2-review-note"
                    rows={3}
                    maxLength={2000}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                />
            </FormField>
            <div className="flex flex-wrap gap-tight">
                {canAccept ? (
                    <Button
                        variant="secondary"
                        disabled={saving !== null}
                        onClick={() => void send('ACCEPT')}
                        data-testid="nis2-evaluation-accept"
                    >
                        {t('nis2Evaluation.accept')}
                    </Button>
                ) : null}
                <Button
                    variant="secondary"
                    disabled={saving !== null || note.trim().length === 0}
                    onClick={() => void send('OVERRIDE')}
                    data-testid="nis2-evaluation-override"
                >
                    {t('nis2Evaluation.override')}
                </Button>
            </div>
        </section>
    );
}

/** The opt-in remediation task for one confirmed gap, in this workspace (#6290). */
function GapTaskSection({
    assessmentId,
    item,
    reasonText,
    onSaved,
}: {
    assessmentId: string;
    item: EvaluationItem;
    reasonText: (code: string) => string;
    onSaved: () => Promise<void>;
}) {
    const t = useTranslations('audits');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const toast = useToast();
    const [saving, setSaving] = useState(false);
    const task = item.gapTask ?? null;

    const create = async () => {
        setSaving(true);
        try {
            const res = await fetch(
                apiUrl(
                    `/audits/nis2-gap/external/${encodeURIComponent(assessmentId)}/evaluation/items/${encodeURIComponent(item.questionId)}/task`,
                ),
                { method: 'POST' },
            );
            const payload = await res.json().catch(() => null);
            if (!res.ok) {
                const reason = (payload as { error?: { details?: { reason?: string } } } | null)?.error?.details?.reason;
                toast.error(reason ? reasonText(reason) : apiErrorMessage(payload, t('nis2Evaluation.taskFailed')));
                return;
            }
            const key = (payload as { key?: string | null } | null)?.key ?? '';
            toast.success(t('nis2Evaluation.taskCreated', { key }));
            await onSaved();
        } finally {
            setSaving(false);
        }
    };

    return (
        <section className="space-y-tight rounded-lg border border-border-subtle p-3" data-testid="nis2-evaluation-task">
            <Heading level={3}>{t('nis2Evaluation.taskTitle')}</Heading>
            {task ? (
                <div className="flex flex-wrap items-center gap-tight">
                    <p className="text-sm text-content-default" data-testid="nis2-evaluation-task-exists">
                        {t('nis2Evaluation.taskExists', { key: task.key ?? '' })}
                    </p>
                    <Link
                        href={tenantHref(`/tasks/${encodeURIComponent(task.id)}`)}
                        className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                    >
                        {t('nis2Evaluation.taskOpen')}
                    </Link>
                </div>
            ) : (
                <>
                    <p className="text-sm text-content-muted">{t('nis2Evaluation.taskAbout')}</p>
                    {item.review ? (
                        <Button
                            variant="secondary"
                            disabled={saving}
                            onClick={() => void create()}
                            data-testid="nis2-evaluation-task-create"
                        >
                            {t('nis2Evaluation.taskCreate')}
                        </Button>
                    ) : (
                        <p className="text-xs text-content-muted" data-testid="nis2-evaluation-task-needs-confirmation">
                            {t('nis2Evaluation.taskNeedsConfirmation')}
                        </p>
                    )}
                </>
            )}
        </section>
    );
}
