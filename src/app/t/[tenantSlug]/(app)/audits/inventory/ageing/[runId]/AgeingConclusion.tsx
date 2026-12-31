'use client';

/**
 * What the auditor concludes from an ageing, in their own words, and the review by another
 * person (Infleqt Audit 7d), as of a valuation: neither is ever changed, and whatever is
 * decided afterwards makes both "given before the last change".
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
import type { AgeingRunView } from '@/app-layer/usecases/audit-inventory-ageing';
import { AGEING_FOUND, type AgeingFound } from '@/lib/audit-inventory/ageing';
import { CONCLUSION_MAX } from '@/lib/audit-inventory/results';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { useRunAct } from '../../valuation/[runId]/use-run';
import { useAgeingWords, type AgeingWords } from '../_components/ageing-ui';
import type { AgeingAt } from './AgeingItem';

/** What this ageing leaves open, each with where to see it. */
function openSaid({ figures, decided }: AgeingRunView, { t, number, items }: AgeingWords): Array<{ text: string; show: AgeingFound | null }> {
    const notTested = figures.notTested.reduce((all, { items: its }) => all + its, 0);
    return [
        ...AGEING_FOUND.map((outcome) => ({ outcome, left: figures.found[outcome].items - decided[outcome].items }))
            .filter(({ left }) => left > 0)
            .map(({ outcome, left }) => ({ text: t('conclusion.open.undecided', { outcome: t(`outcome.${outcome}`), count: number(left) }), show: outcome })),
        ...(figures.obsoleteUnknown.items > 0 ? [{ text: t('conclusion.open.obsoleteUnknown', { items: items(figures.obsoleteUnknown.items) }), show: 'SLOW' as const }] : []),
        ...(notTested > 0 ? [{ text: t('conclusion.open.notTested', { items: items(notTested) }), show: null }] : []),
    ];
}

export function AgeingConclusion({ at, onShow }: { at: AgeingAt; onShow: (outcome: AgeingFound) => void }) {
    const words = useAgeingWords();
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
        const next = await act<AgeingRunView>('conclusion', { conclusion: text.trim(), standsOn: run.standsOn, after: run.lastSignOff });
        if (next === null) return;
        at.onRun(next);
        setText('');
        setWriting(false);
    }
    async function review() {
        const next = await act<AgeingRunView>('review', { conclusion: last!.ordinal });
        if (next !== null) at.onRun(next);
    }
    const said = (one: AgeingRunView['conclusions'][number]) => (
        <>
            <p className="whitespace-pre-line text-content-emphasis wrap-anywhere">{one.text}</p>
            <p className="text-xs text-content-muted">
                {tCount('conclusion.by', { name: one.by.name ?? tData('someone'), at: moment(one.at) })} {one.review && tCount('conclusion.reviewedBy', { name: one.review.by.name ?? tData('someone'), at: moment(one.review.at) })}
            </p>
            <p className="text-xs text-content-muted">
                {t('conclusion.then', {
                    obsolete: number(one.figures.found.OBSOLETE.items),
                    slow: number(one.figures.found.SLOW.items),
                    years: number(one.figures.found.MANY_YEARS_OF_STOCK.items),
                    decided: number(AGEING_FOUND.reduce((all, outcome) => all + one.figures.found[outcome].decided.items, 0)),
                })}
            </p>
        </>
    );
    return (
        <section className="space-y-default" aria-labelledby="ageing-conclusion-heading" id="ageing-conclusion">
            <Heading level={2} id="ageing-conclusion-heading">
                {tCount('conclusion.title')}
            </Heading>
            {last && (
                <ShadedRow id="ageing-conclusion-last" className="space-y-tight text-sm">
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
                    {outOfDate && run.changedSince && (
                        <ul className="list-disc space-y-1 pl-5 text-sm text-content-default" id="ageing-conclusion-since">
                            {run.changedSince.decisions.map(({ outcome, rank, code, name, decision, by, at: when }) => (
                                <li key={`${outcome} ${rank} ${when}`}>{t('conclusion.changed', { item: name === null ? code : `${name}, ${code}`, decision: t(`decision.${decision}`), name: by.name ?? tData('someone'), at: moment(when) })}</li>
                            ))}
                        </ul>
                    )}
                </ShadedRow>
            )}
            {open.length > 0 && (
                <div className="text-sm text-content-default" id="ageing-conclusion-open">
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
                <InlineNotice variant="error" id="ageing-conclusion-error">
                    {error.text}
                </InlineNotice>
            )}
            {!shown && (
                <div className="flex flex-wrap gap-tight">
                    {run.can.review && (
                        <Button variant="primary" onClick={() => (clear(), setReviewing(true))} id="ageing-review">
                            {tCount('conclusion.review')}
                        </Button>
                    )}
                    {mayWrite && (
                        <Button variant="secondary" onClick={() => (clear(), setWriting(true))} id="ageing-conclude-again">
                            {tCount('conclusion.again')}
                        </Button>
                    )}
                </div>
            )}
            {shown && (
                <form
                    className="space-y-default"
                    id="ageing-conclusion-form"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        void conclude();
                    }}
                >
                    <FormField label={tCount('conclusion.yours')} description={t('conclusion.yoursHint')} required error={missing || error?.reason === 'CONCLUSION_NEEDED' ? t('refused.CONCLUSION_NEEDED') : undefined}>
                        <Textarea id="ageing-conclusion-text" rows={5} maxLength={CONCLUSION_MAX} value={text} onChange={(e) => (setText(e.target.value), setMissing(false))} />
                    </FormField>
                    {!mayWrite && (
                        <InlineNotice variant="warning" id="ageing-conclusion-ended">
                            {t(run.closed ? 'refused.AUDIT_CLOSED' : run.setAside ? 'refused.RUN_SET_ASIDE' : 'refused.NOT_FIELDWORK')} {tCount('conclusion.cannotSave')}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap gap-tight">
                        <Button type="submit" variant="primary" loading={busy} disabled={busy || !mayWrite} id="ageing-conclude">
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
                        <AccordionTrigger size="sm" className="min-h-11" id="ageing-conclusions-earlier">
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
