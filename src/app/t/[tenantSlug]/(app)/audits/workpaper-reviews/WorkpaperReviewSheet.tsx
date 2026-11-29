'use client';

/**
 * One sampled workpaper, re-performed and answered (#3677, step 3d).
 *
 * The sheet shows what the auditor agent recorded — the population, the
 * sample, each sampled unit's outcome, the exceptions and the conclusion — so
 * the reviewer can re-perform it, and then takes their answer inline: a radio
 * group (CONCURRED / DISSENTED / INDETERMINATE) and, for a dissent, the stable
 * dissent codes. A Sheet with an inline form rather than a Modal: the reviewer
 * reads the workpaper and answers in the same place, and the form's one action
 * is a SECONDARY button — the product's primary-button budget is spent, and a
 * dialog's last button would have to be primary.
 *
 * The answer is set once. The server refuses a second one, refuses anybody but
 * the assigned reviewer, and refuses the auditor agent's owner; each refusal
 * arrives as the server's sentence, shown inline. Nothing here decides.
 *
 * Internal audit opens anybody's row from its overview, READ-ONLY: the form
 * renders only when the server says this viewer may answer (`viewer`), which
 * is only ever on the viewer's own row.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { ErrorState } from '@/components/ui/error-state';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Sheet } from '@/components/ui/sheet';
import { SkeletonCard } from '@/components/ui/skeleton';
import { Heading } from '@/components/ui/typography';
import { apiErrorMessage } from '@/lib/api-error';
import {
    WORKPAPER_REVIEW_ANSWERS,
    WORKPAPER_REVIEW_DISSENT_CODES,
    type WorkpaperReviewAnswer,
    type WorkpaperReviewDissentCode,
} from '@/lib/agentic/workpaper-review-codes';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import Link from 'next/link';
import {
    WorkpaperField,
    WorkpaperRecord,
    type WorkpaperNarrative,
    type WorkpaperRecordData,
} from '@/components/audits/WorkpaperRecord';

import { WORKPAPER_REVIEWS_ENDPOINT, type ReviewOutcome } from './WorkpaperReviewsClient';

/** `GET /api/t/:slug/audits/workpaper-reviews/:reviewId`. */
export interface WorkpaperReviewDetailPayload {
    review: {
        id: string;
        workpaperId: string;
        samplingEpoch: string;
        samplePercent: number;
        sampledAt: string;
        assignedToUserId: string | null;
        unassignedReason: string | null;
        outcome: ReviewOutcome;
        dissentCodes: string[];
        reviewedAt: string | null;
        findingProposalId: string | null;
    };
    /** Whether THIS viewer may answer — only ever on their own row. */
    viewer: { mine: boolean; answerable: boolean; refusal: string | null };
    workpaper: WorkpaperRecordData;
    /**
     * The auditor agent's narrative of the workpaper (#3749), held to its
     * record before it was stored; `null` when none has been drafted.
     */
    narrative: WorkpaperNarrative | null;
    /** The auditor agent that wrote the workpaper, or null when the register no longer holds it. */
    auditorAgent?: { id: string; name: string } | null;
}

/** Narrows a Combobox value back to the vocabulary it was built from. */
function isDissentCode(value: string): value is WorkpaperReviewDissentCode {
    return (WORKPAPER_REVIEW_DISSENT_CODES as readonly string[]).includes(value);
}

export function WorkpaperReviewSheet({
    reviewId,
    onClose,
    onAnswered,
}: {
    reviewId: string;
    onClose: () => void;
    onAnswered: () => void;
}) {
    const t = useTranslations('audits');
    const tenantHref = useTenantHref();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const { data, error, isLoading, mutate } = useTenantSWR<WorkpaperReviewDetailPayload>(
        `${WORKPAPER_REVIEWS_ENDPOINT}/${reviewId}`,
    );

    const [outcome, setOutcome] = useState<WorkpaperReviewAnswer | null>(null);
    const [codes, setCodes] = useState<WorkpaperReviewDissentCode[]>([]);
    const [busy, setBusy] = useState(false);
    const [answerError, setAnswerError] = useState<string | null>(null);

    const codeOptions = useMemo(
        () =>
            WORKPAPER_REVIEW_DISSENT_CODES.map((code) => ({
                value: code,
                label: t(`workpaperReviews.codes.${code}`),
            })),
        [t],
    );

    // DISSENTED needs at least one code; every other answer carries none.
    const ready = outcome !== null && (outcome !== 'DISSENTED' || codes.length > 0) && !busy;

    const submit = async () => {
        if (!outcome) return;
        setBusy(true);
        setAnswerError(null);
        try {
            const res = await fetch(apiUrl(`${WORKPAPER_REVIEWS_ENDPOINT}/${reviewId}`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(
                    outcome === 'DISSENTED' ? { outcome, dissentCodes: codes } : { outcome },
                ),
            });
            if (!res.ok) {
                const payload = await res.json().catch(() => null);
                const message = apiErrorMessage(payload, t('workpaperReviews.answerFailed'));
                setAnswerError(message);
                toast.error(message);
                return;
            }
            toast.success(
                outcome === 'DISSENTED' ? t('workpaperReviews.answeredDissent') : t('workpaperReviews.answered'),
            );
            await mutate();
            onAnswered();
        } catch {
            setAnswerError(t('workpaperReviews.answerFailed'));
            toast.error(t('workpaperReviews.answerFailed'));
        } finally {
            setBusy(false);
        }
    };

    const wp = data?.workpaper;
    const review = data?.review;
    const viewer = data?.viewer;

    return (
        <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(); }} size="lg" title={t('workpaperReviews.sheetTitle')}>
            <Sheet.Header>
                <Sheet.Title>{t('workpaperReviews.sheetTitle')}</Sheet.Title>
                <Sheet.Description>{t('workpaperReviews.sheetDescription')}</Sheet.Description>
            </Sheet.Header>
            <Sheet.Body>
                <div className="space-y-section" data-testid="workpaper-review-sheet">
                    {isLoading || (!data && !error) ? <SkeletonCard /> : null}
                    {error ? (
                        <ErrorState
                            title={error instanceof Error ? error.message : t('workpaperReviews.loadFailed')}
                            onRetry={() => { void mutate(); }}
                        />
                    ) : null}
                    {wp && review ? (
                        <>
                            <WorkpaperRecord
                                workpaper={wp}
                                narrative={data?.narrative ?? null}
                                auditorAgent={data?.auditorAgent}
                                testIdPrefix="workpaper-review"
                                extraFacts={
                                    <WorkpaperField label={t('workpaperReviews.fieldDrawn')}>
                                        {t('workpaperReviews.drawnValue', {
                                            at: formatDateTime(review.sampledAt),
                                            epoch: review.samplingEpoch,
                                            percent: review.samplePercent,
                                        })}
                                    </WorkpaperField>
                                }
                            />

                            {review.outcome === 'PENDING' && !viewer?.answerable ? (
                                <section className="space-y-tight" data-testid="workpaper-review-read-only">
                                    <Heading level={3} as="h3">{t('workpaperReviews.sectionAnswer')}</Heading>
                                    <InlineNotice variant="info" icon={null}>
                                        {review.assignedToUserId === null
                                            ? t('workpaperReviews.readOnlyUnassigned', {
                                                  reason: review.unassignedReason ?? '—',
                                              })
                                            : t('workpaperReviews.readOnlyOther')}
                                    </InlineNotice>
                                </section>
                            ) : review.outcome === 'PENDING' ? (
                                <section className="space-y-default" data-testid="workpaper-review-answer-form">
                                    <Heading level={3} as="h3">{t('workpaperReviews.sectionAnswer')}</Heading>
                                    <InlineNotice variant="info" icon={null}>
                                        {t('workpaperReviews.answerOnce')}
                                    </InlineNotice>
                                    {answerError ? (
                                        <InlineNotice variant="error" data-testid="workpaper-review-answer-error">
                                            {answerError}
                                        </InlineNotice>
                                    ) : null}
                                    <FormField label={t('workpaperReviews.fieldYourAnswer')}>
                                        <RadioGroup
                                            value={outcome ?? ''}
                                            onValueChange={(v) => {
                                                setOutcome(v as WorkpaperReviewAnswer);
                                                if (v !== 'DISSENTED') setCodes([]);
                                            }}
                                            aria-label={t('workpaperReviews.fieldYourAnswer')}
                                        >
                                            {WORKPAPER_REVIEW_ANSWERS.map((a) => {
                                                const id = `workpaper-review-outcome-${a}`;
                                                return (
                                                    <label key={a} htmlFor={id} className="flex items-start gap-compact text-sm">
                                                        <RadioGroupItem id={id} value={a} size="sm" className="mt-0.5" data-testid={id} />
                                                        <span>
                                                            <span className="text-content-emphasis">{t(`workpaperReviews.outcome.${a}`)}</span>
                                                            <span className="block text-xs text-content-muted">
                                                                {t(`workpaperReviews.outcomeHint.${a}`)}
                                                            </span>
                                                        </span>
                                                    </label>
                                                );
                                            })}
                                        </RadioGroup>
                                    </FormField>
                                    {outcome === 'DISSENTED' && (
                                        <FormField
                                            label={t('workpaperReviews.fieldDissentCodes')}
                                            description={t('workpaperReviews.dissentCodesHint')}
                                        >
                                            <Combobox<true, (typeof codeOptions)[number]>
                                                multiple
                                                id="workpaper-review-dissent-codes"
                                                options={codeOptions}
                                                selected={codeOptions.filter((o) => codes.includes(o.value))}
                                                setSelected={(opts) => setCodes(opts.map((o) => o.value).filter(isDissentCode))}
                                                placeholder={t('workpaperReviews.dissentCodesPlaceholder')}
                                                matchTriggerWidth
                                            />
                                        </FormField>
                                    )}
                                    <div className="flex justify-end">
                                        <Button
                                            variant="secondary"
                                            onClick={() => { void submit(); }}
                                            disabled={!ready}
                                            loading={busy}
                                            id="workpaper-review-submit"
                                        >
                                            {t('workpaperReviews.recordAnswer')}
                                        </Button>
                                    </div>
                                </section>
                            ) : (
                                <section className="space-y-tight" data-testid="workpaper-review-recorded">
                                    <Heading level={3} as="h3">
                                        {viewer?.mine === false
                                            ? t('workpaperReviews.sectionRecordedOther')
                                            : t('workpaperReviews.sectionRecorded')}
                                    </Heading>
                                    <dl className="space-y-tight">
                                        <Field label={t('workpaperReviews.fieldYourAnswer')}>
                                            {t(`workpaperReviews.outcome.${review.outcome}`)}
                                        </Field>
                                        {review.dissentCodes.length > 0 && (
                                            <Field label={t('workpaperReviews.fieldDissentCodes')}>
                                                {review.dissentCodes.map((c) => t(`workpaperReviews.codes.${c}`)).join('; ')}
                                            </Field>
                                        )}
                                        {review.reviewedAt && (
                                            <Field label={t('workpaperReviews.fieldAnsweredAt')}>
                                                {formatDateTime(review.reviewedAt)}
                                            </Field>
                                        )}
                                        {review.outcome === 'DISSENTED' && (
                                            <Field label={t('workpaperReviews.fieldFindingProposal')}>
                                                {review.findingProposalId ? (
                                                    <Link
                                                        href={tenantHref('/agents/proposals')}
                                                        className="text-content-info hover:underline"
                                                        data-testid="workpaper-review-proposal-link"
                                                    >
                                                        {t('workpaperReviews.proposalQueueLink')}
                                                    </Link>
                                                ) : (
                                                    t('workpaperReviews.proposalPending')
                                                )}
                                            </Field>
                                        )}
                                    </dl>
                                </section>
                            )}
                        </>
                    ) : null}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="flex flex-col gap-tight sm:flex-row sm:items-baseline sm:gap-compact">
            <dt className="min-w-[10rem] text-xs uppercase tracking-wide text-content-subtle">{label}</dt>
            <dd className="min-w-0 break-words text-sm text-content-default">{children}</dd>
        </div>
    );
}
