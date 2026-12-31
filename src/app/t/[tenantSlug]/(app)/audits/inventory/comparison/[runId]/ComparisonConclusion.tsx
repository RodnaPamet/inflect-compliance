'use client';

/**
 * What the auditor concludes from a count brought to another day, in their own words, and
 * the review by another person (Infleqt Audit 7e), as of a valuation: neither is ever
 * changed, and whatever is decided or recorded afterwards makes both "given before the last
 * change".
 */
import { useState } from 'react';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import type { ComparisonRunView } from '@/app-layer/usecases/audit-inventory-comparison';
import { COMPARISON_FOUND, type ComparisonOutcome } from '@/lib/audit-inventory/count-comparison';
import { CONCLUSION_MAX } from '@/lib/audit-inventory/results';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { useRunAct } from '../../valuation/[runId]/use-run';
import { useComparisonWords, type ComparisonWords } from '../_components/comparison-ui';
import type { ComparisonAt } from './ComparisonLine';

/** What this comparison leaves open, each with where to see it. */
function openSaid({ figures, decided, notCompared }: ComparisonRunView, { t, number }: ComparisonWords): Array<{ text: string; show: ComparisonOutcome | null }> {
    return [
        ...COMPARISON_FOUND.map((outcome) => ({ outcome, left: figures.outcomes[outcome].lines - decided[outcome].items }))
            .filter(({ left }) => left > 0)
            .map(({ outcome, left }) => ({ text: t('conclusion.open.undecided', { outcome: t(`outcome.${outcome}`), count: number(left) }), show: outcome })),
        ...(figures.outcomes.NOT_COMPARED.lines > 0 ? [{ text: t('conclusion.open.notCompared', { count: number(figures.outcomes.NOT_COMPARED.lines), drawn: number(notCompared.length) }), show: 'NOT_COMPARED' as const }] : []),
    ];
}

export function ComparisonConclusion({ at, onShow }: { at: ComparisonAt; onShow: (outcome: ComparisonOutcome) => void }) {
    const words = useComparisonWords();
    const { t, tCount, tData, moment, number } = words;
    const { run } = at;
    const { act, busy, error, clear } = useRunAct({ run, readAgain: at.readAgain, refusal: words.refusal });
    const [last, ...earlier] = run.conclusions;
    const outOfDate = run.conclusionOutOfDate;
    const [writing, setWriting] = useState(false);
    const [text, setText] = useState('');
    const [missing, setMissing] = useState(false);
    const [reviewing, setReviewing] = useState(false);
    const typed = text.trim() !== '';
    useUnsavedChangesWarning(typed && !busy);
    useUnsavedNavigationGuard(typed && !busy, tCount('enter.leaveConfirm'));
    const open = openSaid(run, words);
    const mayWrite = run.can.record;
    const shown = (mayWrite && (writing || last === undefined)) || typed;

    async function conclude() {
        setMissing(!typed);
        if (!typed) return;
        const next = await act<ComparisonRunView>('conclusion', { conclusion: text.trim(), standsOn: run.standsOn, after: run.lastSignOff });
        if (next === null) return;
        at.onRun(next);
        setText('');
        setWriting(false);
    }
    async function review() {
        const next = await act<ComparisonRunView>('review', { conclusion: last!.ordinal });
        if (next !== null) at.onRun(next);
    }
    const said = (one: ComparisonRunView['conclusions'][number]) => (
        <>
            <p className="whitespace-pre-line text-content-emphasis wrap-anywhere">{one.text}</p>
            <p className="text-xs text-content-muted">
                {tCount('conclusion.by', { name: one.by.name ?? tData('someone'), at: moment(one.at) })} {one.review && tCount('conclusion.reviewedBy', { name: one.review.by.name ?? tData('someone'), at: moment(one.review.at) })}
            </p>
            <p className="text-xs text-content-muted">
                {t('conclusion.then', {
                    shortage: number(one.figures.outcomes.SHORTAGE.lines),
                    surplus: number(one.figures.outcomes.SURPLUS.lines),
                    notCompared: number(one.figures.outcomes.NOT_COMPARED.lines),
                    decided: number(COMPARISON_FOUND.reduce((all, outcome) => all + one.figures.decided[outcome].items, 0)),
                })}
            </p>
        </>
    );
    return (
        <section className="space-y-default" aria-labelledby="comparison-conclusion-heading" id="comparison-conclusion">
            <Heading level={2} id="comparison-conclusion-heading">
                {tCount('conclusion.title')}
            </Heading>
            {last && (
                <ShadedRow id="comparison-conclusion-last" className="space-y-tight text-sm">
                    <div className="flex flex-wrap gap-tight">
                        {outOfDate && (
                            <StatusBadge size="sm" variant="warning">
                                {tCount('conclusion.outOfDate')}
                            </StatusBadge>
                        )}
                        <StatusBadge size="sm" variant={last.review === null ? 'neutral' : outOfDate ? 'warning' : 'success'}>
                            {tCount(last.review === null ? 'conclusion.notReviewed' : 'conclusion.reviewed')}
                        </StatusBadge>
                    </div>
                    {said(last)}
                    {outOfDate && <p className="text-sm text-content-default">{tCount(!mayWrite ? 'conclusion.outOfDateClosed' : last.review === null ? 'conclusion.outOfDateText' : 'conclusion.outOfDateReviewedText')}</p>}
                    {outOfDate && run.madeBeforeLastChange && <p className="text-sm text-content-default" id="comparison-conclusion-count-changed">{t('conclusion.countChanged')}</p>}
                </ShadedRow>
            )}
            {open.length > 0 && (
                <div className="text-sm text-content-default" id="comparison-conclusion-open">
                    <p>{tCount('conclusion.nowOpen')}</p>
                    <ul className="list-disc space-y-1 pl-5">
                        {open.map(({ text: one, show }) => (
                            <li key={one}>
                                {one}
                                {show && (
                                    <Button variant="ghost" size="sm" className="ml-1" onClick={() => onShow(show)}>
                                        {t('conclusion.show')}
                                    </Button>
                                )}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {!last && !mayWrite && <p className="text-sm text-content-muted">{t('conclusion.noneYet')}</p>}
            {error && error.reason !== 'CONCLUSION_NEEDED' && (
                <InlineNotice variant="error" id="comparison-conclusion-error">
                    {error.text}
                </InlineNotice>
            )}
            {!shown && (
                <div className="flex flex-wrap gap-tight">
                    {run.can.review && (
                        <Button variant="primary" onClick={() => (clear(), setReviewing(true))} id="comparison-review">
                            {tCount('conclusion.review')}
                        </Button>
                    )}
                    {mayWrite && (
                        <Button variant="secondary" onClick={() => (clear(), setWriting(true))} id="comparison-conclude-again">
                            {tCount('conclusion.again')}
                        </Button>
                    )}
                </div>
            )}
            {shown && (
                <form
                    className="space-y-default"
                    id="comparison-conclusion-form"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        void conclude();
                    }}
                >
                    <FormField label={tCount('conclusion.yours')} description={t('conclusion.yoursHint')} required error={missing || error?.reason === 'CONCLUSION_NEEDED' ? t('refused.CONCLUSION_NEEDED') : undefined}>
                        <Textarea id="comparison-conclusion-text" rows={5} maxLength={CONCLUSION_MAX} value={text} onChange={(e) => (setText(e.target.value), setMissing(false))} />
                    </FormField>
                    {!mayWrite && (
                        <InlineNotice variant="warning" id="comparison-conclusion-ended">
                            {t(run.closed ? 'refused.AUDIT_CLOSED' : run.setAside ? 'refused.RUN_SET_ASIDE' : 'refused.NOT_FIELDWORK')} {tCount('conclusion.cannotSave')}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap gap-tight">
                        <Button type="submit" variant="primary" loading={busy} disabled={busy || !mayWrite} id="comparison-conclude">
                            {tCount('conclusion.save')}
                        </Button>
                        {last && (
                            <Button variant="ghost" disabled={busy} onClick={() => (setWriting(false), setText(''), clear())}>
                                {tCount('enter.cancel')}
                            </Button>
                        )}
                    </div>
                </form>
            )}
            {earlier.length > 0 && (
                <Accordion type="single" collapsible className="rounded-lg border border-border-subtle px-4">
                    <AccordionItem value="earlier" density="compact">
                        <AccordionTrigger size="sm" className="min-h-11" id="comparison-conclusions-earlier">
                            <span className="text-left">{tCount('conclusion.earlier', { count: number(earlier.length) })}</span>
                        </AccordionTrigger>
                        <AccordionContent size="sm">
                            <ul className="space-y-tight pt-1">
                                {earlier.map((one) => (
                                    <ShadedRow as="li" key={one.ordinal} className="space-y-tight text-sm">
                                        {said(one)}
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
                    title={tCount('conclusion.reviewTitle')}
                    description={tCount('conclusion.reviewText', { name: last.by.name ?? tData('someone') })}
                    confirmLabel={tCount('conclusion.reviewConfirm')}
                    cancelLabel={tCount('enter.cancel')}
                    onConfirm={review}
                />
            )}
        </section>
    );
}
