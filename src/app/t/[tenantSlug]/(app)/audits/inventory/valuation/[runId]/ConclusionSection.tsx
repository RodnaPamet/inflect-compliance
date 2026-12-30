'use client';

/**
 * What the auditor concludes from a valuation, in their own words, and the review by
 * another person (Infleqt Audit 7c). Neither is ever changed: whatever is recorded
 * afterwards makes both "given before the last change", with what it was. What is open is
 * said to whoever reads and reviews too. Nothing here is required.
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
import type { ChangedSince, RunConclusionView, RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { CONCLUSION_MAX } from '@/lib/audit-inventory/results';
import { VALUATION_FOUND, nothingFound, notComparedOf, notTestedOf, testedOf, type ValuationOutcome } from '@/lib/audit-inventory/valuation';
import { carriedSaid, foundSaid, valuationSaid } from '@/lib/audit-inventory/valuation-words';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { foundByOutcome, useValuationWords, type ValuationWords, type Which } from '../_components/valuation-ui';
import { useRunAct, type RunAt } from './use-run';

/** One thing this valuation leaves open, and where to see it. */
interface Open {
    text: string;
    show: null | { outcome: ValuationOutcome; which: Which };
}

function openSaid({ figures, decided, damaged, list }: RunView, words: ValuationWords): Open[] {
    const { t, number, items } = words;
    const [tested, notTested, notCompared] = [testedOf(figures), notTestedOf(figures), notComparedOf(figures)];
    const its = new Set(damaged.map(({ code }) => code)).size;
    const found = foundByOutcome(figures);
    return [
        ...VALUATION_FOUND.map((outcome) => ({ outcome, left: found[outcome].items - decided[outcome].items }))
            .filter(({ left }) => left > 0)
            .map(({ outcome, left }): Open => ({ text: t('conclusion.open.undecided', { outcome: t(`outcome.${outcome}`), count: number(left) }), show: { outcome, which: 'no' } })),
        ...(notTested.items > 0 ? [{ text: t('said.notTested', { items: items(notTested.items), value: carriedSaid(notTested, words.said(list.currency)) }), show: { outcome: 'NOT_TESTED' as const, which: 'ALL' as const } }] : []),
        ...(notCompared.items > 0 ? [{ text: `${t('outcome.NOT_COMPARED_WITH_PURCHASE')}: ${items(notCompared.items)}.`, show: { outcome: 'NOT_COMPARED_WITH_PURCHASE' as const, which: 'ALL' as const } }] : []),
        // What was not asked for at all, or could look at nothing, is open too.
        ...(['ABOVE_SELLING_PRICE', 'ABOVE_LAST_PURCHASE'] as const).filter((outcome) => nothingFound(tested, outcome).said !== 'NONE_OF' && found[outcome].items === 0).map((outcome): Open => ({ text: foundSaid(outcome, tested, found[outcome], words.said(list.currency)), show: null })),
        ...(its > 0 ? [{ text: t('conclusion.open.damaged', { items: items(its) }), show: null }] : []),
    ];
}

/** What it said when somebody concluded. */
function thenSaid({ tested, found, notTested, damaged }: RunConclusionView['figures'], currency: string | null, words: ValuationWords): string[] {
    const { t, number, items, amount } = words;
    const decided = VALUATION_FOUND.filter((outcome) => found[outcome].decided.items > 0).map((outcome) => `${t(`outcome.${outcome}`)}. ${t('conclusion.then.decided', { decided: number(found[outcome].decided.items), explained: amount(found[outcome].decided.explained, currency) })}`);
    const its = new Set(damaged.map(([code]) => code)).size;
    return [...valuationSaid(tested, found, notTested, words.said(currency)), ...decided, ...(its > 0 ? [t('conclusion.then.damaged', { items: items(its) })] : [])];
}

/** What was recorded after a conclusion, which is why it no longer stands. */
function Changed({ since }: { since: ChangedSince }) {
    const { t, tData, moment } = useValuationWords();
    return (
        <div className="space-y-1 text-sm text-content-default wrap-anywhere" id="valuation-conclusion-since">
            <p>{t('conclusion.changed.title')}:</p>
            <ul className="list-disc space-y-1 pl-5">
                {since.decisions.map(({ outcome, rank, code, name, decision, by, at }) => (
                    <li key={`${outcome} ${rank} ${at}`}>{t('conclusion.changed.decision', { item: name === null ? code : `${name}, ${code}`, decision: t(`decision.${decision}`), name: by.name ?? tData('someone'), at: moment(at) })}</li>
                ))}
                {since.more && <li>{t('conclusion.changed.more')}</li>}
                {since.damaged.length > 0 && <li>{t('conclusion.changed.damaged', { items: since.damaged.join(', ') })}</li>}
            </ul>
        </div>
    );
}

function Said({ conclusion, currency, badge }: { conclusion: RunConclusionView; currency: string | null; badge?: React.ReactNode }) {
    const words = useValuationWords();
    const { tCount, tData, moment } = words;
    const { text, by, at, review } = conclusion;
    return (
        <div className="space-y-tight text-sm">
            {badge}
            <p className="whitespace-pre-line text-content-emphasis wrap-anywhere">{text}</p>
            <p className="text-xs text-content-muted">
                {tCount('conclusion.by', { name: by.name ?? tData('someone'), at: moment(at) })} {review && tCount('conclusion.reviewedBy', { name: review.by.name ?? tData('someone'), at: moment(review.at) })}
            </p>
            <Accordion type="single" collapsible>
                <AccordionItem value="then" density="compact">
                    <AccordionTrigger size="sm" className="min-h-11">
                        <span className="text-left">{tCount('conclusion.givenOn')}</span>
                    </AccordionTrigger>
                    <AccordionContent size="sm">
                        <div className="space-y-1 text-sm text-content-default">
                            {thenSaid(conclusion.figures, currency, words).map((one) => (
                                <p key={one}>{one}</p>
                            ))}
                        </div>
                    </AccordionContent>
                </AccordionItem>
            </Accordion>
        </div>
    );
}

export function ConclusionSection({ at, onShow }: { at: RunAt; onShow: (outcome: ValuationOutcome, which: Which) => void }) {
    const words = useValuationWords();
    const { t, tCount, tData, number } = words;
    const { run } = at;
    const { act, busy, error, clear } = useRunAct(at);
    const { currency } = run.list;
    const [last, ...earlier] = run.conclusions;
    const outOfDate = run.conclusionOutOfDate;
    const [writing, setWriting] = useState(false);
    const [text, setText] = useState('');
    const [missing, setMissing] = useState(false);
    const [reviewing, setReviewing] = useState(false);
    /** The valuation as it was when this person began to write. */
    const [began, setBegan] = useState<{ standsOn: string; lastSignOff: number } | null>(null);
    const field = useRef<HTMLTextAreaElement>(null);
    const typed = text.trim() !== '';
    useUnsavedChangesWarning(typed && !busy);
    useUnsavedNavigationGuard(typed && !busy, tCount('enter.leaveConfirm'));
    useEffect(() => {
        if (writing) field.current?.focus();
    }, [writing]);
    const open = openSaid(run, words);
    const mayWrite = run.can.record;
    // What was typed stays on the screen, also when somebody else concluded or the audit was completed meanwhile.
    const shown = (mayWrite && (writing || last === undefined)) || (typed && began !== null);
    const signedWhile = began !== null && began.lastSignOff !== run.lastSignOff;

    async function conclude() {
        setMissing(!typed);
        if (!typed) return;
        const next = await act<RunView>('conclusion', { conclusion: text.trim(), standsOn: run.standsOn, after: run.lastSignOff });
        if (next === null) return;
        at.onRun(next);
        setText('');
        setWriting(false);
        setBegan(null);
    }
    async function review() {
        const next = await act<RunView>('review', { conclusion: last!.ordinal });
        if (next !== null) at.onRun(next);
    }
    return (
        <section className="space-y-default" aria-labelledby="valuation-conclusion-heading" id="valuation-conclusion">
            <Heading level={2} id="valuation-conclusion-heading">
                {tCount('conclusion.title')}
            </Heading>
            {last && (
                <ShadedRow id="valuation-conclusion-last" className="space-y-tight">
                    <Said
                        conclusion={last}
                        currency={currency}
                        badge={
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
                        }
                    />
                    {outOfDate && <p className="text-sm text-content-default">{tCount(!mayWrite ? 'conclusion.outOfDateClosed' : last.review === null ? 'conclusion.outOfDateText' : 'conclusion.outOfDateReviewedText')}</p>}
                    {outOfDate && run.changedSince && <Changed since={run.changedSince} />}
                    {last.review === null && !outOfDate && !run.can.review && !run.closed && run.setAside === null && <p className="text-xs text-content-muted">{tCount('conclusion.whoReviews')}</p>}
                </ShadedRow>
            )}
            {open.length > 0 && (
                <div className="text-sm text-content-default" id="valuation-conclusion-open">
                    <p>{tCount('conclusion.nowOpen')}</p>
                    <ul className="list-disc space-y-1 pl-5">
                        {open.map(({ text: one, show }) => (
                            <li key={one}>
                                {one}
                                {show && (
                                    <Button variant="ghost" size="sm" className="ml-1" onClick={() => onShow(show.outcome, show.which)}>
                                        {t('conclusion.open.show')}
                                    </Button>
                                )}
                            </li>
                        ))}
                    </ul>
                    {shown && mayWrite && <p>{tCount('conclusion.allTheSame')}</p>}
                </div>
            )}
            {!last && !mayWrite && <p className="text-sm text-content-muted">{t('conclusion.noneYet')}</p>}
            {error && error.reason !== 'CONCLUSION_NEEDED' && (
                <InlineNotice variant="error" id="valuation-conclusion-error">
                    {error.text}
                </InlineNotice>
            )}
            {!shown && (
                <div className="flex flex-wrap gap-tight">
                    {run.can.review && (
                        <Button variant="primary" onClick={() => (clear(), setReviewing(true))} id="valuation-review">
                            {tCount('conclusion.review')}
                        </Button>
                    )}
                    {mayWrite && (
                        <Button variant="secondary" onClick={() => (clear(), setWriting(true))} id="valuation-conclude-again">
                            {tCount('conclusion.again')}
                        </Button>
                    )}
                </div>
            )}
            {shown && (
                <form
                    className="space-y-default"
                    id="valuation-conclusion-form"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        void conclude();
                    }}
                >
                    <FormField label={tCount('conclusion.yours')} description={tCount('conclusion.yoursHint')} required error={missing || error?.reason === 'CONCLUSION_NEEDED' ? t('refused.CONCLUSION_NEEDED') : undefined}>
                        <Textarea
                            id="valuation-conclusion-text"
                            ref={field}
                            rows={5}
                            maxLength={CONCLUSION_MAX}
                            value={text}
                            onChange={(e) => {
                                setText(e.target.value);
                                setMissing(false);
                                if (began === null) setBegan({ standsOn: run.standsOn, lastSignOff: run.lastSignOff });
                            }}
                        />
                    </FormField>
                    {!mayWrite ? (
                        <InlineNotice variant="warning" id="valuation-conclusion-ended">
                            {t(run.closed ? 'refused.AUDIT_CLOSED' : run.setAside ? 'refused.RUN_SET_ASIDE' : 'refused.NOT_FIELDWORK')} {tCount('conclusion.cannotSave')}
                        </InlineNotice>
                    ) : (
                        !busy &&
                        (signedWhile || (began !== null && began.standsOn !== run.standsOn)) && (
                            <InlineNotice variant="warning" id="valuation-conclusion-changed">
                                {signedWhile && last
                                    ? tCount(last.review ? 'conclusion.reviewedWhile' : 'conclusion.concludedWhile', { name: (last.review?.by ?? last.by).name ?? tData('someone') })
                                    : tCount('conclusion.changedWhile')}
                            </InlineNotice>
                        )
                    )}
                    <div className="flex flex-wrap gap-tight">
                        <Button type="submit" variant="primary" loading={busy} disabled={busy || !mayWrite} id="valuation-conclude">
                            {tCount('conclusion.save')}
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
                                {tCount('enter.cancel')}
                            </Button>
                        )}
                    </div>
                </form>
            )}
            {earlier.length > 0 && (
                <Accordion type="single" collapsible className="rounded-lg border border-border-subtle px-4">
                    <AccordionItem value="earlier" density="compact">
                        <AccordionTrigger size="sm" className="min-h-11" id="valuation-conclusions-earlier">
                            <span className="text-left">{tCount('conclusion.earlier', { count: number(earlier.length) })}</span>
                        </AccordionTrigger>
                        <AccordionContent size="sm">
                            <ul className="space-y-tight pt-1">
                                {earlier.map((conclusion) => (
                                    <ShadedRow as="li" key={conclusion.ordinal}>
                                        <Said conclusion={conclusion} currency={currency} />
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
                    description={
                        <span id="valuation-review-text" className="block space-y-tight">
                            {[tCount('conclusion.reviewText', { name: last.by.name ?? tData('someone') }), ...(open.length > 0 ? [tCount('conclusion.nowOpen'), ...open.map(({ text: one }) => one)] : [])].map((one) => (
                                <span key={one} className="block">
                                    {one}
                                </span>
                            ))}
                        </span>
                    }
                    confirmLabel={tCount('conclusion.reviewConfirm')}
                    cancelLabel={tCount('enter.cancel')}
                    onConfirm={review}
                />
            )}
        </section>
    );
}
