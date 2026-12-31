'use client';

/**
 * What the auditor concludes from a cut-off test, in their own words, and the review by
 * another person (Infleqt Audit 7e), as of a calculation: neither is ever changed, and
 * whatever is checked afterwards makes both "given before the last change".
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
import type { CutoffTestView } from '@/app-layer/usecases/audit-inventory-cutoff';
import { CONCLUSION_MAX } from '@/lib/audit-inventory/results';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { useRunAct } from '../../valuation/[runId]/use-run';
import { cutoffTestPath, useCutoffWords, type CutoffWords } from '../_components/cutoff-ui';

export interface CutoffAt {
    test: CutoffTestView;
    onTest: (next: CutoffTestView) => void;
    readAgain: () => void;
}

/** What this test leaves open. */
function openSaid({ figures }: CutoffTestView, { t, number }: CutoffWords): string[] {
    const left = figures.inScope.documents - figures.checked.documents;
    return [...(left > 0 ? [t('conclusion.open.unchecked', { count: number(left) })] : []), ...(figures.errorsWithoutValue > 0 ? [t('conclusion.open.withoutValue', { count: number(figures.errorsWithoutValue) })] : [])];
}

export function CutoffConclusion({ at }: { at: CutoffAt }) {
    const words = useCutoffWords();
    const { t, tCount, tData, moment, number } = words;
    const { test } = at;
    const { act, busy, error, clear } = useRunAct({ run: test, readAgain: at.readAgain, refusal: words.refusal, path: cutoffTestPath(test.id) });
    const [last, ...earlier] = test.conclusions;
    const outOfDate = test.conclusionOutOfDate;
    const [writing, setWriting] = useState(false);
    const [text, setText] = useState('');
    const [missing, setMissing] = useState(false);
    const [reviewing, setReviewing] = useState(false);
    const typed = text.trim() !== '';
    useUnsavedChangesWarning(typed && !busy);
    useUnsavedNavigationGuard(typed && !busy, tCount('enter.leaveConfirm'));
    const open = openSaid(test, words);
    const mayWrite = test.can.record;
    const shown = (mayWrite && (writing || last === undefined)) || typed;

    async function conclude() {
        setMissing(!typed);
        if (!typed) return;
        const next = await act<CutoffTestView>('conclusion', { conclusion: text.trim(), standsOn: test.standsOn, after: test.lastSignOff });
        if (next === null) return;
        at.onTest(next);
        setText('');
        setWriting(false);
    }
    async function review() {
        const next = await act<CutoffTestView>('review', { conclusion: last!.ordinal });
        if (next !== null) at.onTest(next);
    }
    const said = (one: CutoffTestView['conclusions'][number]) => (
        <>
            <p className="whitespace-pre-line text-content-emphasis wrap-anywhere">{one.text}</p>
            <p className="text-xs text-content-muted">
                {tCount('conclusion.by', { name: one.by.name ?? tData('someone'), at: moment(one.at) })} {one.review && tCount('conclusion.reviewedBy', { name: one.review.by.name ?? tData('someone'), at: moment(one.review.at) })}
            </p>
            <p className="text-xs text-content-muted">
                {t('conclusion.then', {
                    checked: number(one.figures.checked.documents),
                    documents: number(one.figures.inScope.documents),
                    errors: number(one.figures.errors),
                    net: words.correction(one.figures.net, one.figures.currency),
                    gross: words.cents(one.figures.gross, one.figures.currency),
                })}
            </p>
        </>
    );
    return (
        <section className="space-y-default" aria-labelledby="cutoff-conclusion-heading" id="cutoff-conclusion">
            <Heading level={2} id="cutoff-conclusion-heading">
                {tCount('conclusion.title')}
            </Heading>
            {last && (
                <ShadedRow id="cutoff-conclusion-last" className="space-y-tight text-sm">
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
                </ShadedRow>
            )}
            {open.length > 0 && (
                <div className="text-sm text-content-default" id="cutoff-conclusion-open">
                    <p>{tCount('conclusion.nowOpen')}</p>
                    <ul className="list-disc space-y-1 pl-5">
                        {open.map((one) => (
                            <li key={one}>{one}</li>
                        ))}
                    </ul>
                </div>
            )}
            {!last && !mayWrite && <p className="text-sm text-content-muted">{t('conclusion.noneYet')}</p>}
            {error && error.reason !== 'CONCLUSION_NEEDED' && (
                <InlineNotice variant="error" id="cutoff-conclusion-error">
                    {error.text}
                </InlineNotice>
            )}
            {!shown && (
                <div className="flex flex-wrap gap-tight">
                    {test.can.review && (
                        <Button variant="primary" onClick={() => (clear(), setReviewing(true))} id="cutoff-review">
                            {tCount('conclusion.review')}
                        </Button>
                    )}
                    {mayWrite && (
                        <Button variant="secondary" onClick={() => (clear(), setWriting(true))} id="cutoff-conclude-again">
                            {tCount('conclusion.again')}
                        </Button>
                    )}
                </div>
            )}
            {shown && (
                <form
                    className="space-y-default"
                    id="cutoff-conclusion-form"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        void conclude();
                    }}
                >
                    <FormField label={tCount('conclusion.yours')} description={t('conclusion.yoursHint')} required error={missing || error?.reason === 'CONCLUSION_NEEDED' ? t('refused.CONCLUSION_NEEDED') : undefined}>
                        <Textarea id="cutoff-conclusion-text" rows={5} maxLength={CONCLUSION_MAX} value={text} onChange={(e) => (setText(e.target.value), setMissing(false))} />
                    </FormField>
                    {!mayWrite && (
                        <InlineNotice variant="warning" id="cutoff-conclusion-ended">
                            {t(test.closed ? 'refused.AUDIT_CLOSED' : test.setAside ? 'refused.CUTOFF_SET_ASIDE' : test.documentsReadable ? 'refused.NOT_FIELDWORK' : 'refused.DATASET_LINES_REMOVED')} {tCount('conclusion.cannotSave')}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap gap-tight">
                        <Button type="submit" variant="primary" loading={busy} disabled={busy || !mayWrite} id="cutoff-conclude">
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
                        <AccordionTrigger size="sm" className="min-h-11" id="cutoff-conclusions-earlier">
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
