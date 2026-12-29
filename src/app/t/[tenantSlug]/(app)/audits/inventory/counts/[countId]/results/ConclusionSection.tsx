'use client';

/**
 * What the auditor concludes from the count, in their own words, and the review by
 * another person (Infleqt Audit 7b-2). Neither is ever changed: whatever is recorded
 * afterwards makes both "given before the last change". Nothing here is required.
 */
import { useEffect, useRef, useState } from 'react';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import type { ConclusionView } from '@/app-layer/usecases/audit-inventory-count-results';
import { CONCLUSION_MAX } from '@/lib/audit-inventory/results';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { useCountWords } from '../../_components/count-ui';
import { useAct, type ResultsAt } from './use-act';

function Said({ conclusion, badge }: { conclusion: ConclusionView; badge?: React.ReactNode }) {
    const { t, tData, moment } = useCountWords();
    const { text, by, at, review } = conclusion;
    return (
        <div className="space-y-tight text-sm">
            {badge}
            <p className="whitespace-pre-line text-content-emphasis wrap-anywhere">{text}</p>
            <p className="text-xs text-content-muted">
                {t('conclusion.by', { name: by.name ?? tData('someone'), at: moment(at) })} {review && t('conclusion.reviewedBy', { name: review.by.name ?? tData('someone'), at: moment(review.at) })}
            </p>
        </div>
    );
}

/** `counted`: nothing is left to count, so what is done here comes next. */
export function ConclusionSection({ at, counted }: { at: ResultsAt; counted: boolean }) {
    const words = useCountWords();
    const { t, tData, number } = words;
    const { results } = at;
    const { act, busy, error, clear } = useAct(at);
    const [last, ...earlier] = results.conclusions;
    const outOfDate = results.conclusionOutOfDate;
    const next = counted && (last === undefined || outOfDate) ? 'primary' : 'secondary';
    const [writing, setWriting] = useState(false);
    const [text, setText] = useState('');
    const [missing, setMissing] = useState(false);
    const [reviewing, setReviewing] = useState(false);
    /** The results as they were when this person began to write. */
    const [began, setBegan] = useState<string | null>(null);
    const field = useRef<HTMLTextAreaElement>(null);
    const typed = text.trim() !== '';
    useUnsavedChangesWarning(typed && !busy);
    useUnsavedNavigationGuard(typed && !busy, t('enter.leaveConfirm'));
    useEffect(() => {
        if (writing) field.current?.focus();
    }, [writing]);

    const open = (['toCount', 'undecided', 'needsComparison'] as const).filter((what) => results.open[what] > 0).map((what) => t(`conclusion.open.${what}`, { count: number(results.open[what]) }));
    const mayWrite = results.can.record;
    const shown = mayWrite && (writing || last === undefined);

    async function conclude() {
        setMissing(!typed);
        if (!typed) return;
        if (!(await act('conclusion', { conclusion: text.trim(), standsOn: results.standsOn }))) return;
        setText('');
        setWriting(false);
        setBegan(null);
    }
    return (
        <section className="space-y-default" aria-labelledby="count-conclusion-heading" id="count-conclusion">
            <Heading level={2} id="count-conclusion-heading">
                {t('conclusion.title')}
            </Heading>
            {last && (
                <ShadedRow id="count-conclusion-last" className="space-y-tight">
                    <Said
                        conclusion={last}
                        badge={
                            <div className="flex flex-wrap gap-tight">
                                {outOfDate && (
                                    <StatusBadge size="sm" variant="warning">
                                        {t('conclusion.outOfDate')}
                                    </StatusBadge>
                                )}
                                <StatusBadge size="sm" variant={last.review === null ? 'neutral' : outOfDate ? 'warning' : 'success'}>
                                    {t(last.review === null ? 'conclusion.notReviewed' : 'conclusion.reviewed')}
                                </StatusBadge>
                            </div>
                        }
                    />
                    {outOfDate && <p className="text-sm text-content-default">{t(last.review === null ? 'conclusion.outOfDateText' : 'conclusion.outOfDateReviewedText')}</p>}
                    {last.review === null && !outOfDate && !results.can.review && !results.closed && <p className="text-xs text-content-muted">{t('conclusion.whoReviews')}</p>}
                </ShadedRow>
            )}
            {!last && !mayWrite && <p className="text-sm text-content-muted">{t('conclusion.noneYet')}</p>}
            {error && (
                <InlineNotice variant="error" id="count-conclusion-error">
                    {error}
                </InlineNotice>
            )}
            {!shown && (
                <div className="flex flex-wrap gap-tight">
                    {results.can.review && (
                        <Button variant={counted ? 'primary' : 'secondary'} onClick={() => (clear(), setReviewing(true))} id="count-review">
                            {t('conclusion.review')}
                        </Button>
                    )}
                    {mayWrite && (
                        <Button variant={next} onClick={() => (clear(), setWriting(true))} id="count-conclude-again">
                            {t('conclusion.again')}
                        </Button>
                    )}
                </div>
            )}
            {shown && (
                <form
                    className="space-y-default"
                    id="count-conclusion-form"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        void conclude();
                    }}
                >
                    {open.length > 0 && (
                        <p className="text-sm text-content-default" id="count-conclusion-open">
                            {open.join(' ')} {t('conclusion.allTheSame')}
                        </p>
                    )}
                    <FormField label={t('conclusion.yours')} description={t('conclusion.yoursHint')} required error={missing ? t('refused.CONCLUSION_NEEDED') : undefined}>
                        <Textarea
                            id="count-conclusion-text"
                            ref={field}
                            rows={5}
                            maxLength={CONCLUSION_MAX}
                            value={text}
                            onChange={(e) => {
                                setText(e.target.value);
                                setMissing(false);
                                if (began === null) setBegan(results.standsOn);
                            }}
                        />
                    </FormField>
                    {began !== null && began !== results.standsOn && (
                        <InlineNotice variant="warning" id="count-conclusion-changed">
                            {t('conclusion.changedWhile')}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap gap-tight">
                        <Button type="submit" variant={next} loading={busy} disabled={busy} id="count-conclude">
                            {t('conclusion.save')}
                        </Button>
                        {last && (
                            <Button
                                variant="ghost"
                                disabled={busy}
                                onClick={() => {
                                    setWriting(false);
                                    setText('');
                                    setBegan(null);
                                    clear();
                                }}
                            >
                                {t('enter.cancel')}
                            </Button>
                        )}
                    </div>
                </form>
            )}
            {earlier.length > 0 && (
                <Accordion type="single" collapsible className="rounded-lg border border-border-subtle px-4">
                    <AccordionItem value="earlier" density="compact">
                        <AccordionTrigger size="sm" className="min-h-11" id="count-conclusions-earlier">
                            <span className="text-left">{t('conclusion.earlier', { count: number(earlier.length) })}</span>
                        </AccordionTrigger>
                        <AccordionContent size="sm">
                            <ul className="space-y-tight pt-1">
                                {earlier.map((conclusion) => (
                                    <ShadedRow as="li" key={conclusion.ordinal}>
                                        <Said conclusion={conclusion} />
                                    </ShadedRow>
                                ))}
                            </ul>
                        </AccordionContent>
                    </AccordionItem>
                </Accordion>
            )}
            {last && (
                <ConfirmDialog
                    showModal={reviewing}
                    setShowModal={setReviewing}
                    tone="info"
                    title={t('conclusion.reviewTitle')}
                    description={t('conclusion.reviewText', { name: last.by.name ?? tData('someone') })}
                    confirmLabel={t('conclusion.reviewConfirm')}
                    cancelLabel={t('enter.cancel')}
                    onConfirm={async () => void (await act('review', { conclusion: last.ordinal }))}
                />
            )}
        </section>
    );
}
