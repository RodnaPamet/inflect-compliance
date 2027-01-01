'use client';

/**
 * What the auditor concludes from a margin, in their own words, and the review by another
 * person (Infleqt Audit 8b), as of a valuation: neither is ever changed, and whatever is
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
import type { MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import { MARGIN_FOUND, type MarginFound } from '@/lib/audit-inventory/margin';
import { CONCLUSION_MAX } from '@/lib/audit-inventory/results';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { useRunAct } from '../../inventory/valuation/[runId]/use-run';
import { useMarginWords, type MarginWords } from '../_components/margin-ui';
import type { MarginAt } from './MarginExceptions';

/** What this margin leaves open, each with where to see it. */
function openSaid({ figures, decided }: MarginRunView, { t, number, items }: MarginWords): Array<{ text: string; show: MarginFound | null }> {
    const withoutMargin = figures.all.items - figures.listed;
    return [
        ...MARGIN_FOUND.map((outcome) => ({ outcome, left: (figures.found?.[outcome]?.kept ?? 0) - decided[outcome].items }))
            .filter(({ left }) => left > 0)
            .map(({ outcome, left }) => ({ text: t('conclusion.open.undecided', { outcome: t(`outcome.${outcome}`), count: number(left) }), show: outcome })),
        ...(figures.all.costedLines < figures.all.lines ? [{ text: t('conclusion.open.withoutCost', { lines: number(figures.all.lines - figures.all.costedLines) }), show: null }] : []),
        ...(withoutMargin > 0 ? [{ text: t('conclusion.open.notListed', { items: items(withoutMargin) }), show: null }] : []),
    ];
}

export function MarginConclusion({ at, onShow }: { at: MarginAt; onShow: (outcome: MarginFound) => void }) {
    const words = useMarginWords();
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
        const next = await act<MarginRunView>('conclusion', { conclusion: text.trim(), standsOn: run.standsOn, after: run.lastSignOff });
        if (next === null) return;
        at.onRun(next);
        setText('');
        setWriting(false);
    }
    async function review() {
        const next = await act<MarginRunView>('review', { conclusion: last!.ordinal });
        if (next !== null) at.onRun(next);
    }
    const said = (one: MarginRunView['conclusions'][number]) => (
        <>
            <p className="whitespace-pre-line text-content-emphasis wrap-anywhere">{one.text}</p>
            <p className="text-xs text-content-muted">
                {tCount('conclusion.by', { name: one.by.name ?? tData('someone'), at: moment(one.at) })} {one.review && tCount('conclusion.reviewedBy', { name: one.review.by.name ?? tData('someone'), at: moment(one.review.at) })}
            </p>
            <p className="text-xs text-content-muted">
                {t('conclusion.then', {
                    negative: number(one.figures.found.NEGATIVE.items),
                    below: number(one.figures.found.BELOW_COST.items),
                    thin: number(one.figures.found.THIN.items),
                    sharp: number(one.figures.found.SHARP_MOVE.items),
                    decided: number(MARGIN_FOUND.reduce((all, outcome) => all + one.figures.found[outcome].decided.items, 0)),
                })}
            </p>
        </>
    );
    return (
        <section className="space-y-default" aria-labelledby="margin-conclusion-heading" id="margin-conclusion">
            <Heading level={2} id="margin-conclusion-heading">
                {tCount('conclusion.title')}
            </Heading>
            {last && (
                <ShadedRow id="margin-conclusion-last" className="space-y-tight text-sm">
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
                        <ul className="list-disc space-y-1 pl-5 text-sm text-content-default" id="margin-conclusion-since">
                            {run.changedSince.decisions.map(({ outcome, rank, code, name, decision, by, at: when }) => (
                                <li key={`${outcome} ${rank} ${when}`}>{t('conclusion.changed', { item: name === null ? code : `${name}, ${code}`, decision: t(`decision.${decision}`), name: by.name ?? tData('someone'), at: moment(when) })}</li>
                            ))}
                        </ul>
                    )}
                </ShadedRow>
            )}
            {open.length > 0 && (
                <div className="text-sm text-content-default" id="margin-conclusion-open">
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
                <InlineNotice variant="error" id="margin-conclusion-error">
                    {error.text}
                </InlineNotice>
            )}
            {!shown && (
                <div className="flex flex-wrap gap-tight">
                    {run.can.review && (
                        <Button variant="primary" onClick={() => (clear(), setReviewing(true))} id="margin-review">
                            {tCount('conclusion.review')}
                        </Button>
                    )}
                    {mayWrite && (
                        <Button variant="secondary" onClick={() => (clear(), setWriting(true))} id="margin-conclude-again">
                            {tCount('conclusion.again')}
                        </Button>
                    )}
                </div>
            )}
            {shown && (
                <form
                    className="space-y-default"
                    id="margin-conclusion-form"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        void conclude();
                    }}
                >
                    <FormField label={tCount('conclusion.yours')} description={t('conclusion.yoursHint')} required error={missing || error?.reason === 'CONCLUSION_NEEDED' ? t('refused.CONCLUSION_NEEDED') : undefined}>
                        <Textarea id="margin-conclusion-text" rows={5} maxLength={CONCLUSION_MAX} value={text} onChange={(e) => (setText(e.target.value), setMissing(false))} />
                    </FormField>
                    {!mayWrite && (
                        <InlineNotice variant="warning" id="margin-conclusion-ended">
                            {t(run.closed ? 'refused.AUDIT_CLOSED' : run.setAside ? 'refused.RUN_SET_ASIDE' : 'refused.NOT_FIELDWORK')} {tCount('conclusion.cannotSave')}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap gap-tight">
                        <Button type="submit" variant="primary" loading={busy} disabled={busy || !mayWrite} id="margin-conclude">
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
                        <AccordionTrigger size="sm" className="min-h-11" id="margin-conclusions-earlier">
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
